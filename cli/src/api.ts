// The publishing API is Kanoogi's publishing MCP endpoint (Streamable HTTP, stateless). Every
// command reads it through call(): one tool, its JSON answer, or a CliError with the server's code.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CLI_VERSION, CliError, MCP_PATH } from './config.js';
import { accessToken } from './oauth.js';

export interface Api {
	api: string;
	organization: string | null;
	call<T = Record<string, unknown>>(tool: string, input?: Record<string, unknown>): Promise<T>;
	close(): Promise<void>;
}

export async function connect(api: string, organization: string | null): Promise<Api> {
	const { token } = await accessToken(api);
	const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
	if (organization) headers['X-Kanoogi-Organization'] = organization;
	const client = new Client({ name: 'kanoogi-cli', version: CLI_VERSION });
	const transport = new StreamableHTTPClientTransport(new URL(`${api}${MCP_PATH}`), { requestInit: { headers } });
	try {
		await client.connect(transport);
	} catch (error) {
		throw describe(error);
	}
	return {
		api,
		organization,
		async call<T>(tool: string, input: Record<string, unknown> = {}): Promise<T> {
			let result;
			try {
				result = await client.callTool({ name: tool, arguments: input });
			} catch (error) {
				throw describe(error);
			}
			const text = Array.isArray(result.content)
				? (result.content as Array<{ type: string; text?: string }>).filter(c => c.type === 'text').map(c => c.text || '').join('')
				: '';
			let data: unknown = result.structuredContent ?? null;
			if (data == null && text) {
				try { data = JSON.parse(text); } catch { data = { message: text }; }
			}
			if (result.isError) {
				const body = (data || {}) as { code?: string; message?: string; error?: string };
				throw new CliError(body.code || 'api_error', plain(body.message || body.error || 'Kanoogi refused the request.'));
			}
			return data as T;
		},
		async close() {
			await client.close().catch(() => {});
		}
	};
}

// The publishing API writes its refusals for agents: they name its MCP tools and end with the
// organization id. A person reads them through this CLI, so name the CLI's commands instead and
// drop the id. Anything else is left as the server wrote it.
const COMMAND_FOR_TOOL: Record<string, string> = {
	kanoogi_server_sessions: 'kanoogi sessions',
	kanoogi_server_session_logs: 'kanoogi logs --session',
	kanoogi_game_logs: 'kanoogi logs',
	kanoogi_game_health: 'kanoogi health',
	kanoogi_releases: 'kanoogi releases',
	kanoogi_publisher_games: 'kanoogi games',
	kanoogi_whoami: 'kanoogi whoami',
	kanoogi_support_list: 'kanoogi support list',
	kanoogi_support_get: 'kanoogi support get'
};

export function plain(message: string): string {
	return message
		.replace(/\s*\(as organization org_[^)]*\)/g, '')
		.replace(/\bkanoogi_[a-z_]+\b/g, tool => COMMAND_FOR_TOOL[tool] ? `"${COMMAND_FOR_TOOL[tool]}"` : 'the publishing API')
		.trim();
}

function describe(error: unknown): CliError {
	if (error instanceof CliError) return error;
	const message = (error as Error)?.message || String(error);
	// The SDK reports an HTTP refusal as "... HTTP 401 ..." / "(401)" in its message.
	if (/\b401\b/.test(message) || /invalid_token|unauthorized/i.test(message)) {
		return new CliError('not_signed_in', 'Kanoogi did not accept the sign-in (expired or revoked). Run kanoogi login.', 3);
	}
	if (/\b403\b/.test(message)) return new CliError('forbidden', `Kanoogi refused: ${message}`);
	if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(message)) return new CliError('network', `Could not reach Kanoogi: ${message}`);
	return new CliError('api_error', message);
}
