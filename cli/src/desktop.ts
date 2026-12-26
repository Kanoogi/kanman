// Desktop builds a game makes outside Kanoogi's releases (a Mac installer it offers for download itself), and
// what each of its public download addresses actually serves.
//
// The game's repo keeps one receipt per build in the folder its kanoogi.json names ("desktopBuilds"), in the
// "kanman.desktop-build/1" shape (SCHEMA.md, "DesktopBuild"). For each address in "downloads", KanMan asks
// for the file's headers only (HEAD, never the file) and matches the size and, when the server gives one, the
// CRC-32C checksum against the receipts: so "which Mac build do people get?" has an answer, and a file with no
// receipt is shown as one. Read only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Project } from './project.js';

export const DESKTOP_BUILD_SCHEMA = 'kanman.desktop-build/1';

export interface DesktopBuild {
	platform: string;
	app: string | null;
	version: string;
	commit: string | null;
	builtAt: string | null;
	file: { name: string | null; bytes: number; sha256: string; crc32c: string | null };
	signedBy: string | null;
	notarization: { id: string; stapled: boolean } | null;
	uploads: Array<{ url: string; at: string | null }>;
	/** The receipt, relative to the game folder. */
	receipt: string;
}

export interface DownloadCheck {
	platform: string;
	url: string;
	status: 'ok' | 'missing' | 'unreachable';
	bytes: number | null;
	lastModified: string | null;
	crc32c: string | null;
	/** The build the served file is, by its receipt; null when no receipt matches. */
	serving: { version: string; receipt: string; proof: 'crc32c' | 'size' } | null;
	problem: string | null;
}

export interface Desktop {
	builds: DesktopBuild[];
	downloads: DownloadCheck[];
	problems: string[];
}

const HEX64 = /^[0-9a-f]{64}$/;

function readBuilds(project: Project, problems: string[]): DesktopBuild[] {
	if (!project.desktopBuilds) return [];
	const dir = join(project.folder, project.desktopBuilds);
	if (!existsSync(dir)) { problems.push(`${project.desktopBuilds}: no such folder in ${project.folder}`); return []; }
	const builds: DesktopBuild[] = [];
	for (const name of readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
		const file = join(dir, name), where = relative(project.folder, file);
		let r: any;
		try { r = JSON.parse(readFileSync(file, 'utf8')); }
		catch (error) { problems.push(`${where} is not valid JSON: ${(error as Error).message}`); continue; }
		if (r?.schema !== DESKTOP_BUILD_SCHEMA) { problems.push(`${where} is not a ${DESKTOP_BUILD_SCHEMA} receipt`); continue; }
		if (typeof r.platform !== 'string' || typeof r.version !== 'string' || !Number.isSafeInteger(r.file?.bytes) || !HEX64.test(r.file?.sha256 || '')) {
			problems.push(`${where} needs platform, version, file.bytes and file.sha256`); continue;
		}
		builds.push({
			platform: r.platform,
			app: typeof r.app === 'string' ? r.app : null,
			version: r.version,
			commit: typeof r.commit === 'string' ? r.commit : null,
			builtAt: typeof r.builtAt === 'string' ? r.builtAt : null,
			file: { name: typeof r.file.name === 'string' ? r.file.name : null, bytes: r.file.bytes, sha256: r.file.sha256, crc32c: typeof r.file.crc32c === 'string' ? r.file.crc32c : null },
			signedBy: typeof r.signedBy === 'string' ? r.signedBy : null,
			notarization: r.notarization && typeof r.notarization.id === 'string' ? { id: r.notarization.id, stapled: r.notarization.stapled !== false } : null,
			uploads: Array.isArray(r.uploads) ? r.uploads.filter((u: any) => typeof u?.url === 'string').map((u: any) => ({ url: u.url, at: typeof u.at === 'string' ? u.at : null })) : [],
			receipt: where
		});
	}
	return builds.sort((a, b) => String(b.builtAt || '').localeCompare(String(a.builtAt || '')) || b.version.localeCompare(a.version, undefined, { numeric: true }));
}

/** The served file's size, date and CRC-32C, from its headers only. */
async function check(platform: string, url: string, builds: DesktopBuild[]): Promise<DownloadCheck> {
	const out: DownloadCheck = { platform, url, status: 'unreachable', bytes: null, lastModified: null, crc32c: null, serving: null, problem: null };
	let r: Response;
	try { r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15_000) }); }
	catch (error) { out.problem = `could not reach it: ${(error as Error).message}`; return out; }
	if (r.status === 404 || r.status === 403) { out.status = 'missing'; out.problem = `HTTP ${r.status}`; return out; }
	if (!r.ok) { out.problem = `HTTP ${r.status}`; return out; }
	out.status = 'ok';
	const len = Number(r.headers.get('content-length'));
	out.bytes = Number.isSafeInteger(len) && len >= 0 ? len : null;
	const modified = r.headers.get('last-modified');
	out.lastModified = modified && !Number.isNaN(Date.parse(modified)) ? new Date(modified).toISOString() : null;
	out.crc32c = /(?:^|,)\s*crc32c=([A-Za-z0-9+/=]+)/.exec(r.headers.get('x-goog-hash') || '')?.[1] || null;
	const same = builds.filter(b => b.platform === platform && out.bytes !== null && b.file.bytes === out.bytes);
	const byCrc = out.crc32c ? same.find(b => b.file.crc32c === out.crc32c) : null;
	if (byCrc) out.serving = { version: byCrc.version, receipt: byCrc.receipt, proof: 'crc32c' };
	else if (!out.crc32c && same.length === 1) out.serving = { version: same[0].version, receipt: same[0].receipt, proof: 'size' };
	return out;
}

export async function desktop(project: Project): Promise<Desktop | null> {
	if (!project.desktopBuilds && !project.downloads.length) return null;
	const problems: string[] = [];
	const builds = readBuilds(project, problems);
	const downloads = await Promise.all(project.downloads.map(d => check(d.platform, d.url, builds)));
	return { builds, downloads, problems };
}
