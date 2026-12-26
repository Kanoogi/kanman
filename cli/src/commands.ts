// The read-only commands (P1). Each returns its `data`, the part of the --json answer that
// SCHEMA.md documents and test/schema.test.mjs pins.
import { connect, type Api } from './api.js';
import { CliError, READ_SCOPES } from './config.js';
import { loadCredential, storeKind } from './credentials.js';
import { head as repoHead, waiting, type Head, type Waiting } from './drift.js';
import { accessToken, login, logout } from './oauth.js';
import { findProjects, type Project } from './project.js';
import { desktop, type Desktop } from './desktop.js';

export interface Options {
	api: string;
	org: string | null;
	projects: string[];
	scopes: string[];
	openBrowser: boolean;
	track: string | null;
	minutes: number | null;
	limit: number | null;
	severity: string | null;
	session: string | null;
	status: string | null;
	cursor: string | null;
	all: boolean;
	onUrl?: (url: string) => void;
}

export interface Organization { id: string; slug: string; name: string }

interface WhoamiAnswer {
	subject: string;
	mode?: string;
	writesEnabled?: boolean;
	oauthScopes?: string[];
	activeOrganizationId?: string | null;
	activeOrganization?: Organization | null;
	organizations?: Array<Organization & { roles?: string[]; permissions?: string[]; owner?: boolean; preset?: string }>;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function org(o: Organization | null | undefined): Organization | null {
	return o ? { id: o.id, slug: o.slug, name: o.name } : null;
}

/** --org takes an id or a slug; the API wants the id, so a slug is looked up in whoami. */
async function open(options: Options): Promise<{ api: Api; who: WhoamiAnswer }> {
	let api = await connect(options.api, null);
	const who = await api.call<WhoamiAnswer>('kanoogi_whoami');
	if (!options.org) return { api, who };
	const wanted = options.org;
	const match = (who.organizations || []).find(o => o.id === wanted || o.slug === wanted);
	if (!match) {
		await api.close();
		const names = (who.organizations || []).map(o => `${o.slug} (${o.name})`).join(', ') || 'none';
		throw new CliError('unknown_org', `This sign-in is not a member of "${wanted}". Organizations: ${names}.`);
	}
	if (match.id === who.activeOrganizationId) return { api, who };
	await api.close();
	api = await connect(options.api, match.id);
	const again = await api.call<WhoamiAnswer>('kanoogi_whoami');
	return { api, who: again };
}

async function using<T>(options: Options, work: (api: Api, who: WhoamiAnswer) => Promise<T>): Promise<{ organization: Organization | null; data: T }> {
	const { api, who } = await open(options);
	try {
		return { organization: org(who.activeOrganization), data: await work(api, who) };
	} finally {
		await api.close();
	}
}

// ---------------------------------------------------------------------------------------------

export async function cmdLogin(options: Options) {
	const credential = await login({ api: options.api, scopes: options.scopes, openBrowser: options.openBrowser, onUrl: options.onUrl });
	const result = await using({ ...options, org: null }, async (_api, who) => who);
	return {
		organization: result.organization,
		data: {
			signedIn: true,
			api: options.api,
			store: storeKind(),
			scopes: credential.scopes,
			subject: result.data.subject,
			organizations: (result.data.organizations || []).map(org)
		}
	};
}

export async function cmdLogout(options: Options) {
	const r = await logout(options.api);
	return { organization: null, data: { api: options.api, hadSignin: r.hadSignin, revoked: r.revoked } };
}

export async function cmdWhoami(options: Options) {
	const { source } = await accessToken(options.api);
	const saved = source === 'signin' ? loadCredential(options.api) : null;
	return using(options, async (_api, who) => ({
		api: options.api,
		source,
		store: source === 'signin' ? storeKind() : null,
		subject: who.subject,
		scopes: who.oauthScopes || [],
		readOnly: who.mode !== 'read-write' || !who.writesEnabled,
		signedInAt: saved?.signedInAt || null,
		activeOrganization: org(who.activeOrganization),
		organizations: (who.organizations || []).map(o => ({ ...org(o)!, roles: o.roles || [], owner: !!o.owner, permissions: o.permissions || [] }))
	}));
}

export async function cmdOrgs(options: Options) {
	return using(options, async (_api, who) => ({
		active: who.activeOrganizationId || null,
		organizations: (who.organizations || []).map(o => ({ ...org(o)!, roles: o.roles || [], owner: !!o.owner }))
	}));
}

// ---------------------------------------------------------------------------------------------
// games and releases

export interface Track {
	track: 'production' | 'test' | 'preview';
	version: string;
	releaseId: string;
	/** The commit the release was built from, when it records one. */
	commit: string | null;
	/** When the release was registered. */
	madeAt: string | null;
	/** When this track was pointed at it. */
	pinnedAt: string | null;
	audience: string | null;
	deployment: { status: string; reason: string | null; updatedAt: string | null } | null;
	/** Where the release plays: "Web", "Mac", "Windows", "Linux". [] when the release row is unknown. */
	platforms: string[];
	/** Its installable packages (desktop builds). */
	packages: Package[];
	/** Production only: the links a signed-in player with access downloads each package from. */
	downloads: Download[];
	/** The target the store offers first, when there are downloads. */
	primaryDownload: string | null;
	waiting?: Waiting | null;
}

type Row = Record<string, any>;

interface ReleasesAnswer {
	releases: Row[];
	nextCursor: string | null;
	channels: Row[];
	deployments: Row[];
	submissions: Row[];
	published: Row[];
}

const SHA = /^[0-9a-f]{40}$/;

export function commitOf(release: Row | null | undefined): string | null {
	if (!release) return null;
	for (const c of [release.provenance?.commit, release.descriptor?.managedApplication?.sourceCommit]) {
		if (typeof c === 'string' && SHA.test(c)) return c;
	}
	return null;
}

// The targets a native release can carry a package for, in the publishing API's own order.
const PACKAGE_TARGETS: Array<[string, string]> = [
	['macos-arm64', 'Mac (Apple silicon)'],
	['macos-universal', 'Mac (universal)'],
	['windows-x64', 'Windows (x64)'],
	['linux-x64', 'Linux (x64)'],
	['linux-arm64', 'Linux (ARM64)']
];

export interface Package { target: string; platform: string; fileName: string | null; bytes: number | null; digest: string | null }
export interface Download extends Package { url: string; primary: boolean }

/**
 * A published row's download links (downloads, keyed by target, each with a site-relative url),
 * made absolute against the Kanoogi site. Known targets first, the primary marked.
 */
export function downloadsOf(row: Row | null | undefined, site: string): Download[] {
	const raw = row?.downloads;
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
	const asPackages = packagesOf({ descriptor: { packages: raw } });
	return asPackages
		.filter(p => typeof raw[p.target]?.url === 'string')
		.map(p => {
			const url = String(raw[p.target].url);
			return { ...p, url: /^https?:\/\//.test(url) ? url : new URL(url, site).toString(), primary: row?.primaryDownload === p.target };
		});
}

export interface ClientFiles { entry: string | null; totalBytes: number | null; files: Array<{ name: string; bytes: number | null; digest: string | null }> }

/** A release's web client (descriptor.client): its entry page and every file, by name. */
export function clientOf(release: Row | null | undefined): ClientFiles | null {
	const c = release?.descriptor?.client;
	if (!c || typeof c !== 'object') return null;
	const files = c.files && typeof c.files === 'object' ? c.files : {};
	return {
		entry: typeof c.entry === 'string' ? c.entry : null,
		totalBytes: typeof c.totalBytes === 'number' ? c.totalBytes : null,
		files: Object.keys(files).sort().map(name => ({
			name,
			bytes: typeof files[name]?.bytes === 'number' ? files[name].bytes : null,
			digest: typeof files[name]?.digest === 'string' ? files[name].digest : null
		}))
	};
}

/**
 * Where a release plays. "Web" when it has a web client or a platform-managed web service; one
 * of "Mac", "Windows", "Linux" per desktop package family. A release with only a .pkg is a Mac
 * game, not an empty web release.
 */
export function platformsOf(release: Row | null | undefined): string[] {
	if (!release) return [];
	const out: string[] = [];
	if (release.descriptor?.client || release.descriptor?.managedApplication || (Array.isArray(release.profiles) && release.profiles.includes('web'))) out.push('Web');
	for (const p of packagesOf(release)) {
		const family = p.target.startsWith('macos-') ? 'Mac' : p.target.startsWith('windows-') ? 'Windows' : p.target.startsWith('linux-') ? 'Linux' : p.target;
		if (!out.includes(family)) out.push(family);
	}
	return out;
}

/** A release's installable packages (descriptor.packages), known targets first, in a fixed order. */
export function packagesOf(release: Row | null | undefined): Package[] {
	const raw = release?.descriptor?.packages;
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
	const order = (t: string) => { const i = PACKAGE_TARGETS.findIndex(([k]) => k === t); return i < 0 ? PACKAGE_TARGETS.length : i; };
	return Object.keys(raw)
		.sort((a, b) => order(a) - order(b) || a.localeCompare(b))
		.map(target => {
			const p = raw[target] || {};
			return {
				target,
				platform: PACKAGE_TARGETS.find(([k]) => k === target)?.[1] ?? target,
				fileName: typeof p.fileName === 'string' ? p.fileName : null,
				bytes: typeof p.bytes === 'number' ? p.bytes : null,
				digest: typeof p.digest === 'string' ? p.digest : null
			};
		});
}

function audience(value: unknown): string | null {
	if (typeof value !== 'string' || !value) return null;
	return value.replace(/_/g, ' ');
}

function trackOf(kind: Track['track'], row: Row, pinnedKey: string, release: Row | null, deployments: Row[], site: string): Track {
	const dep = deployments.find(d => d.slug === row.slug && d.track === (kind === 'production' ? 'production' : 'test') && d.releaseId === row.releaseId);
	return {
		track: kind,
		version: String(row.version ?? release?.version ?? '?'),
		releaseId: String(row.releaseId),
		commit: commitOf(release),
		madeAt: release?.createdAt ?? null,
		pinnedAt: row[pinnedKey] ?? null,
		audience: audience(row.audience),
		deployment: dep ? { status: String(dep.status), reason: dep.reason ?? null, updatedAt: dep.updatedAt ?? null } : null,
		platforms: platformsOf(release),
		packages: packagesOf(release),
		downloads: kind === 'production' ? downloadsOf(row, site) : [],
		primaryDownload: kind === 'production' && row.primaryDownload ? String(row.primaryDownload) : null
	};
}

/** Production, Test and Preview for each slug, from one organization-wide releases answer. */
export function tracksBySlug(answer: ReleasesAnswer, releases: Map<string, Row>, organizationId: string | null, site: string): Map<string, Track[]> {
	const out = new Map<string, Track[]>();
	const add = (slug: string, t: Track) => {
		const list = out.get(slug) || [];
		if (!list.some(x => x.track === t.track)) list.push(t);
		out.set(slug, list);
	};
	for (const row of answer.published || []) {
		if (!row?.slug || !row.releaseId) continue;
		add(row.slug, trackOf('production', row, 'publishedAt', releases.get(row.releaseId) || null, answer.deployments || [], site));
	}
	for (const row of answer.channels || []) {
		if (!row?.slug || !row.releaseId) continue;
		if (organizationId && row.organizationId && row.organizationId !== organizationId) continue;
		const kind = row.channel === 'test' ? 'test' : row.channel === 'development' ? 'preview' : null;
		if (!kind) continue;
		add(row.slug, trackOf(kind, row, 'updatedAt', releases.get(row.releaseId) || null, answer.deployments || [], site));
	}
	const order = { production: 0, test: 1, preview: 2 };
	for (const list of out.values()) list.sort((a, b) => order[a.track] - order[b.track]);
	return out;
}

/** The release rows the tracks point at: those on the first page, the rest one by one. */
async function releaseRows(api: Api, answer: ReleasesAnswer): Promise<Map<string, Row>> {
	const map = new Map<string, Row>();
	for (const r of answer.releases || []) if (r?.releaseId) map.set(r.releaseId, r);
	const wanted = new Set<string>();
	for (const row of [...(answer.published || []), ...(answer.channels || [])]) if (row?.releaseId && !map.has(row.releaseId)) wanted.add(row.releaseId);
	await Promise.all([...wanted].map(async id => {
		try {
			const one = await api.call<{ release?: Row }>('kanoogi_releases', { releaseId: id });
			if (one.release) map.set(id, one.release);
		} catch { /* a pin to a release that is gone: show the pin without its details */ }
	}));
	return map;
}

interface GamesAnswer {
	games: Array<{ id: string; slug: string; name: string }>;
	environments?: Array<{ id: string; gameId: string; name: string }>;
}

export async function cmdGames(options: Options) {
	const { projects, problems: projectProblems } = findProjects(options.projects);
	return using(options, async (api, who) => {
		const listing = await api.call<GamesAnswer>('kanoogi_publisher_games');
		// One releases read per game, four at a time. An organization-wide read would carry every
		// release's full descriptor (Rock War's three alone are ~120 KB); a game's own read carries
		// only its own, and its Production and Test rows.
		const tracks = new Map<string, Track[]>();
		await mapLimit(listing.games || [], 4, async g => {
			const rel = await api.call<ReleasesAnswer>('kanoogi_releases', { slug: g.slug });
			const rows = await releaseRows(api, rel);
			tracks.set(g.slug, tracksBySlug(rel, rows, who.activeOrganizationId || null, api.api).get(g.slug) || []);
		});
		const games = (listing.games || []).map(g => {
			const project = projects.find(p => p.game === g.slug) || null;
			return {
				id: g.id,
				slug: g.slug,
				name: g.name,
				environments: (listing.environments || []).filter(e => e.gameId === g.id).map(e => e.name),
				tracks: tracks.get(g.slug) || [] as Track[],
				project: project ? { path: project.path, repo: project.repo, branch: project.branch, paths: project.paths } : null,
				head: null as Head | null,
				repoProblem: null as string | null,
				desktop: null as Desktop | null
			};
		});
		await Promise.all(games.map(async g => {
			const project = projects.find(p => p.game === g.slug);
			if (project) g.desktop = await desktop(project);
			if (!project?.repo) return;
			const h = await repoHead(project.repo, project.branch, project.paths);
			g.head = h.head;
			g.repoProblem = h.problem;
			if (!h.head) return;
			await Promise.all(g.tracks.map(async t => {
				t.waiting = await waiting(project.repo!, h.head!.branch, { commit: t.commit, madeAt: t.madeAt }, project.paths);
			}));
		}));
		const unknownProjects = projects.filter(p => !games.some(g => g.slug === p.game)).map(p => ({ path: p.path, game: p.game }));
		return { games, unknownProjects, projectProblems };
	});
}

export async function cmdReleases(options: Options, game: string | undefined) {
	if (!game || !SLUG.test(game)) throw new CliError('usage', 'Usage: kanoogi releases <game-slug>', 2);
	return using(options, async (api, who) => {
		const answers: ReleasesAnswer[] = [];
		let cursor: string | null = options.cursor;
		do {
			const page: ReleasesAnswer = await api.call<ReleasesAnswer>('kanoogi_releases', cursor ? { slug: game, cursor } : { slug: game });
			answers.push(page);
			cursor = options.all ? page.nextCursor : null;
		} while (cursor);
		const first = answers[0];
		const last = answers[answers.length - 1];
		const all: ReleasesAnswer = { ...first, releases: answers.flatMap(a => a.releases || []), nextCursor: last.nextCursor };
		const rows = await releaseRows(api, all);
		const tracks = tracksBySlug(all, rows, who.activeOrganizationId || null, api.api).get(game) || [];
		const submission = (all.submissions || []).find(s => s.slug === game) || null;
		return {
			game,
			tracks,
			releases: all.releases.map(r => ({
				releaseId: String(r.releaseId),
				version: String(r.version),
				status: String(r.status),
				environmentId: r.environmentId ?? null,
				createdAt: r.createdAt ?? null,
				updatedAt: r.updatedAt ?? null,
				commit: commitOf(r),
				tracks: tracks.filter(t => t.releaseId === r.releaseId).map(t => t.track),
				profiles: Array.isArray(r.profiles) ? r.profiles.map(String) : [],
				platforms: platformsOf(r),
				packages: packagesOf(r),
				downloads: downloadsOf((all.published || []).find(p => p.releaseId === r.releaseId && p.slug === game), api.api),
				client: clientOf(r)
			})),
			nextCursor: all.nextCursor,
			submission: submission ? { releaseId: submission.releaseId ?? null, version: submission.version ?? null, status: submission.status ?? null, submittedAt: submission.submittedAt ?? submission.createdAt ?? null, updatedAt: submission.updatedAt ?? null } : null,
			deployments: (all.deployments || []).map(d => ({ track: d.track, releaseId: d.releaseId, version: d.version ?? null, status: d.status, reason: d.reason ?? null, updatedAt: d.updatedAt ?? null }))
		};
	});
}

async function mapLimit<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) await work(items[next++]);
	}));
}

