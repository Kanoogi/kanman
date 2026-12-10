// A stand-in for Kanoogi's publishing API, for the CLI's tests: the OAuth endpoints (registration,
// authorize, token with refresh rotation and reuse detection, revoke) and a stateless MCP endpoint
// with the read tools P1 uses. Shapes follow the live answers seen on 2026-12-09.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const ORG_A = { id: 'org_aaaaaaaa-0000-4000-8000-000000000001', slug: 'chris-games', name: 'Chris Games' };
const ORG_B = { id: 'org_bbbbbbbb-0000-4000-8000-000000000002', slug: 'other-games', name: 'Other Games' };
const SHA_OLD = 'a'.repeat(40);
const SHA_NEW = 'b'.repeat(40);
export const REL_PROD = `rel_${'1'.repeat(64)}`;
export const REL_TEST = `rel_${'2'.repeat(64)}`;
export const REL_OLD = `rel_${'3'.repeat(64)}`;

function body(req) {
	return new Promise(resolve => {
		let raw = '';
		req.on('data', c => { raw += c; });
		req.on('end', () => resolve(raw));
	});
}

export async function startStandin({ accessTtl = 3600 } = {}) {
	const state = {
		clients: new Map(),
		codes: new Map(),
		access: new Map(),      // token -> {org, scopes, revoked, family}
		refresh: new Map(),     // token -> {clientId, org, scopes, rotated, family}
		families: new Map(),    // family -> {revoked}
		refreshCalls: 0,
		revoked: [],
		lastOrgHeader: null,
		calls: [],              // every MCP tool called, in order: {tool, input}
		accessTtl
	};

	const issue = (clientId, org, scopes, family) => {
		const access = `kmcp_at_${randomBytes(12).toString('hex')}`;
		const refresh = `kmcp_rt_${randomBytes(12).toString('hex')}`;
		state.access.set(access, { org, scopes, family, expiresAt: Date.now() + state.accessTtl * 1000 });
		state.refresh.set(refresh, { clientId, org, scopes, family, rotated: false });
		return { access_token: access, token_type: 'Bearer', expires_in: state.accessTtl, refresh_token: refresh, scope: scopes.join(' ') };
	};

	const tools = (orgId) => {
		const org = orgId === ORG_B.id ? ORG_B : ORG_A;
		const server = new McpServer({ name: 'standin', version: '0' });
		const answer = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
		server.registerTool('kanoogi_whoami', { inputSchema: {} }, async () => answer({
			subject: '42', mode: 'read-write', writesEnabled: true, oauthScopes: ['mcp:observe', 'mcp:read', 'support:read'],
			activeOrganizationId: org.id, activeOrganization: org,
			organizations: [
				{ ...ORG_A, roles: ['owner'], permissions: ['org.view', 'logs'], owner: true, preset: 'owner' },
				{ ...ORG_B, roles: ['member'], permissions: ['org.view'], owner: false, preset: 'viewer' }
			]
		}));
		server.registerTool('kanoogi_publisher_games', { inputSchema: {} }, async () => answer({
			organization: org,
			games: [{ id: 'game_rock', name: 'Rock War', slug: 'rock-war' }, { id: 'game_new', name: 'New Game', slug: 'new-game' }],
			environments: [{ id: 'env_1', gameId: 'game_rock', name: 'alpha' }]
		}));
		const releases = [
			{ releaseId: REL_TEST, slug: 'rock-war', version: '0.4.3', status: 'inspected', environmentId: 'development', createdAt: '2026-11-29T04:54:28.866Z', updatedAt: '2026-11-29T05:00:39.834Z', profiles: ['web'], descriptor: { managedApplication: { sourceCommit: SHA_NEW }, client: { entry: 'index.html', totalBytes: 30, files: { 'index.html': { bytes: 10, digest: 'a'.repeat(64) }, 'app.js': { bytes: 20, digest: 'b'.repeat(64) } } } } },
			{ releaseId: REL_OLD, slug: 'rock-war', version: '0.4.0', status: 'inspected', environmentId: 'development', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', profiles: ['native_desktop'], descriptor: { packages: {
				'linux-x64': { fileName: 'RockWar-0.4.0.tar.gz', bytes: 4000000, digest: 'e'.repeat(64) },
				'macos-universal': { fileName: 'RockWar-0.4.0.pkg', bytes: 5337973, digest: 'f'.repeat(64) },
				'beos-ppc': { fileName: 'RockWar-0.4.0.be', bytes: 10, digest: '0'.repeat(64) }
			} } }
		];
		const prodRelease = { releaseId: REL_PROD, slug: 'rock-war', version: '0.4.1', status: 'published', createdAt: '2026-11-20T00:00:00.000Z', provenance: { commit: SHA_OLD }, profiles: ['native_desktop'], descriptor: { packages: { 'macos-universal': { fileName: 'RockWar-0.4.1.pkg', bytes: 5337973, digest: 'c'.repeat(64) } } } };
		server.registerTool('kanoogi_releases', { inputSchema: { slug: z.string().optional(), releaseId: z.string().optional(), cursor: z.string().optional(), gameId: z.string().optional() } }, async ({ slug, releaseId, cursor }) => {
			if (releaseId) {
				const release = [...releases, prodRelease].find(r => r.releaseId === releaseId);
				if (!release) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'not_found', message: 'Release not found in this organization.' }) }] };
				return answer({ release });
			}
			const page = slug === 'rock-war' ? (cursor === 'page2' ? [releases[1]] : [releases[0]]) : [];
			const forGame = !slug || slug === 'rock-war';
			return answer({
				releases: page,
				nextCursor: slug === 'rock-war' && cursor !== 'page2' ? 'page2' : null,
				channels: forGame ? [{ organizationId: org.id, slug: 'rock-war', channel: 'test', releaseId: REL_TEST, version: '0.4.3', audience: 'game_alpha', updatedAt: '2026-12-07T20:26:02.512Z' }] : [],
				deployments: [],
				submissions: [],
				published: forGame ? [{ slug: 'rock-war', publisherId: org.id, releaseId: REL_PROD, version: '0.4.1', publishedAt: '2026-12-08T10:00:00.000Z', audience: 'public',
					downloads: { 'macos-universal': { target: 'macos-universal', fileName: 'RockWar-0.4.1.pkg', bytes: 5337973, digest: 'c'.repeat(64), url: '/games/releases/rock-war/download/macos-universal' } },
					primaryDownload: 'macos-universal' }] : []
			});
		});
		// 'dedicated-game' is not platform-managed: health says so, and service logs are refused
		// in the live server's own words (MCP tool names and the organization id included).
		const DEDICATED = 'dedicated-game';
		const SESSION = { sessionId: `ses_${'d'.repeat(32)}`, slug: DEDICATED, version: '0.1.0', mode: 'test', room: 'world-1', status: 'stopped', createdAt: '2026-12-07T15:44:39.876Z' };
		const seen = (tool, input) => { state.calls.push({ tool, input }); };
		server.registerTool('kanoogi_server_sessions', { inputSchema: { slug: z.string().optional(), sessionId: z.string().optional() } }, async input => {
			seen('kanoogi_server_sessions', input);
			const sessions = !input.slug || input.slug === DEDICATED ? [SESSION] : [];
			return answer({ sessions, serverTime: { games: [] }, yourCredits: 10 });
		});
		server.registerTool('kanoogi_game_health', { inputSchema: { slug: z.string() } }, async ({ slug }) => {
			seen('kanoogi_game_health', { slug });
			if (slug === DEDICATED) return answer({ slug, managed: false, deployments: [], note: 'This game has no platform-managed service. kanoogi_server_sessions lists its sessions.' });
			return answer({ slug, managed: true, tracks: [{ track: 'production', status: 'ready' }] });
		});
		server.registerTool('kanoogi_test_usage', { inputSchema: { slug: z.string() } }, async ({ slug }) => answer({ slug, versions: [] }));
		server.registerTool('kanoogi_game_logs', { inputSchema: { slug: z.string(), track: z.string().optional(), minutes: z.number().optional(), limit: z.number().optional(), severity: z.string().optional() } }, async input => {
			seen('kanoogi_game_logs', input);
			if (input.slug === DEDICATED || input.slug === 'refusing-game') {
				return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'not_found', message: `This game has no platform-managed service to read logs from. For a game on Kanoogi dedicated servers, read a session's lines with kanoogi_server_session_logs (sessionIds from kanoogi_server_sessions). (as organization ${org.id})` }) }] };
			}
			return answer({ ...input, entries: [{ timestamp: '2026-12-09T00:00:00Z', severity: 'INFO', text: 'hello' }] });
		});
		server.registerTool('kanoogi_server_session_logs', { inputSchema: { sessionId: z.string(), limit: z.number().optional() } }, async ({ sessionId }) => {
			seen('kanoogi_server_session_logs', { sessionId });
			if (sessionId === SESSION.sessionId) return answer({ sessionId, slug: DEDICATED, status: 'stopped', available: false, lines: [], note: "The host no longer has this session's lines." });
			return answer({ sessionId, lines: ['up'] });
		});
		server.registerTool('kanoogi_support_list', { inputSchema: { status: z.string().optional(), cursor: z.string().optional(), limit: z.number().optional() } }, async () => answer({ tickets: [], nextCursor: null }));
		server.registerTool('kanoogi_support_get', { inputSchema: { ticketId: z.string() } }, async ({ ticketId }) => answer({ ticketId, status: 'new' }));
		server.registerTool('kanoogi_support_messages', { inputSchema: { ticketId: z.string() } }, async ({ ticketId }) => answer({ ticketId, messages: [] }));
		return server;
	};

	const http = createServer(async (req, res) => {
		const url = new URL(req.url, 'http://127.0.0.1');
		const origin = `http://127.0.0.1:${http.address().port}`;
		const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)); };
		try {
			if (url.pathname === '/.well-known/oauth-authorization-server') {
				return json(200, {
					issuer: origin,
					authorization_endpoint: `${origin}/api/publishing/v1/oauth/authorize`,
					token_endpoint: `${origin}/api/publishing/v1/oauth/token`,
					registration_endpoint: `${origin}/api/publishing/v1/oauth/register`,
					revocation_endpoint: `${origin}/api/publishing/v1/oauth/revoke`
				});
			}
			if (url.pathname === '/api/publishing/v1/oauth/register' && req.method === 'POST') {
				const b = JSON.parse(await body(req));
				const client_id = `kmcp_cli_${randomBytes(8).toString('hex')}`;
				state.clients.set(client_id, { redirect_uris: b.redirect_uris, client_name: b.client_name });
				return json(201, { client_id, client_name: b.client_name, redirect_uris: b.redirect_uris });
			}
			if (url.pathname === '/api/publishing/v1/oauth/authorize' && req.method === 'GET') {
				// The consent page, answered as if the person pressed Allow for organization A
				// (or the one named by ?test_org=, or Deny with ?test_deny=1).
				const q = url.searchParams;
				const client = state.clients.get(q.get('client_id'));
				if (!client || !client.redirect_uris.includes(q.get('redirect_uri')) || q.get('code_challenge_method') !== 'S256') return json(400, { error: 'bad request' });
				const target = new URL(q.get('redirect_uri'));
				if (q.get('test_deny')) { target.searchParams.set('error', 'access_denied'); target.searchParams.set('state', q.get('state')); }
				else {
					const code = randomBytes(8).toString('hex');
					state.codes.set(code, { clientId: q.get('client_id'), redirectUri: q.get('redirect_uri'), challenge: q.get('code_challenge'), scopes: (q.get('scope') || '').split(' ').filter(Boolean).sort(), org: q.get('test_org') || ORG_A.id });
					target.searchParams.set('code', code);
					target.searchParams.set('state', q.get('state'));
				}
				res.writeHead(302, { Location: target.toString() }).end();
				return;
			}
			if (url.pathname === '/api/publishing/v1/oauth/token' && req.method === 'POST') {
				const b = Object.fromEntries(new URLSearchParams(await body(req)));
				if (b.grant_type === 'authorization_code') {
					const c = state.codes.get(b.code);
					state.codes.delete(b.code);
					const ok = c && c.clientId === b.client_id && c.redirectUri === b.redirect_uri
						&& createHash('sha256').update(b.code_verifier || '').digest('base64url') === c.challenge;
					if (!ok) return json(400, { error: 'invalid_grant', error_description: 'bad code' });
					const family = randomBytes(4).toString('hex');
					state.families.set(family, { revoked: false });
					return json(200, issue(c.clientId, c.org, c.scopes, family));
				}
				if (b.grant_type === 'refresh_token') {
					state.refreshCalls++;
					const r = state.refresh.get(b.refresh_token);
					if (!r || r.clientId !== b.client_id || state.families.get(r.family)?.revoked) return json(400, { error: 'invalid_grant', error_description: 'Refresh token is invalid, expired, revoked, or already rotated.' });
					if (r.rotated) { state.families.get(r.family).revoked = true; return json(400, { error: 'invalid_grant', error_description: 'reused: family revoked' }); }
					r.rotated = true;
					return json(200, issue(r.clientId, r.org, r.scopes, r.family));
				}
				return json(400, { error: 'unsupported_grant_type' });
			}
			if (url.pathname === '/api/publishing/v1/oauth/revoke' && req.method === 'POST') {
				const b = Object.fromEntries(new URLSearchParams(await body(req)));
				state.revoked.push(b.token);
				const r = state.refresh.get(b.token);
				if (r) state.families.get(r.family).revoked = true;
				return json(200, { revoked: true });
			}
			if (url.pathname === '/api/publishing/v1/mcp') {
				const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
				const grant = token && state.access.get(token);
				if (!grant || state.families.get(grant.family)?.revoked || grant.expiresAt <= Date.now()) return json(401, { error: 'invalid_token' });
				if (req.method !== 'POST') return json(405, {});
				state.lastOrgHeader = req.headers['x-kanoogi-organization'] || null;
				const server = tools(state.lastOrgHeader || grant.org);
				const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
				res.on('close', () => { transport.close(); server.close(); });
				await server.connect(transport);
				await transport.handleRequest(req, res, JSON.parse(await body(req)));
				return;
			}
			json(404, { error: 'not found' });
		} catch (error) {
			if (!res.headersSent) json(500, { error: String(error) });
		}
	});
	await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
	const origin = `http://127.0.0.1:${http.address().port}`;
	return { origin, state, ORG_A, ORG_B, close: () => new Promise(resolve => { http.closeAllConnections?.(); http.close(resolve); }) };
}
