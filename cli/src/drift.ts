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
		const base = process.env.KANOOGI_GITHUB_API || 'https://api.github.com';
		const r = await fetch(`${base}/${path}`, { headers, signal: AbortSignal.timeout(15_000) });
		return { status: r.status, body: r.ok ? (await r.json()) as T : null };
	} catch {
		return { status: 0, body: null };
	}
}

type CommitRow = { sha: string; commit: { message: string; committer?: { date?: string } } };

function toHead(branch: string, c: CommitRow): Head {
	return { branch, sha: c.sha, date: c.commit.committer?.date || null, subject: c.commit.message.split('\n')[0] };
}

/** The branch's newest commit; with paths, the newest commit that touches any of them. */
export async function head(repo: string, branch: string | null, paths: string[] = []): Promise<{ head: Head | null; problem: string | null }> {
	let name = branch;
	if (!name) {
		const info = await gh<{ default_branch: string }>(`repos/${repo}`);
		if (!info.body) return { head: null, problem: info.status === 404 ? `${repo} not found (or not visible: sign in with gh, or set GITHUB_TOKEN)` : `could not read ${repo} on GitHub (HTTP ${info.status || 'none'})` };
		name = info.body.default_branch;
	}
	if (paths.length) {
		let best: Head | null = null;
		for (const p of paths) {
			const list = await gh<CommitRow[]>(`repos/${repo}/commits?sha=${encodeURIComponent(name)}&path=${encodeURIComponent(p)}&per_page=1`);
			if (!list.body) return { head: null, problem: `could not read ${repo}@${name} (HTTP ${list.status || 'none'})` };
			const c = list.body[0];
			if (c && (!best || String(c.commit.committer?.date || '') > String(best.date || ''))) best = toHead(name, c);
		}
		return best ? { head: best, problem: null } : { head: null, problem: `no commit on ${repo}@${name} touches ${paths.join(', ')}` };
	}
	const c = await gh<CommitRow>(`repos/${repo}/commits/${encodeURIComponent(name)}`);
	if (!c.body) return { head: null, problem: `could not read ${repo}@${name} (HTTP ${c.status || 'none'})` };
	return { head: toHead(name, c.body), problem: null };
}

const CAP = 100;

/**
 * Commits on `branch` the release does not have: by its commit when it records one, else by date.
 * With paths, only commits touching them count, and the count is by date (GitHub's compare cannot
 * filter by path).
 */
export async function waiting(repo: string, branch: string, release: { commit: string | null; madeAt: string | null }, paths: string[] = []): Promise<Waiting> {
	if (release.commit && !paths.length) {
		const cmp = await gh<{ status: string; ahead_by: number; behind_by: number }>(`repos/${repo}/compare/${release.commit}...${encodeURIComponent(branch)}`);
		if (!cmp.body) return { kind: 'unknown', reason: cmp.status === 404 ? `commit ${release.commit.slice(0, 7)} is not in ${repo}` : `GitHub compare failed (HTTP ${cmp.status || 'none'})` };
		if (cmp.body.status === 'identical' || cmp.body.status === 'ahead') return { kind: 'commits', count: cmp.body.ahead_by, capped: false, byDate: false };
		if (cmp.body.status === 'behind') return { kind: 'repo_behind', count: cmp.body.behind_by };
		return { kind: 'diverged', ahead: cmp.body.ahead_by };
	}
	if (!release.madeAt) return { kind: 'unknown', reason: 'the release records neither a commit nor a date' };
	const shas = new Set<string>();
	let capped = false;
	for (const p of paths.length ? paths : ['']) {
		const list = await gh<Array<{ sha: string }>>(`repos/${repo}/commits?sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(release.madeAt)}&per_page=${CAP}${p ? `&path=${encodeURIComponent(p)}` : ''}`);
		if (!list.body) return { kind: 'unknown', reason: `GitHub commit list failed (HTTP ${list.status || 'none'})` };
		if (list.body.length >= CAP) capped = true;
		for (const c of list.body) shas.add(c.sha);
	}
	return { kind: 'commits', count: shas.size, capped, byDate: true };
}
