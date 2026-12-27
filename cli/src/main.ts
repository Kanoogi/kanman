// kanoogi: the Kanoogi publisher CLI.
import { cmdBuilds, buildsText } from './builds.js';
import { parseArgs } from 'node:util';
import { apiOrigin, CLI_VERSION, CliError } from './config.js';
import {
	cmdGames, cmdHealth, cmdLogin, cmdLogout, cmdLogs, cmdOrgs, cmdReleases, cmdSessions, cmdSupport, cmdWhoami,
	type Options, type Organization, type Track
} from './commands.js';
import type { Waiting } from './drift.js';

export const SCHEMA = 'kanoogi.cli/1';

const HELP = `kanoogi ${CLI_VERSION}: manage your games on Kanoogi.

Usage: kanoogi <command> [options]

Signing in
  login                 Sign in in your browser and choose which publisher it is for
  logout                Sign out here and revoke the sign-in at Kanoogi
  whoami                Who you are signed in as, and with what permissions
  orgs                  The publishers you belong to

Your games (read only)
  builds status         Local build results on this computer (no sign-in required)
  games                 Each game's Production and Test release (and drift, with kanoogi.json)
  releases <game>       A game's releases and what each track points at
  sessions [game]       Dedicated server sessions, newest first
  health <game>         How a managed game is running, per track
  logs <game>           A managed game's recent log lines
  logs --session <id>   A dedicated server session's last lines
  support list          Your support tickets
  support get <ticket>  One ticket and its messages

Options
  --json                Machine-readable answer (schema ${SCHEMA}, see SCHEMA.md)
  --org <id|slug>       Which publisher (default: the one chosen at sign-in)
  --api <url>           Kanoogi to talk to (default https://main.kanoogi.com, or KANOOGI_API)
  --project <folder>    A game folder with a kanoogi.json (repeatable; default ./kanoogi.json)
  --track <name>        logs: production (default) or a Test tag
  --minutes <n>         logs: how far back (1-1440, default 60)
  --limit <n>           logs / support list: how many
  --severity <level>    logs: lowest severity (INFO, WARNING, ERROR...)
  --status <status>     support list: only tickets in this status
  --cursor <cursor>     releases / support list: the next page
  --all                 releases: every page
  --no-browser          login: print the URL instead of opening a browser
  --scope <scope>       login: ask for this scope (repeatable; default ${'mcp:read mcp:observe support:read'})

In CI, set KANOOGI_PUBLISHER_TOKEN to a token made in the publisher dashboard instead of signing in.
`;

function intOption(value: string | undefined, name: string): number | null {
	if (value == null) return null;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1) throw new CliError('usage', `--${name} takes a whole number above 0.`, 2);
	return n;
}

