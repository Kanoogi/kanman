// kanoogi.json: the project file in a game's folder. P1 reads only what it needs to show drift:
// which game it is and which repository holds its code.
//
//   {
//     "organization": "kanoogi-publishing",       // optional: id or slug
//     "game": "igse-rock-war",                    // the game's slug
//     "repo": "owner/name",                       // optional: GitHub repository
//     "branch": "main",                           // optional: default branch otherwise
//     "paths": ["engine/", "web/src/"],           // optional: only commits touching these count
//     "pathsFrom": "tools/game-paths.json"        // optional: every "paths" list in that JSON file
//   }
//
// paths is for a game that shares its repo with other things (a monorepo). pathsFrom lets a repo
// that already keeps that list in a file point at it instead of restating it. Glob tails ("/**",
// "/*") are dropped: GitHub filters commits by path prefix.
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
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PATH = /^[A-Za-z0-9._\/-]+$/;

/** "OmniServer/**" -> "OmniServer"; refuses anything that is not a plain relative path. */
export function cleanPath(raw: string, where: string): string {
	let p = raw.trim();
	while (p.endsWith('/**') || p.endsWith('/*') || p.endsWith('/')) p = p.replace(/\/\*\*$|\/\*$|\/$/, '');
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
		const from = cleanPath(String(raw.pathsFrom), path);
		const file = join(dirname(path), from);
		let listed: unknown;
		try { listed = JSON.parse(readFileSync(file, 'utf8')); }
		catch (error) { throw new CliError('bad_project', `${path}: cannot read "pathsFrom" ${file}: ${(error as Error).message}`); }
		const found: string[] = [];
		collectPaths(listed, found);
		if (!found.length) throw new CliError('bad_project', `${file} has no "paths" lists.`);
		paths.push(...found.map(x => cleanPath(x, file)));
	}
	if ((raw.paths != null || raw.pathsFrom != null) && !repo) throw new CliError('bad_project', `${path}: "paths" needs "repo".`);
	return {
		path,
		paths: [...new Set(paths)],
		organization: raw.organization == null ? null : String(raw.organization),
		game,
		repo,
		branch: raw.branch == null ? null : String(raw.branch)
	};
}

/** Projects named with --project, plus ./kanoogi.json when there is one. */
export function findProjects(folders: string[]): Project[] {
	const list = folders.map(readProject);
	if (!folders.length && existsSync(join(process.cwd(), 'kanoogi.json'))) list.push(readProject(process.cwd()));
	return list;
}
