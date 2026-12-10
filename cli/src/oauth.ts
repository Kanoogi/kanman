// Signing in: OAuth 2.1 with PKCE (S256) and a loopback redirect, against Kanoogi's own
// authorization server (the one the publishing MCP endpoint names). Nothing here is Kanoogi-
// private: it is the same flow any MCP host uses to connect.
//
// login:   register a public client for this run's loopback address, open the browser at the
//          consent page (where the person picks which publisher the sign-in is for), receive the
//          code on 127.0.0.1, exchange it, and save the tokens (credentials.ts).
// refresh: access tokens last an hour; the refresh token (30 days) is ROTATED on every use, under
//          a lock, because presenting an old one twice revokes the whole sign-in.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { CLIENT_NAME, CliError, READ_SCOPES } from './config.js';
import { deleteCredential, loadCredential, saveCredential, withRefreshLock, type Credential } from './credentials.js';

interface ServerMetadata {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	registration_endpoint: string;
	revocation_endpoint?: string;
}

interface TokenAnswer {
	access_token: string;
	token_type?: string;
	expires_in?: number;
	refresh_token?: string;
	scope?: string;
}

const REFRESH_EARLY_MS = 120_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

async function getJson<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
	let response: Response;
	try {
		response = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
	} catch (error) {
		throw new CliError('network', `Could not reach ${new URL(url).origin}: ${(error as Error).message}`);
	}
	const text = await response.text();
	let body: unknown = null;
	try { body = text ? JSON.parse(text) : null; } catch { body = { error: 'not_json', error_description: text.slice(0, 300) }; }
	return { status: response.status, body: body as T };
}

export async function serverMetadata(api: string): Promise<ServerMetadata> {
	const { status, body } = await getJson<ServerMetadata>(`${api}/.well-known/oauth-authorization-server`);
	if (status !== 200 || !body?.authorization_endpoint || !body?.token_endpoint || !body?.registration_endpoint) {
		throw new CliError('no_oauth', `${api} does not describe an OAuth server (HTTP ${status}).`);
	}
	// The endpoints must be on the origin we were pointed at: a metadata answer must not be able
	// to send the code, the verifier or a refresh token anywhere else.
	for (const endpoint of [body.authorization_endpoint, body.token_endpoint, body.registration_endpoint, body.revocation_endpoint].filter(Boolean) as string[]) {
		if (new URL(endpoint).origin !== api) throw new CliError('no_oauth', `${api}'s OAuth metadata points at another site: ${endpoint}`);
	}
	return body;
}

function base64url(bytes: Buffer): string {
	return bytes.toString('base64url');
}

function form(values: Record<string, string>): string {
	return new URLSearchParams(values).toString();
}

function openBrowser(url: string): boolean {
	const [command, args] = process.platform === 'darwin'
		? ['open', [url]]
		: process.platform === 'win32'
			? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
			: ['xdg-open', [url]];
	try {
		const child = spawn(command as string, args as string[], { stdio: 'ignore', detached: true });
		child.on('error', () => {});
		child.unref();
		return true;
	} catch {
		return false;
	}
}

const PAGE = (title: string, line: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:17px -apple-system,system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#0d1117;color:#e6edf3}main{max-width:28em;padding:24px;text-align:center}h1{font-size:22px}</style>
<main><h1>${title}</h1><p>${line}</p></main>`;

export interface LoginOptions {
	api: string;
	scopes?: string[];
	openBrowser?: boolean;
	/** Told the URL to open, before waiting (the CLI prints it on stderr). */
	onUrl?: (url: string) => void;
}

export async function login(options: LoginOptions): Promise<Credential> {
	const { api } = options;
	const scopes = options.scopes?.length ? options.scopes : READ_SCOPES;
	const meta = await serverMetadata(api);

	// The loopback listener first: the redirect URI registered below names its port.
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const port = (server.address() as AddressInfo).port;
	const redirectUri = `http://127.0.0.1:${port}/callback`;

	try {
		const reg = await getJson<{ client_id?: string; error_description?: string }>(meta.registration_endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				client_name: CLIENT_NAME,
				redirect_uris: [redirectUri],
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none',
				scope: scopes.join(' ')
			})
		});
		if (reg.status !== 201 || !reg.body?.client_id) {
			throw new CliError('register_failed', `Kanoogi refused to register this sign-in (HTTP ${reg.status}): ${reg.body?.error_description || 'no reason given'}`);
		}
		const clientId = reg.body.client_id;

		const verifier = base64url(randomBytes(32));
		const challenge = base64url(createHash('sha256').update(verifier).digest());
		const state = base64url(randomBytes(16));
		const authorize = new URL(meta.authorization_endpoint);
		authorize.search = form({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: 'S256',
			state,
			scope: scopes.join(' ')
		});

		const code = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => reject(new CliError('login_timeout', 'No answer from the browser within 5 minutes. Run kanoogi login again.')), LOGIN_TIMEOUT_MS);
			server.on('request', (req: IncomingMessage, res: ServerResponse) => {
				const url = new URL(req.url || '/', redirectUri);
				if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
				const finish = (status: number, title: string, line: string) => {
					res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(PAGE(title, line));
				};
				if (url.searchParams.get('state') !== state) {
					finish(400, 'Sign-in not recognised', 'This answer is not for the sign-in the kanoogi CLI started. Run kanoogi login again.');
					return;
				}
				clearTimeout(timer);
				const error = url.searchParams.get('error');
				if (error) {
					finish(200, 'Not signed in', 'You chose not to connect. You can close this tab.');
					reject(new CliError(error === 'access_denied' ? 'access_denied' : 'login_failed', error === 'access_denied' ? 'You chose not to connect.' : `Sign-in failed: ${error}`));
					return;
				}
				const got = url.searchParams.get('code');
				if (!got) { finish(400, 'Sign-in failed', 'Kanoogi sent no code.'); reject(new CliError('login_failed', 'Kanoogi sent no code.')); return; }
				finish(200, 'Signed in to Kanoogi', 'You can close this tab and go back to KanMan or your terminal.');
				resolve(got);
			});
			options.onUrl?.(authorize.toString());
			if (options.openBrowser !== false) openBrowser(authorize.toString());
		});

		const answer = await getJson<TokenAnswer & { error_description?: string }>(meta.token_endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier })
		});
		if (answer.status !== 200 || !answer.body?.access_token) {
			throw new CliError('login_failed', `Kanoogi did not issue a token: ${answer.body?.error_description || `HTTP ${answer.status}`}`);
		}
		const credential = toCredential(api, clientId, redirectUri, answer.body, scopes);
		saveCredential(credential);
		return credential;
	} finally {
		server.close();
	}
}