export async function run(argv: string[]): Promise<number> {
	let json = argv.includes('--json');
	let command = 'help';
	try {
		const { values, positionals } = parseArgs({
			args: argv,
			allowPositionals: true,
			strict: true,
			options: {
				json: { type: 'boolean' },
				org: { type: 'string' },
				api: { type: 'string' },
				project: { type: 'string', multiple: true },
				track: { type: 'string' },
				minutes: { type: 'string' },
				limit: { type: 'string' },
				severity: { type: 'string' },
				session: { type: 'string' },
				status: { type: 'string' },
				cursor: { type: 'string' },
				all: { type: 'boolean' },
				'no-browser': { type: 'boolean' },
				scope: { type: 'string', multiple: true },
				help: { type: 'boolean', short: 'h' },
				version: { type: 'boolean', short: 'v' }
			}
		});
		json = !!values.json;
		if (values.version) { process.stdout.write(json ? JSON.stringify({ schema: SCHEMA, command: 'version', ok: true, data: { version: CLI_VERSION } }) + '\n' : `${CLI_VERSION}\n`); return 0; }
		command = positionals[0] || 'help';
		if (values.help || command === 'help') { process.stdout.write(HELP); return 0; }
		const options: Options = {
			api: apiOrigin(values.api),
			org: values.org || process.env.KANOOGI_ORG || null,
			projects: values.project || [],
			scopes: values.scope || [],
			openBrowser: !values['no-browser'],
			track: values.track || null,
			minutes: intOption(values.minutes, 'minutes'),
			limit: intOption(values.limit, 'limit'),
			severity: values.severity || null,
			session: values.session || null,
			status: values.status || null,
			cursor: values.cursor || null,
			all: !!values.all,
			// The browser URL goes to stderr, so --json's stdout stays one JSON document.
			onUrl: url => process.stderr.write(values['no-browser']
				? `Open this address in a browser to sign in:\n  ${url}\n`
				: `Opening your browser to sign in. If it does not open, visit:\n  ${url}\n`)
		};
		const arg = positionals[1];
		let result: { organization: Organization | null; data: any };
		switch (command) {
			case 'login': result = await cmdLogin(options); break;
			case 'logout': result = await cmdLogout(options); break;
			case 'whoami': result = await cmdWhoami(options); break;
			case 'orgs': result = await cmdOrgs(options); break;
			case 'builds':
				if (arg !== 'status' || positionals.length !== 2 || values.org) throw new CliError('usage', 'Use builds status [--project <folder>]. Local builds are independent of sign-in.', 2);
				command = 'builds status';
				result = cmdBuilds(options.projects);
				break;
			case 'games': result = await cmdGames(options); break;
			case 'releases': result = await cmdReleases(options, arg); break;
			case 'sessions': result = await cmdSessions(options, arg); break;
			case 'health': result = await cmdHealth(options, arg); break;
			case 'logs': result = await cmdLogs(options, arg); break;
			case 'support': command = `support ${arg || ''}`.trim(); result = await cmdSupport(options, arg, positionals[2]); break;
			default: throw new CliError('usage', `Unknown command "${command}". Run kanoogi help.`, 2);
		}
		if (json) {
			process.stdout.write(JSON.stringify({ schema: SCHEMA, command, ok: true, api: options.api, organization: result.organization, data: result.data }) + '\n');
		} else {
			process.stdout.write(human(command, result.organization, result.data));
		}
		return 0;
	} catch (error) {
		const e = error instanceof CliError ? error
			: (error as NodeJS.ErrnoException)?.code?.startsWith?.('ERR_PARSE_ARGS') ? new CliError('usage', `${(error as Error).message}. Run kanoogi help.`, 2)
				: new CliError('internal', (error as Error)?.message || String(error));
		if (json) process.stdout.write(JSON.stringify({ schema: SCHEMA, command, ok: false, error: { code: e.code, message: e.message } }) + '\n');
		else process.stderr.write(`kanoogi: ${e.message}\n`);
		return e.exitCode;
	}
}

// ---------------------------------------------------------------------------------------------
// Human output

function when(iso: string | null | undefined): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return String(iso);
	return d.toISOString().slice(0, 16).replace('T', ' ');
}

function table(rows: string[][]): string {
	if (!rows.length) return '';
	const widths = rows[0].map((_, i) => Math.max(...rows.map(r => (r[i] || '').length)));
	return rows.map(r => r.map((c, i) => i === r.length - 1 ? c : (c || '').padEnd(widths[i])).join('  ').trimEnd()).join('\n') + '\n';
}

export function waitingText(w: Waiting | null | undefined): string {
	if (!w) return '';
	switch (w.kind) {
		case 'commits': return w.count === 0 ? 'level with repo' : `${w.count}${w.capped ? '+' : ''} commit${w.count === 1 ? '' : 's'} to ship${w.byDate ? ' (by date)' : ''}`;
		case 'diverged': return `built off the branch; ${w.ahead} on the branch not in it`;
		case 'repo_behind': return `repo is ${w.count} behind the release`;
		default: return `drift unknown: ${w.reason}`;
	}
}

const megabytes = (n: number | null) => n == null ? '?' : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;

/** A game's own desktop builds (its receipts), and what each public download serves. */
function desktopText(d: any): string {
	let out = '';
	if (d.builds.length) {
		out += '  Desktop builds (receipts in the game folder):\n';
		out += table([['', 'VERSION', 'PLATFORM', 'BUILT', 'COMMIT', 'SIZE', 'NOTARIZED', 'UPLOADED'], ...d.builds.map((b: any) => [
			'', b.version, b.platform, when(b.builtAt), b.commit ? b.commit.slice(0, 7) : '', megabytes(b.file.bytes), b.notarization ? 'yes' : 'no',
			b.uploads.length ? when(b.uploads.at(-1).at) : 'no'])]);
	} else if (d.downloads.length) out += '  No desktop build receipts.\n';
	for (const x of d.downloads) {
		out += `  ${x.platform} download ${x.url}\n    `;
		if (x.status !== 'ok') out += `${x.status === 'missing' ? 'nothing there' : 'could not check'}${x.problem ? ` (${x.problem})` : ''}\n`;
		else if (x.serving) out += `serves ${x.serving.version} (${x.serving.receipt}${x.serving.proof === 'size' ? ', matched by size only' : ''})\n`;
		else out += `serves a file with NO receipt: ${megabytes(x.bytes)}${x.lastModified ? `, last changed ${when(x.lastModified)}` : ''}\n`;
	}
	for (const p of d.problems) out += `  ${p}\n`;
	return out;
}

