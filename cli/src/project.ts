// kanoogi.json: the project file in a game's folder. P1 reads only what it needs to show drift:
// which game it is and which repository holds its code.
//
//   {
//     "organization": "kanoogi-publishing",       // optional: id or slug
//     "game": "igse-rock-war",                    // the game's slug
//     "repo": "owner/name",                       // optional: GitHub repository
//     "branch": "main"                            // optional: default branch otherwise
//   }
//
// P2 adds the build command, the output folder and the version rule.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CliError } from './config.js';

export interface Project {
	path: string;
	organization: string | null;
	game: string;
	repo: string | null;
	branch: string | null;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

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
	return {
		path,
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