function toCredential(api: string, clientId: string, redirectUri: string, answer: TokenAnswer, asked: string[]): Credential {
	return {
		api,
		clientId,
		redirectUri,
		scopes: answer.scope ? answer.scope.split(/\s+/).filter(Boolean).sort() : [...asked].sort(),
		accessToken: answer.access_token,
		accessExpiresAt: Date.now() + (Number(answer.expires_in) > 0 ? Number(answer.expires_in) : 3600) * 1000,
		refreshToken: answer.refresh_token || null,
		signedInAt: new Date().toISOString()
	};
}

/** A bearer token for `api`: KANOOGI_PUBLISHER_TOKEN, else the saved sign-in, renewed if due. */
export async function accessToken(api: string): Promise<{ token: string; source: 'env' | 'signin'; credential: Credential | null }> {
	const fromEnv = process.env.KANOOGI_PUBLISHER_TOKEN;
	if (fromEnv) return { token: fromEnv, source: 'env', credential: null };
	const saved = loadCredential(api);
	if (!saved) throw new CliError('not_signed_in', `Not signed in to ${api}. Run kanoogi login.`, 3);
	if (saved.accessExpiresAt - Date.now() > REFRESH_EARLY_MS) return { token: saved.accessToken, source: 'signin', credential: saved };
	const renewed = await withRefreshLock(async () => {
		// Another command may have renewed it while this one waited for the lock.
		const current = loadCredential(api);
		if (!current) throw new CliError('not_signed_in', `Not signed in to ${api}. Run kanoogi login.`, 3);
		if (current.accessExpiresAt - Date.now() > REFRESH_EARLY_MS) return current;
		if (!current.refreshToken) throw new CliError('signin_expired', 'The sign-in has expired. Run kanoogi login.', 3);
		const meta = await serverMetadata(api);
		const answer = await getJson<TokenAnswer & { error_description?: string }>(meta.token_endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: form({ grant_type: 'refresh_token', refresh_token: current.refreshToken, client_id: current.clientId })
		});
		if (answer.status !== 200 || !answer.body?.access_token) {
			if (answer.status === 400) throw new CliError('signin_expired', 'The sign-in has expired or was revoked. Run kanoogi login.', 3);
			throw new CliError('refresh_failed', `Could not renew the sign-in: ${answer.body?.error_description || `HTTP ${answer.status}`}`);
		}
		const next = toCredential(api, current.clientId, current.redirectUri, answer.body, current.scopes);
		next.signedInAt = current.signedInAt;
		saveCredential(next);
		return next;
	});
	return { token: renewed.accessToken, source: 'signin', credential: renewed };
}

/** Revoke the saved sign-in at Kanoogi (best effort) and forget it here. */
export async function logout(api: string): Promise<{ hadSignin: boolean; revoked: boolean }> {
	const saved = loadCredential(api);
	if (!saved) return { hadSignin: false, revoked: false };
	let revoked = false;
	try {
		const meta = await serverMetadata(api);
		if (meta.revocation_endpoint) {
			// Revoking the refresh token ends the whole sign-in (its family) at Kanoogi.
			for (const token of [saved.refreshToken, saved.accessToken].filter(Boolean) as string[]) {
				const r = await getJson(meta.revocation_endpoint, {
					method: 'POST',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: form({ token, client_id: saved.clientId })
				});
				revoked = revoked || r.status === 200;
			}
		}
	} catch { /* offline: still forget it here */ }
	deleteCredential(api);
	return { hadSignin: true, revoked };
}
