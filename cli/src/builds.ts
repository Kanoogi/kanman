import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { gameTests } from './gameTests.js';
import { CliError, stateDir } from './config.js';
import { readProject } from './project.js';

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const label = z.string().max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const number = z.number().int().nonnegative();
const counts = z.strictObject({ pass: number, fail: number, skipped: number, cancelled: number });
const job = z.strictObject({
	id: number.positive(), sha, updatedAt: number,
	state: z.enum(['queued', 'running', 'passed', 'failed', 'unavailable']),
	counts: counts.optional(),
	checksum: z.string().regex(/^[a-f0-9]{64}$/).optional(),
	gates: z.record(label, z.enum(['passed', 'failed', 'incomplete'])).optional()
}).refine(j => {
	if (j.state !== 'passed' && j.state !== 'failed') return !j.counts && !j.checksum && !j.gates;
	if (!j.checksum || !j.counts || !j.gates) return false;
	const gates = Object.values(j.gates);
	if (!gates.length || gates.length > 100) return false;
	if (j.state === 'failed') return gates.includes('failed');
	return j.counts.pass > 0 && !j.counts.fail && !j.counts.cancelled && gates.every(s => s === 'passed');
});
const feed = z.strictObject({
	schema: z.literal('kanman.build-status/1'), game: z.string().max(100).regex(slug),
	repo: z.string().max(180).regex(/^[\w.-]+\/[\w.-]+$/), branch: z.string().max(160).regex(/^[\w./-]+$/),
	target: label, recipe: label, head: sha.nullable(), updatedAt: number,
	condition: z.enum(['building', 'complete', 'busy', 'pending', 'offline', 'review', 'unavailable', 'paused']),
	jobs: z.array(job).max(10)
});

function readPrivate(path: string, max = 65536): unknown {
	const before = lstatSync(path);
	if (!before.isFile()) throw Error();
	const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > max || stat.ino !== before.ino || stat.dev !== before.dev ||
			(process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error();
		const bytes = Buffer.alloc(stat.size);
		if (readSync(fd, bytes, 0, stat.size, 0) !== stat.size) throw Error();
		return JSON.parse(bytes.toString('utf8'));
	} finally { closeSync(fd); }
}

function readStatus(path: string, name: string, now: number) {
	const f = feed.parse(readPrivate(path));
	if (name !== f.game + '.json' || f.updatedAt > now + 60 ||
		f.jobs.some(j => j.updatedAt > f.updatedAt + 60) ||
		new Set(f.jobs.map(j => j.id)).size !== f.jobs.length ||
		new Set(f.jobs.map(j => j.sha)).size !== f.jobs.length) throw Error();
	const current = f.jobs.find(j => j.sha === f.head);
	if (f.condition === 'complete' && (!current || !['passed','failed'].includes(current.state))) throw Error();
	if (!f.head && !['offline','paused'].includes(f.condition)) throw Error();
	const status = now - f.updatedAt > 360 ? 'stale' : f.condition === 'complete' ? current!.state : f.condition;
	return { ...f, status };
}

// Machine-local data only. A project selects an identity, never a result path or command.
export function cmdBuilds(projects: string[]) {
	const selected = projects.map(folder => {
		try { return readProject(folder); } catch { throw new CliError('bad_project', 'Cannot identify this game folder.'); }
	});
	const dir = join(stateDir(), 'builds');
	const builds: ReturnType<typeof readStatus>[] = [];
	let rejected = 0;
	const now = Math.floor(Date.now() / 1000);
	let names: string[] = [];
	try {
		const s = lstatSync(dir);
		if (!s.isDirectory() || (process.getuid && (s.uid !== process.getuid() || (s.mode & 0o077)))) throw Error();
		names = readdirSync(dir).filter(n => n.endsWith('.json')).sort();
		if (names.length > 100) throw Error();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CliError('bad_builds', 'Cannot read the private builds folder.');
	}
	for (const name of names) {
		if (selected.length && !selected.some(p => name === p.game + '.json')) continue;
		try {
			const b = readStatus(join(dir, name), name, now);
			if (selected.length && !selected.some(p => p.game === b.game && p.repo === b.repo && p.branch === b.branch)) continue;
			builds.push(b);
		} catch { rejected++; }
	}
	let tests: ReturnType<typeof gameTests> = [];
	try {
		const folder = join(stateDir(), 'game-tests');
		const stat = lstatSync(folder);
		if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error();
		tests = gameTests(readPrivate(join(folder,'activity.json'), 524288), now).filter(t =>
			!selected.length || selected.some(p => p.game === t.game && p.repo === t.repo && p.branch === t.branch));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') rejected++;
	}
	return { organization: null, data: { builds, rejected, ...(tests.length ? { gameTests: tests } : {}) } };
}

export function buildsText(data: ReturnType<typeof cmdBuilds>['data']) {
	const lines = [];
	for (const t of data.gameTests ?? []) {
		lines.push('Game test ' + t.id + ' · ' + t.game + ' · ' + t.title + ' · ' + t.state + ' · ' + t.mode,
			'  ' + t.owner + ' ' + t.session + ' · ' + t.machine + ' · ' + t.location + ' ' + t.display +
			' · ' + new Date(t.startedAt * 1000).toISOString(),
			'  ' + t.clients.map(c => c.app + ' PID ' + c.pid +
				(c.url ? ' · ' + c.url : '') + (c.exitCode === undefined ? '' : ' · exited ' + c.exitCode)).join(', '));
	}
	for (const b of data.builds) {
		lines.push(b.game + ' · ' + b.repo + ' · ' + b.target + ' / ' + b.recipe,
			b.branch + ' ' + (b.head ?? 'unknown') + ' · ' + b.status.toUpperCase() + ' · checked ' + new Date(b.updatedAt * 1000).toISOString());
		for (const j of b.jobs) {
			let text = '  #' + j.id + '  ' + j.sha.slice(0, 12) + '  ' + j.state;
			const c = j.counts;
			if (c) text += '  ' + c.pass + ' passed, ' + c.fail + ' failed, ' + c.skipped + ' skipped, ' + c.cancelled + ' cancelled';
			lines.push(text);
			if (j.gates) for (const [name, result] of Object.entries(j.gates)) if (result !== 'passed') lines.push('    ' + name + ' ' + result);
		}
	}
	if (!lines.length) lines.push('No connected local builds.');
	if (data.rejected) lines.push('Unreadable or invalid build reports: ' + data.rejected);
	return lines.join('\n') + '\n';
}