function trackLine(t: Track): string[] {
	const dep = t.deployment ? ` [${t.deployment.status}${t.deployment.reason ? `: ${t.deployment.reason}` : ''}]` : '';
	return ['', t.track.toUpperCase(), t.version, (t.platforms || []).join('+'), t.commit ? t.commit.slice(0, 7) : '', when(t.pinnedAt), (t.audience || '') + dep, waitingText(t.waiting)];
}

function human(command: string, organization: Organization | null, data: any): string {
	const header = organization ? `${organization.name} (${organization.slug})\n\n` : '';
	switch (command) {
		case 'login':
			return `Signed in to ${data.api}${organization ? ` for ${organization.name}` : ''}.\nPermissions: ${data.scopes.join(' ')}\nSaved in: ${data.store}\n`;
		case 'logout':
			return data.hadSignin ? `Signed out of ${data.api}${data.revoked ? ' (revoked at Kanoogi)' : ' (could not reach Kanoogi to revoke; forgotten here)'}.\n` : `Not signed in to ${data.api}.\n`;
		case 'whoami':
			return `Account ${data.subject} on ${data.api}\nSigned in via ${data.source === 'env' ? 'KANOOGI_PUBLISHER_TOKEN' : `${data.store}${data.signedInAt ? ` since ${when(data.signedInAt)}` : ''}`}\n` +
				`Publisher: ${data.activeOrganization ? `${data.activeOrganization.name} (${data.activeOrganization.slug})` : 'none chosen'}\nPermissions: ${data.scopes.join(' ') || 'none'}${data.readOnly ? ' (read only)' : ''}\n`;
		case 'orgs':
			return table([['', 'SLUG', 'NAME', 'ROLES', 'ID'], ...data.organizations.map((o: any) => [o.id === data.active ? '*' : '', o.slug, o.name, o.roles.join(','), o.id])]);
		case 'builds status': return buildsText(data);
		case 'games': {
			let out = header;
			for (const g of data.games) {
				out += `${g.name} (${g.slug})${g.head ? `  repo ${g.project.repo}@${g.head.branch} ${g.head.sha.slice(0, 7)}` : ''}${g.repoProblem ? `  repo: ${g.repoProblem}` : ''}\n`;
				out += g.tracks.length ? table(g.tracks.map(trackLine)) : '  nothing on Production or Test\n';
				if (g.desktop) out += desktopText(g.desktop);
			}
			for (const p of data.unknownProjects) out += `\n${p.path} names "${p.game}", which this publisher does not have.\n`;
			for (const p of data.projectProblems || []) out += `\n${p.message}\n`;
			return out;
		}
		case 'releases': {
			let out = header + `${data.game}\n` + (data.tracks.length ? table(data.tracks.map(trackLine)) : '  nothing on Production or Test\n') + '\n';
			out += table([['VERSION', 'STATUS', 'MADE', 'COMMIT', 'ON', 'PLAYS ON', 'PACKAGES', 'RELEASE'], ...data.releases.map((r: any) => [r.version, r.status, when(r.createdAt), r.commit ? r.commit.slice(0, 7) : '', r.tracks.join(','), r.platforms.join(','), r.packages.map((p: any) => p.target).join(','), r.releaseId])]);
			for (const r of data.releases) for (const p of r.packages) out += `\n${r.version}  ${p.platform}  ${p.fileName ?? ''}  ${p.bytes ?? ''} bytes  sha256 ${p.digest ?? ''}`;
			if (data.releases.some((r: any) => r.packages.length)) out += '\n';
			for (const r of data.releases) for (const d of r.downloads || []) out += `\nDownload ${r.version} for ${d.platform}${d.primary ? ' (offered first)' : ''}: ${d.url}`;
			if (data.releases.some((r: any) => (r.downloads || []).length)) out += '\n';
			if (data.submission) out += `\nIn review: ${data.submission.version} (${data.submission.status})\n`;
			if (data.nextCursor) out += `\nMore releases: kanoogi releases ${data.game} --cursor ${data.nextCursor}  (or --all)\n`;
			return out;
		}
		default:
			// sessions, health, logs, support: the server's answer, indented.
			return header + JSON.stringify(data, null, 2) + '\n';
	}
}
