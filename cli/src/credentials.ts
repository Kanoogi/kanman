// Where a sign-in is kept.
//
// - macOS: the login Keychain, through /usr/bin/security. The value goes in on stdin
//   (`security -i`), hex-encoded, so it is never on a command line another process can read.
// - Linux: the Secret Service, through secret-tool, when it is installed (the value on stdin).
// - Anywhere else, or KANOOGI_CREDENTIAL_STORE=file: a file only this user can read, in the
//   CLI's state folder. `kanoogi whoami` says which store is in use.
//
// One record per API origin, so a publisher can be signed in to production and a local stack
// at the same time.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CliError, stateDir } from './config.js';

export interface Credential {
	api: string;
	clientId: string;
	redirectUri: string;
	scopes: string[];
	accessToken: string;
	/** Epoch ms. */
	accessExpiresAt: number;
	refreshToken: string | null;
	signedInAt: string;
}

const SERVICE = 'kanoogi-cli';

export type StoreKind = 'keychain' | 'secret-service' | 'file';

export function storeKind(): StoreKind {
	const forced = process.env.KANOOGI_CREDENTIAL_STORE;
	if (forced === 'file' || forced === 'keychain' || forced === 'secret-service') return forced;
	if (process.platform === 'darwin') return 'keychain';
	if (process.platform === 'linux' && spawnSync('secret-tool', ['--version'], { stdio: 'ignore' }).status === 0) return 'secret-service';
	return 'file';
}

function filePath(): string {
	return join(stateDir(), 'credentials.json');
}

function readFileStore(): Record<string, Credential> {
	const path = filePath();
	if (!existsSync(path)) return {};
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as Record<string, Credential>;
	} catch {
		throw new CliError('credentials_unreadable', `The saved sign-in at ${path} cannot be read. Run kanoogi logout, then kanoogi login.`);
	}
}

function writeFileStore(all: Record<string, Credential>): void {
	const dir = stateDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = filePath();
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(all, null, 2), { mode: 0o600 });
	chmodSync(temp, 0o600);
	renameSync(temp, path);
}

function parse(text: string | null): Credential | null {
	if (!text) return null;
	try {
		const value = JSON.parse(text) as Credential;
		return value && typeof value.accessToken === 'string' ? value : null;
	} catch {
		return null;
	}
}

export function loadCredential(api: string): Credential | null {
	switch (storeKind()) {
		case 'keychain': {
			const r = spawnSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', api, '-w'], { encoding: 'utf8' });
			return r.status === 0 ? parse(r.stdout.trim()) : null;
		}
		case 'secret-service': {
			const r = spawnSync('secret-tool', ['lookup', 'service', SERVICE, 'account', api], { encoding: 'utf8' });
			return r.status === 0 ? parse(r.stdout.trim()) : null;
		}
		default:
			return readFileStore()[api] || null;
	}
}

export function saveCredential(credential: Credential): void {
	const text = JSON.stringify(credential);
	switch (storeKind()) {
		case 'keychain': {
			const hex = Buffer.from(text, 'utf8').toString('hex');
			// -U updates an existing item. Service and account are plain words and an https origin,
			// neither of which needs quoting.
			const r = spawnSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a ${api(credential)} -l "Kanoogi CLI" -X ${hex}\n`, encoding: 'utf8' });
			if (r.status !== 0 || /error/i.test(r.stderr || '')) {
				throw new CliError('credentials_unwritable', `Could not save the sign-in to the Keychain: ${(r.stderr || '').trim() || `exit ${r.status}`}`);
			}
			return;
		}
		case 'secret-service': {
			const r = spawnSync('secret-tool', ['store', '--label=Kanoogi CLI', 'service', SERVICE, 'account', credential.api], { input: text, encoding: 'utf8' });
			if (r.status !== 0) throw new CliError('credentials_unwritable', `Could not save the sign-in with secret-tool: ${(r.stderr || '').trim()}`);
			return;
		}
		default: {
			const all = readFileStore();
			all[credential.api] = credential;
			writeFileStore(all);
		}
	}
}

function api(credential: Credential): string {
	// Guard the one value spliced into the `security -i` line.
	if (!/^https?:\/\/[A-Za-z0-9.\-:[\]]+$/.test(credential.api)) throw new CliError('bad_api', `Unexpected API origin: ${credential.api}`);
	return credential.api;
}

export function deleteCredential(apiOrigin: string): boolean {
	switch (storeKind()) {
		case 'keychain':
			return spawnSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', apiOrigin], { stdio: 'ignore' }).status === 0;
		case 'secret-service':
			return spawnSync('secret-tool', ['clear', 'service', SERVICE, 'account', apiOrigin], { stdio: 'ignore' }).status === 0;
		default: {
			const all = readFileStore();
			if (!all[apiOrigin]) return false;
			delete all[apiOrigin];
			writeFileStore(all);
			return true;
		}
	}
}

// ---------------------------------------------------------------------------------------------
// The refresh lock.
//
// The server rotates the refresh token on every use and treats a second use of an old one as
// theft: it revokes the whole sign-in. KanMan runs several CLI commands at once, so only one
// process may refresh at a time, and every other one re-reads the saved sign-in after waiting.

const LOCK_STALE_MS = 60_000;

export async function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
	const dir = stateDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const lock = join(dir, 'refresh.lock');
	const deadline = Date.now() + 30_000;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
			try {
				if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
			} catch { /* it went away: try again */ }
			if (Date.now() > deadline) throw new CliError('refresh_busy', 'Another kanoogi command has been renewing the sign-in for 30 seconds. Try again.');
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	}
	try {
		return await work();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}
