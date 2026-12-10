// How far a game's repository has moved past each release (the "N commits to ship" count).
//
// GitHub's REST API, with a token from GITHUB_TOKEN or `gh auth token` when either exists (so
// private repos work), anonymously otherwise. Read only.
import { spawnSync } from 'node:child_process';

export interface Head {
	branch: string;
	sha: string;
	date: string | null;
	subject: string;
}

export type Waiting =
	| { kind: 'commits'; count: number; capped: boolean; byDate: boolean }
	| { kind: 'diverged'; ahead: number }
	| { kind: 'repo_behind'; count: number }
	| { kind: 'unknown'; reason: string };

let cachedToken: string | null | undefined;
function token(): string | null {
	if (cachedToken !== undefined) return cachedToken;
	cachedToken = process.env.GITHUB_TOKEN || null;
	if (!cachedToken) {
		const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
		cachedToken = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
	}
	return cachedToken;
}

async function gh<T>(path: string): Promise<{ status: number; body: T | null }> {
	const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'kanoogi-cli', 'X-GitHub-Api-Version': '2022-11-28' };
	const t = token();
	if (t) headers.Authorization = `Bearer ${t}`;
	try {
		const r = await fetch(`https://api.github.com/${path}`, { headers, signal: AbortSignal.timeout(15_000) });
		return { status: r.status, body: r.ok ? (await r.json()) as T : null };
	} catch {
		return { status: 0, body: null };
	}
}

export async function head(repo: string, branch: string | null): Promise<{ head: Head | null; problem: string | null }> {
	let name = branch;
	if (!name) {
		const info = await gh<{ default_branch: string }>(`repos/${repo}`);
		if (!info.body) return { head: null, problem: info.status === 404 ? `${repo} not found (or not visible: sign in with gh, or set GITHUB_TOKEN)` : `could not read ${repo} on GitHub (HTTP ${info.status || 'none'})` };
		name = info.body.default_branch;
	}
	const c = await gh<{ sha: string; commit: { message: string; committer?: { date?: string } } }>(`repos/${repo}/commits/${encodeURIComponent(name)}`);
	if (!c.body) return { head: null, problem: `could not read ${repo}@${name} (HTTP ${c.status || 'none'})` };
	return {
		head: { branch: name, sha: c.body.sha, date: c.body.commit.committer?.date || null, subject: c.body.commit.message.split('\n')[0] },
		problem: null
	};
}

const CAP = 100;

/** Commits on `branch` the release does not have: by its commit when it records one, else by date. */
export async function waiting(repo: string, branch: string, release: { commit: string | null; madeAt: string | null }): Promise<Waiting> {
	if (release.commit) {
		const cmp = await gh<{ status: string; ahead_by: number; behind_by: number }>(`repos/${repo}/compare/${release.commit}...${encodeURIComponent(branch)}`);
		if (!cmp.body) return { kind: 'unknown', reason: cmp.status === 404 ? `commit ${release.commit.slice(0, 7)} is not in ${repo}` : `GitHub compare failed (HTTP ${cmp.status || 'none'})` };
		if (cmp.body.status === 'identical' || cmp.body.status === 'ahead') return { kind: 'commits', count: cmp.body.ahead_by, capped: false, byDate: false };
		if (cmp.body.status === 'behind') return { kind: 'repo_behind', count: cmp.body.behind_by };
		return { kind: 'diverged', ahead: cmp.body.ahead_by };
	}
	if (!release.madeAt) return { kind: 'unknown', reason: 'the release records neither a commit nor a date' };
	const list = await gh<unknown[]>(`repos/${repo}/commits?sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(release.madeAt)}&per_page=${CAP}`);
	if (!list.body) return { kind: 'unknown', reason: `GitHub commit list failed (HTTP ${list.status || 'none'})` };
	return { kind: 'commits', count: list.body.length, capped: list.body.length >= CAP, byDate: true };
}
