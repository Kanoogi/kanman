// kanoogi.json: the project file in a game's folder. P1 reads only what it needs to show drift:
// which game it is and which repository holds its code.
//
//   {
//     "organization": "kanoogi-publishing",       // optional: id or slug
//     "game": "igse-rock-war",                    // the game's slug
//     "repo": "owner/name",                       // optional: GitHub repository
//     "branch": "main",                           // optional: default branch otherwise
//     "paths": ["engine/", "web/src/"],           // optional: only commits touching these count
//     "pathsFrom": "tools/game-paths.json#/units", // optional: every "paths" list under that part of a JSON file
//     "desktopBuilds": "release/mac-builds",      // optional: a folder of build receipts (desktop.ts)
//     "downloads": [ { "platform": "mac", "url": "https://..." } ] // optional: public downloads to check
//   }
//
// paths is for a game that shares its repo with other things (a monorepo). pathsFrom lets a repo
// that already keeps that list in a file point at it instead of restating it; the part after "#" is
// a JSON pointer (RFC 6901) to the part of the file to read, the whole file without one. GitHub
// filters commits by path PREFIX, so a path is cut at its first wildcard ("src/**" and
// "src/*.wgsl" both become "src").
//
// P2 adds the build command, the output folder and the version rule.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CliError } from './config.js';

export interface Project {
	path: string;
	organization: string | null;
	game: string;
	repo: string | null;
	branch: string | null;
	/** Path prefixes; empty means the whole repo. */
	paths: string[];
	/** The folder kanoogi.json is in. */
	folder: string;
	/** A folder of desktop build receipts, relative to `folder`; null when none is named. */
	desktopBuilds: string | null;
	/** Public download addresses to check against those receipts. */
	downloads: Array<{ platform: string; url: string }>;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PATH = /^[A-Za-z0-9._\/-]+$/;
const PLATFORM = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// https only; plain http only to this machine (a local test server).
const DOWNLOAD = /^(?:https:\/\/[^\s/]+|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)\/\S+$/;

/** "OmniServer/**" -> "OmniServer"; refuses anything that is not a plain relative path. */
export function cleanPath(raw: string, where: string): string {
	let p = raw.trim();
	const parts = p.split('/');
	const wild = parts.findIndex(x => /[*?[\]{}]/.test(x));
	if (wild >= 0) p = parts.slice(0, wild).join('/');
	p = p.replace(/\/+$/, '');
	if (!p || !PATH.test(p) || p.split('/').includes('..') || p.startsWith('/')) throw new CliError('bad_project', `${where}: "${raw}" is not a plain path inside the repo.`);
	return p;
}

/** Every string in every array under a key named "paths", anywhere in `value`. */
function collectPaths(value: unknown, out: string[]): void {
	if (Array.isArray(value)) { for (const v of value) collectPaths(v, out); return; }
	if (!value || typeof value !== 'object') return;
	for (const [k, v] of Object.entries(value)) {
		if (k === 'paths' && Array.isArray(v)) out.push(...v.filter((x): x is string => typeof x === 'string'));
		else collectPaths(v, out);
	}
}

export function readProject(folder: string): Project {
	const path = folder.endsWith('.json') ? resolve(folder) : join(resolve(folder), 'kanoogi.json');
	if (!existsSync(path)) throw new CliError('no_project', `No kanoogi.json at ${path}.`);
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		throw new CliError('bad_project', `${path} is not valid JSON: ${(error as Error).message}`);
	}
	const game = raw.game;
	if (typeof game !== 'string' || !SLUG.test(game)) throw new CliError('bad_project', `${path}: "game" must be the game's slug (like "my-game").`);
	const repo = raw.repo == null ? null : String(raw.repo);
	if (repo && !REPO.test(repo)) throw new CliError('bad_project', `${path}: "repo" must be "owner/name".`);
	const paths: string[] = [];
	if (raw.paths != null) {
		if (!Array.isArray(raw.paths) || raw.paths.some(x => typeof x !== 'string')) throw new CliError('bad_project', `${path}: "paths" must be a list of paths.`);
		paths.push(...(raw.paths as string[]).map(x => cleanPath(x, path)));
	}
	if (raw.pathsFrom != null) {
		const [fileName, pointer = ''] = String(raw.pathsFrom).split('#', 2);
		const file = join(dirname(path), cleanPath(fileName, path));
		let listed: unknown;
		try { listed = JSON.parse(readFileSync(file, 'utf8')); }
		catch (error) { throw new CliError('bad_project', `${path}: cannot read "pathsFrom" ${file}: ${(error as Error).message}`); }
		if (pointer) {
			if (!pointer.startsWith('/')) throw new CliError('bad_project', `${path}: the part of "pathsFrom" after "#" must be a JSON pointer like "/units".`);
			for (const key of pointer.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'))) {
				listed = listed && typeof listed === 'object' ? (listed as Record<string, unknown>)[key] : undefined;
			}
			if (listed === undefined) throw new CliError('bad_project', `${file} has nothing at ${pointer}.`);
		}
		const found: string[] = [];
		collectPaths(listed, found);
		if (!found.length) throw new CliError('bad_project', `${file}${pointer ? '#' + pointer : ''} has no "paths" lists.`);
		paths.push(...found.map(x => cleanPath(x, file)));
	}
	if ((raw.paths != null || raw.pathsFrom != null) && !repo) throw new CliError('bad_project', `${path}: "paths" needs "repo".`);
	const desktopBuilds = raw.desktopBuilds == null ? null : cleanPath(String(raw.desktopBuilds), path);
	const downloads: Array<{ platform: string; url: string }> = [];
	if (raw.downloads != null) {
		if (!Array.isArray(raw.downloads)) throw new CliError('bad_project', `${path}: "downloads" must be a list of { "platform", "url" }.`);
		for (const d of raw.downloads as Array<Record<string, unknown>>) {
			const platform = d && typeof d.platform === 'string' && PLATFORM.test(d.platform) ? d.platform : null;
			const url = d && typeof d.url === 'string' ? d.url : '';
			if (!platform) throw new CliError('bad_project', `${path}: each download needs a "platform" like "mac".`);
			if (!DOWNLOAD.test(url)) throw new CliError('bad_project', `${path}: download "${url}" must be an https address.`);
			downloads.push({ platform, url });
		}
	}
	return {
		path,
		folder: dirname(path),
		desktopBuilds,
		downloads,
		paths: [...new Set(paths)],
		organization: raw.organization == null ? null : String(raw.organization),
		game,
		repo,
		branch: raw.branch == null ? null : String(raw.branch)
	};
}

export interface ProjectProblem {
	/** The folder (or kanoogi.json) as it was named. */
	folder: string;
	code: string;
	message: string;
}

/**
 * Projects named with --project, plus ./kanoogi.json when there is one. A folder whose
 * kanoogi.json cannot be read is reported in `problems` and left out: one broken folder must not
 * hide every other game (it blanked KanMan's Games page, 0.1.3).
 */
export function findProjects(folders: string[]): { projects: Project[]; problems: ProjectProblem[] } {
	const projects: Project[] = [];
	const problems: ProjectProblem[] = [];
	const named = folders.length ? folders : existsSync(join(process.cwd(), 'kanoogi.json')) ? [process.cwd()] : [];
	for (const folder of named) {
		try {
			projects.push(readProject(folder));
		} catch (error) {
			if (!(error instanceof CliError)) throw error;
			problems.push({ folder, code: error.code, message: error.message });
		}
	}
	return { projects, problems };
}
