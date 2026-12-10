// Where the CLI talks to, and where it keeps its own files.
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_API = 'https://main.kanoogi.com';
export const MCP_PATH = '/api/publishing/v1/mcp';

// P1 is read-only, so a sign-in asks for the read scopes and nothing else: the publisher's
// own games and releases (mcp:read), health, logs and server sessions' logs (mcp:observe), and
// the publisher's support tickets (support:read). P2 will ask again for the write scopes.
export const READ_SCOPES = ['mcp:read', 'mcp:observe', 'support:read'];

export const CLIENT_NAME = 'KanMan (kanoogi CLI)';
export const CLI_VERSION = '0.1.0';

/** The API origin: --api, then KANOOGI_API, then main.kanoogi.com. No trailing slash. */
export function apiOrigin(flag?: string): string {
	const raw = flag || process.env.KANOOGI_API || DEFAULT_API;
	const url = new URL(raw);
	if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
		throw new CliError('bad_api', `The API must be https:// (or http:// on this machine): ${raw}`);
	}
	return url.origin;
}

/** The folder the CLI keeps its state in (never the tokens themselves on a Mac). */
export function stateDir(): string {
	if (process.env.KANOOGI_STATE_DIR) return process.env.KANOOGI_STATE_DIR;
	if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'kanoogi');
	if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'kanoogi');
	return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kanoogi');
}

/** Every failure the CLI reports carries a stable code; the message is for people. */
export class CliError extends Error {
	code: string;
	exitCode: number;
	constructor(code: string, message: string, exitCode = 1) {
		super(message);
		this.code = code;
		this.exitCode = exitCode;
	}
}