// ---------------------------------------------------------------------------------------------
// servers, health, logs, support: the server's own answer, under `data`.

export async function cmdSessions(options: Options, game: string | undefined) {
	if (game && !SLUG.test(game)) throw new CliError('usage', 'Usage: kanoogi sessions [game-slug]', 2);
	return using(options, api => api.call('kanoogi_server_sessions', game ? { slug: game } : {}));
}

export async function cmdHealth(options: Options, game: string | undefined) {
	if (!game || !SLUG.test(game)) throw new CliError('usage', 'Usage: kanoogi health <game-slug>', 2);
	return using(options, async api => {
		const [health, usage] = await Promise.all([
			api.call('kanoogi_game_health', { slug: game }),
			api.call('kanoogi_test_usage', { slug: game }).catch(error => ({ unavailable: (error as Error).message }))
		]);
		return { game, health, testUsage: usage };
	});
}

export async function cmdLogs(options: Options, game: string | undefined) {
	if (options.session) {
		if (!/^ses_[a-f0-9]{32}$/.test(options.session)) throw new CliError('usage', '--session takes a session id (ses_...) from kanoogi sessions.', 2);
		return using(options, api => api.call('kanoogi_server_session_logs', { sessionId: options.session, ...(options.limit ? { limit: options.limit } : {}) }));
	}
	if (!game || !SLUG.test(game)) throw new CliError('usage', 'Usage: kanoogi logs <game-slug> [--track production] [--minutes 60] [--limit 50] [--severity WARNING]\n       kanoogi logs --session <ses_...>', 2);
	const input: Record<string, unknown> = { slug: game };
	if (options.track) input.track = options.track;
	if (options.minutes) input.minutes = options.minutes;
	if (options.limit) input.limit = options.limit;
	if (options.severity) input.severity = options.severity.toUpperCase();
	return using(options, async api => {
		// Service logs exist only for a platform-managed game. Ask health first, and send a game on
		// dedicated servers to its sessions instead of asking for logs the API would refuse.
		const health = await api.call<{ managed?: boolean }>('kanoogi_game_health', { slug: game });
		if (health && health.managed === false) {
			throw new CliError('not_managed', `${game} runs on dedicated servers, not a platform-managed service, so its logs are per session: list them with "kanoogi sessions ${game}", then read one with "kanoogi logs --session <id>".`);
		}
		return api.call('kanoogi_game_logs', input);
	});
}

export async function cmdSupport(options: Options, sub: string | undefined, ticket: string | undefined) {
	if (sub === 'list') {
		const input: Record<string, unknown> = {};
		if (options.status) input.status = options.status;
		if (options.cursor) input.cursor = options.cursor;
		if (options.limit) input.limit = options.limit;
		return using(options, api => api.call('kanoogi_support_list', input));
	}
	if (sub === 'get') {
		if (!ticket || !/^tkt_[a-f0-9-]{36}$/.test(ticket)) throw new CliError('usage', 'Usage: kanoogi support get <tkt_...>', 2);
		return using(options, async api => {
			const [got, messages] = await Promise.all([
				api.call('kanoogi_support_get', { ticketId: ticket }),
				api.call('kanoogi_support_messages', { ticketId: ticket })
			]);
			return { ticket: got, messages };
		});
	}
	throw new CliError('usage', 'Usage: kanoogi support list [--status open] | kanoogi support get <tkt_...>', 2);
}

export { READ_SCOPES };
export type { Project };
