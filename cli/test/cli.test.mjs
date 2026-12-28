// The CLI end to end against the stand-in (test/standin.mjs): sign-in, renewal under load, every
// read command's --json answer, organization switching, sign-out. Runs the BUILT file, dist/
// kanoogi.mjs, the one KanMan bundles.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStandin, REL_PROD, REL_TEST, REL_OLD } from './standin.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'kanoogi.mjs');
// KANOOGI_TEST_BIN=dist/sea/kanoogi runs every test against the single-file binary instead.
const BIN = process.env.KANOOGI_TEST_BIN || null;
let standin;
let env;

function run(args, { extraEnv = {}, onStderr } = {}) {
	return new Promise(resolve => {
		const child = spawn(BIN || process.execPath, BIN ? args : [CLI, ...args], { env: { ...env, ...extraEnv } });
		let stdout = '', stderr = '';
		child.stdout.on('data', c => { stdout += c; });
		child.stderr.on('data', c => { stderr += c; onStderr?.(stderr); });
		child.on('close', code => {
			let json = null;
			try { json = JSON.parse(stdout); } catch { /* human output */ }
			resolve({ code, stdout, stderr, json });
		});
	});
}

/** Run `kanoogi login`, playing the browser: follow the printed URL to the loopback callback. */
async function login(extraQuery = '', args = []) {
	let followed = false;
	return run(['login', '--no-browser', '--json', ...args], {
		onStderr: async text => {
			const m = /(http:\/\/127\.0\.0\.1:\d+\/api\/publishing\/v1\/oauth\/authorize\S+)/.exec(text);
			if (!m || followed) return;
			followed = true;
			const consent = await fetch(m[1] + extraQuery, { redirect: 'manual' });
			await fetch(consent.headers.get('location'));
		}
	});
}

before(async () => {
	standin = await startStandin();
	const home = mkdtempSync(join(tmpdir(), 'kanoogi-cli-test-'));
	env = { ...process.env, KANOOGI_API: standin.origin, KANOOGI_STATE_DIR: join(home, 'state'), KANOOGI_CREDENTIAL_STORE: 'file', GITHUB_TOKEN: '', KANOOGI_PUBLISHER_TOKEN: '', KANOOGI_ORG: '' };
	delete env.KANOOGI_PUBLISHER_TOKEN;
	delete env.KANOOGI_ORG;
	env.HOME = home;
});
after(() => standin.close());

test('not signed in: exit 3 and a stable error', async () => {
	const r = await run(['whoami', '--json']);
	assert.equal(r.code, 3);
	assert.deepEqual(r.json, { schema: 'kanoogi.cli/1', command: 'whoami', ok: false, error: { code: 'not_signed_in', message: `Not signed in to ${standin.origin}. Run kanoogi login.` } });
});

test('Deny on the consent page signs nobody in', async () => {
	const r = await login('&test_deny=1');
	assert.equal(r.code, 1);
	assert.equal(r.json.error.code, 'access_denied');
});

test('login asks for the read scopes only and saves the sign-in where only this user can read it', async () => {
	const r = await login();
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.json.ok, true);
	assert.deepEqual(r.json.data.scopes, ['mcp:observe', 'mcp:read', 'support:read']);
	assert.equal(r.json.data.store, 'file');
	assert.equal(r.json.organization.slug, 'chris-games');
	const mode = statSync(join(env.KANOOGI_STATE_DIR, 'credentials.json')).mode & 0o777;
	assert.equal(mode, 0o600);
	const client = [...standin.state.clients.values()].at(-1);
	assert.equal(client.client_name, 'KanMan (kanoogi CLI)');
	assert.match(client.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
});

test('whoami and orgs', async () => {
	const who = await run(['whoami', '--json']);
	assert.equal(who.code, 0, who.stderr);
	assert.deepEqual(Object.keys(who.json.data).sort(), ['activeOrganization', 'api', 'organizations', 'readOnly', 'scopes', 'signedInAt', 'source', 'store', 'subject']);
	assert.equal(who.json.data.source, 'signin');
	assert.equal(who.json.data.organizations.length, 2);
	const orgs = await run(['orgs', '--json']);
	assert.equal(orgs.json.data.active, standin.ORG_A.id);
	assert.deepEqual(orgs.json.data.organizations.map(o => o.slug), ['chris-games', 'other-games']);
});

test('games: each game with its Production and Test release and the commit each was built from', async () => {
	const folder = mkdtempSync(join(tmpdir(), 'kanoogi-proj-'));
	writeFileSync(join(folder, 'kanoogi.json'), JSON.stringify({ game: 'rock-war' }));
	const r = await run(['games', '--json', '--project', folder]);
	assert.equal(r.code, 0, r.stderr);
	const [rock, fresh] = r.json.data.games;
	assert.equal(rock.slug, 'rock-war');
	assert.deepEqual(rock.environments, ['alpha']);
	assert.deepEqual(rock.tracks.map(t => [t.track, t.version, t.releaseId]), [['production', '0.4.1', REL_PROD], ['test', '0.4.3', REL_TEST]]);
	// Production's release is not on the first page: it is looked up by id for its commit.
	assert.equal(rock.tracks[0].commit, 'a'.repeat(40));
	assert.equal(rock.tracks[1].commit, 'b'.repeat(40));
	assert.equal(rock.tracks[1].audience, 'game alpha');
	// Production ships only a Mac package (a desktop game); Test is the web client.
	assert.deepEqual(rock.tracks.map(t => t.platforms), [['Mac'], ['Web']]);
	assert.deepEqual(rock.tracks[0].packages, [{ target: 'macos-universal', platform: 'Mac (universal)', fileName: 'RockWar-0.4.1.pkg', bytes: 5337973, digest: 'c'.repeat(64) }]);
	assert.deepEqual(rock.tracks[1].packages, []);
	// Production is published: its download link, absolute on the site the CLI talks to.
	assert.deepEqual(rock.tracks[0].downloads, [{ target: 'macos-universal', platform: 'Mac (universal)', fileName: 'RockWar-0.4.1.pkg', bytes: 5337973, digest: 'c'.repeat(64), url: `${standin.origin}/games/releases/rock-war/download/macos-universal`, primary: true }]);
	assert.equal(rock.tracks[0].primaryDownload, 'macos-universal');
	assert.deepEqual([rock.tracks[1].downloads, rock.tracks[1].primaryDownload], [[], null]);
	assert.equal(rock.project.path, join(folder, 'kanoogi.json'));
	assert.equal(rock.project.repo, null);
	assert.deepEqual(fresh.tracks, []);
	assert.deepEqual(r.json.data.unknownProjects, []);
});

test('games: one broken game folder is reported on its own and hides no game (0.1.3 blanked the page)', async () => {
	const good = mkdtempSync(join(tmpdir(), 'kanoogi-good-'));
	writeFileSync(join(good, 'kanoogi.json'), JSON.stringify({ game: 'rock-war' }));
	// The 0.1.3 case: pathsFrom names a part of a file that is no longer there.
	const stale = mkdtempSync(join(tmpdir(), 'kanoogi-stale-'));
	mkdirSync(join(stale, 'tools'));
	writeFileSync(join(stale, 'tools', 'game-paths.json'), JSON.stringify({ schema: 'x' }));
	writeFileSync(join(stale, 'kanoogi.json'), JSON.stringify({ game: 'rock-war', repo: 'acme/mono', pathsFrom: 'tools/game-paths.json#/units' }));
	const missing = mkdtempSync(join(tmpdir(), 'kanoogi-none-'));
	const r = await run(['games', '--json', '--project', stale, '--project', good, '--project', missing]);
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(r.json.data.games.map(g => g.slug), ['rock-war', 'new-game']);
	assert.equal(r.json.data.games[0].project.path, join(good, 'kanoogi.json'));
	assert.deepEqual(r.json.data.projectProblems.map(p => [p.folder, p.code]), [[stale, 'bad_project'], [missing, 'no_project']]);
	assert.match(r.json.data.projectProblems[0].message, /has nothing at \/units/);
	const text = await run(['games', '--project', stale]);
	assert.equal(text.code, 0, text.stderr);
	assert.match(text.stdout, /has nothing at \/units/);
});

// A desktop build the game offers itself, outside Kanoogi's releases: its receipts in the game folder, and what each
// public download serves, from its headers only (HEAD), matched by size and CRC-32C.
test('games: desktop build receipts, and which build each public download serves', async t => {
	const served = new Map([
		['/mac/latest.pkg', { bytes: 45491101, crc: 'PcV+Sw==', modified: 'Sat, 26 Dec 2026 05:09:11 GMT' }],
		['/mac/old.pkg', { bytes: 736886242, crc: 'FaJ/Qw==', modified: 'Fri, 02 Oct 2026 06:04:30 GMT' }],
		['/mac/nocrc.pkg', { bytes: 45491101, crc: null, modified: null }]
	]);
	const methods = [];
	const server = createServer((req, res) => {
		methods.push(req.method);
		const f = served.get(req.url);
		if (!f) { res.writeHead(404); return res.end(); }
		const h = { 'Content-Length': String(f.bytes) };
		if (f.crc) h['x-goog-hash'] = `crc32c=${f.crc},md5=AAAA`;
		if (f.modified) h['Last-Modified'] = f.modified;
		res.writeHead(200, h); res.end();
	});
	server.listen(0, '127.0.0.1'); await once(server, 'listening');
	t.after(() => server.close());
	const base = `http://127.0.0.1:${server.address().port}`;
	const folder = mkdtempSync(join(tmpdir(), 'kanoogi-desktop-'));
	mkdirSync(join(folder, 'release', 'mac-builds'), { recursive: true });
	const receipt = (version, builtAt, bytes, crc32c, extra = {}) => ({
		schema: 'kanman.desktop-build/1', platform: 'mac', app: 'Rock War', bundleId: 'com.example.rockwar', version, commit: 'c'.repeat(40), builtAt,
		file: { name: 'RockWar.pkg', bytes, sha256: version.replace(/\D/g, '').padEnd(64, '0'), crc32c }, signedBy: 'Developer ID Installer: X (T)',
		notarization: { id: 'n-' + version, stapled: true }, uploads: [], ...extra });
	writeFileSync(join(folder, 'release', 'mac-builds', '0.6.22-d28f8342.json'), JSON.stringify(receipt('0.6.22', '2026-12-26T05:09:11Z', 45491101, 'PcV+Sw==')));
	writeFileSync(join(folder, 'release', 'mac-builds', '0.6.1-00000000.json'), JSON.stringify(receipt('0.6.1', '2026-11-01T00:00:00Z', 1234, 'AAAAAA==', { uploads: [{ url: `${base}/mac/latest.pkg`, at: '2026-11-01T01:00:00Z' }] })));
	writeFileSync(join(folder, 'release', 'mac-builds', 'broken.json'), '{"schema":"something else"}');
	writeFileSync(join(folder, 'kanoogi.json'), JSON.stringify({ game: 'rock-war', desktopBuilds: 'release/mac-builds', downloads: [
		{ platform: 'mac', url: `${base}/mac/latest.pkg` }, { platform: 'mac', url: `${base}/mac/old.pkg` },
		{ platform: 'mac', url: `${base}/mac/nocrc.pkg` }, { platform: 'mac', url: `${base}/mac/gone.pkg` }] }));
	const r = await run(['games', '--json', '--project', folder]);
	assert.equal(r.code, 0, r.stderr);
	const d = r.json.data.games.find(g => g.slug === 'rock-war').desktop;
	assert.deepEqual(d.builds.map(b => [b.version, b.receipt, b.notarization?.id]), [['0.6.22', join('release', 'mac-builds', '0.6.22-d28f8342.json'), 'n-0.6.22'], ['0.6.1', join('release', 'mac-builds', '0.6.1-00000000.json'), 'n-0.6.1']]);
	assert.deepEqual(d.builds[1].uploads, [{ url: `${base}/mac/latest.pkg`, at: '2026-11-01T01:00:00Z' }]);
	assert.deepEqual(d.downloads.map(x => [x.status, x.serving?.version ?? null, x.serving?.proof ?? null]), [['ok', '0.6.22', 'crc32c'], ['ok', null, null], ['ok', '0.6.22', 'size'], ['missing', null, null]]);
	assert.deepEqual([d.downloads[1].bytes, d.downloads[1].crc32c, d.downloads[1].lastModified], [736886242, 'FaJ/Qw==', '2026-10-02T06:04:30.000Z']);
	assert.deepEqual(d.problems, [`${join('release', 'mac-builds', 'broken.json')} is not a kanman.desktop-build/1 receipt`]);
	assert.ok(methods.every(m => m === 'HEAD'), 'only the headers are asked for, never the file');
	// A game folder without either field has no desktop part.
	const plain = mkdtempSync(join(tmpdir(), 'kanoogi-plain-'));
	writeFileSync(join(plain, 'kanoogi.json'), JSON.stringify({ game: 'rock-war' }));
	assert.equal((await run(['games', '--json', '--project', plain])).json.data.games[0].desktop, null);
	const text = await run(['games', '--project', folder]);
	assert.equal(text.code, 0, text.stderr);
	assert.match(text.stdout, /serves 0\.6\.22 \(release\/mac-builds\/0\.6\.22-d28f8342\.json\)/);
	assert.match(text.stdout, /serves a file with NO receipt: 737 MB/);
	assert.match(text.stdout, /nothing there \(HTTP 404\)/);
});

test('games: a download must be https, and desktopBuilds a plain path in the folder', async () => {
	for (const [bad, message] of [[{ downloads: [{ platform: 'mac', url: 'http://example.com/a.pkg' }] }, /must be an https address/], [{ desktopBuilds: '../elsewhere' }, /is not a plain path/], [{ downloads: [{ url: 'https://example.com/a.pkg' }] }, /needs a "platform"/]]) {
		const folder = mkdtempSync(join(tmpdir(), 'kanoogi-bad-'));
		writeFileSync(join(folder, 'kanoogi.json'), JSON.stringify({ game: 'rock-war', ...bad }));
		const r = await run(['games', '--json', '--project', folder]);
		assert.equal(r.code, 0, r.stderr);
		assert.match(r.json.data.projectProblems[0].message, message);
	}
});

test('releases: every page with --all, and which track each release is on', async () => {
	const r = await run(['releases', 'rock-war', '--all', '--json']);
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(r.json.data.releases.map(x => [x.releaseId, x.tracks]), [[REL_TEST, ['test']], [REL_OLD, []]]);
	assert.equal(r.json.data.nextCursor, null);
	// Packages: known targets in order, an unknown one last under its own name; none is [].
	const [withNone, withPackages] = r.json.data.releases;
	assert.deepEqual([withNone.packages, withNone.profiles, withNone.platforms], [[], ['web'], ['Web']]);
	assert.deepEqual(withNone.client, { entry: 'index.html', totalBytes: 30, files: [{ name: 'app.js', bytes: 20, digest: 'b'.repeat(64) }, { name: 'index.html', bytes: 10, digest: 'a'.repeat(64) }] });
	// Only packages, no client: a desktop game, not an empty web release.
	assert.deepEqual(withPackages.platforms, ['Mac', 'Linux', 'beos-ppc']);
	assert.equal(withPackages.client, null);
	// Neither is the published release, so neither has download links.
	assert.deepEqual([withNone.downloads, withPackages.downloads], [[], []]);
	assert.deepEqual(r.json.data.tracks.find(t => t.track === 'test').platforms, ['Web']);
	assert.deepEqual(withPackages.profiles, ['native_desktop']);
	assert.deepEqual(withPackages.packages.map(p => [p.target, p.platform]), [['macos-universal', 'Mac (universal)'], ['linux-x64', 'Linux (x64)'], ['beos-ppc', 'beos-ppc']]);
	assert.deepEqual(withPackages.packages[0], { target: 'macos-universal', platform: 'Mac (universal)', fileName: 'RockWar-0.4.0.pkg', bytes: 5337973, digest: 'f'.repeat(64) });
	const human = await run(['releases', 'rock-war', '--all']);
	assert.match(human.stdout, /PACKAGES/);
	assert.match(human.stdout, /macos-universal,linux-x64,beos-ppc/);
	const one = await run(['releases', 'rock-war', '--json']);
	assert.equal(one.json.data.nextCursor, 'page2');
	const bad = await run(['releases', 'Not A Slug', '--json']);
	assert.equal(bad.code, 2);
	assert.equal(bad.json.error.code, 'usage');
});

test('--org picks another publisher by slug; an unknown one is refused by name', async () => {
	const r = await run(['games', '--json', '--org', 'other-games']);
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.json.organization.slug, 'other-games');
	assert.equal(standin.state.lastOrgHeader, standin.ORG_B.id);
	const bad = await run(['games', '--json', '--org', 'nope']);
	assert.equal(bad.json.error.code, 'unknown_org');
});

test('servers, health, logs and support answer under data', async () => {
	const s = await run(['sessions', '--json']);
	assert.equal(s.json.data.yourCredits, 10);
	const h = await run(['health', 'rock-war', '--json']);
	assert.deepEqual(Object.keys(h.json.data).sort(), ['game', 'health', 'testUsage']);
	const l = await run(['logs', 'rock-war', '--minutes', '30', '--severity', 'warning', '--json']);
	assert.equal(l.json.data.minutes, 30);
	assert.equal(l.json.data.severity, 'WARNING');
	const sl = await run(['logs', '--session', `ses_${'c'.repeat(32)}`, '--json']);
	assert.deepEqual(sl.json.data.lines, ['up']);
	const list = await run(['support', 'list', '--json']);
	assert.equal(list.json.command, 'support list');
	assert.deepEqual(list.json.data.tickets, []);
	const get = await run(['support', 'get', 'tkt_00000000-0000-4000-8000-000000000000', '--json']);
	assert.deepEqual(Object.keys(get.json.data).sort(), ['messages', 'ticket']);
});

test('a game on dedicated servers: logs sends it to its sessions, never asks for service logs', async () => {
	standin.state.calls.length = 0;
	const l = await run(['logs', 'dedicated-game', '--json']);
	assert.equal(l.code, 1);
	assert.equal(l.json.ok, false);
	assert.equal(l.json.error.code, 'not_managed');
	assert.match(l.json.error.message, /kanoogi sessions dedicated-game/);
	assert.doesNotMatch(l.json.error.message, /kanoogi_|org_/);
	assert.deepEqual(standin.state.calls.map(c => c.tool), ['kanoogi_game_health']);
	// Its sessions, by game, and a session's log with nothing left on the host.
	const s = await run(['sessions', 'dedicated-game', '--json']);
	assert.deepEqual(s.json.data.sessions.map(x => x.sessionId), [`ses_${'d'.repeat(32)}`]);
	assert.equal(standin.state.calls.at(-1).input.slug, 'dedicated-game');
	const none = await run(['sessions', 'rock-war', '--json']);
	assert.deepEqual(none.json.data.sessions, []);
	const sl = await run(['logs', '--session', `ses_${'d'.repeat(32)}`, '--json']);
	assert.equal(sl.json.data.available, false);
	assert.deepEqual(sl.json.data.lines, []);
	// A managed game still reads its service logs.
	standin.state.calls.length = 0;
	const m = await run(['logs', 'rock-war', '--json']);
	assert.equal(m.json.ok, true);
	assert.deepEqual(standin.state.calls.map(c => c.tool), ['kanoogi_game_health', 'kanoogi_game_logs']);
});

test("an API refusal reaches a person without the API's tool names or the organization id", async () => {
	const r = await run(['logs', 'refusing-game', '--json']);
	assert.equal(r.json.error.code, 'not_found');
	assert.doesNotMatch(r.json.error.message, /kanoogi_|org_|as organization/);
	assert.match(r.json.error.message, /"kanoogi logs --session" \(sessionIds from "kanoogi sessions"\)\.$/);
});

test('renewal under load: eight commands at once, each renewing, never reuse a refresh token', async () => {
	// A one-second access token: every command below finds it due and renews it.
	standin.state.accessTtl = 1;
	await login();
	const before = standin.state.refreshCalls;
	const results = await Promise.all(Array.from({ length: 8 }, () => run(['whoami', '--json'])));
	for (const r of results) assert.equal(r.code, 0, r.stdout + r.stderr);
	// Each renewal used the newest token: had two used the same one, the family would be revoked
	// and the later commands refused.
	assert.ok(standin.state.refreshCalls - before >= 1);
	assert.ok([...standin.state.families.values()].some(f => !f.revoked));
	standin.state.accessTtl = 3600;
});

test('logout revokes at Kanoogi and forgets the sign-in', async () => {
	const r = await run(['logout', '--json']);
	assert.equal(r.code, 0);
	assert.equal(r.json.data.hadSignin, true);
	assert.equal(r.json.data.revoked, true);
	assert.ok(standin.state.revoked.some(t => t.startsWith('kmcp_rt_')));
	const who = await run(['whoami', '--json']);
	assert.equal(who.code, 3);
});

test('KANOOGI_PUBLISHER_TOKEN is used instead of a sign-in (CI)', async () => {
	const signed = await login();
	assert.equal(signed.code, 0);
	const token = [...standin.state.access.keys()].at(-1);
	const r = await run(['whoami', '--json'], { extraEnv: { KANOOGI_PUBLISHER_TOKEN: token, KANOOGI_STATE_DIR: join(env.HOME, 'empty') } });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.json.data.source, 'env');
});

test('human output', async () => {
	await login();
	const r = await run(['games']);
	assert.match(r.stdout, /Rock War \(rock-war\)/);
	assert.match(r.stdout, /PRODUCTION\s+0\.4\.1\s+Mac\s+aaaaaaa/);
	assert.match(r.stdout, /TEST\s+0\.4\.3\s+Web\s+bbbbbbb/);
	mkdirSync(env.KANOOGI_STATE_DIR, { recursive: true });
});

test('games: drift counts only commits on the game\'s own paths (a game inside a monorepo)', async () => {
	// A fake GitHub: four commits on main, two on the game's paths after Production's date.
	const { createServer } = await import('node:http');
	const commits = [
		{ sha: 'c'.repeat(40), date: '2026-12-09T09:00:00Z', file: 'OmniServer/main.cpp', message: 'engine fix' },
		{ sha: 'd'.repeat(40), date: '2026-12-09T08:00:00Z', file: 'KanoogiMain/site.js', message: 'site only' },
		{ sha: 'e'.repeat(40), date: '2026-12-08T12:00:00Z', file: 'gamedata/units.json', message: 'unit data' },
		{ sha: 'f'.repeat(40), date: '2026-11-10T00:00:00Z', file: 'gamedata/old.json', message: 'before the release' }
	];
	const seen = [];
	const gh = createServer((req, res) => {
		const u = new URL(req.url, 'http://x');
		seen.push(u.pathname + u.search);
		res.setHeader('Content-Type', 'application/json');
		if (u.pathname === '/repos/acme/mono') return res.end(JSON.stringify({ default_branch: 'main' }));
		if (u.pathname === '/repos/acme/mono/commits') {
			const path = u.searchParams.get('path') || '';
			const since = u.searchParams.get('since');
			let list = commits.filter(c => !path || c.file === path || c.file.startsWith(path + '/'));
			if (since) list = list.filter(c => c.date >= since);
			list = list.slice(0, Number(u.searchParams.get('per_page') || 30));
			return res.end(JSON.stringify(list.map(c => ({ sha: c.sha, commit: { message: c.message, committer: { date: c.date } } }))));
		}
		res.statusCode = 404; res.end('{}');
	});
	await new Promise(r => gh.listen(0, '127.0.0.1', r));
	try {
		const folder = mkdtempSync(join(tmpdir(), 'kanoogi-mono-'));
		mkdirSync(join(folder, 'tools'));
		writeFileSync(join(folder, 'tools', 'game-paths.json'), JSON.stringify({ units: { engine: { paths: ['OmniServer/**'] }, data: { paths: ['gamedata/*.json'] } }, elsewhere: { site: { paths: ['KanoogiMain/**'] } } }));
		writeFileSync(join(folder, 'kanoogi.json'), JSON.stringify({ game: 'rock-war', repo: 'acme/mono', pathsFrom: 'tools/game-paths.json#/units' }));
		const r = await run(['games', '--json', '--project', folder], { extraEnv: { KANOOGI_GITHUB_API: `http://127.0.0.1:${gh.address().port}` } });
		assert.equal(r.code, 0, r.stderr);
		const rock = r.json.data.games.find(g => g.slug === 'rock-war');
		// Only the lists under /units, and gamedata/*.json is cut to its folder.
		assert.deepEqual(rock.project.paths, ['OmniServer', 'gamedata']);
		// The head is the newest commit on the paths, not the site-only commit.
		assert.equal(rock.head.sha, 'c'.repeat(40));
		const prod = rock.tracks.find(t => t.track === 'production');
		// Production's release (made 2026-11-20) records a commit, but with paths the count is by date: c and e.
		assert.deepEqual(prod.waiting, { kind: 'commits', count: 2, capped: false, byDate: true });
		assert.ok(seen.every(s => !s.includes('/compare/')), 'no compare: it cannot filter by path');
		// A path that leaves the repo is refused: that folder is reported, and the games still come back.
		writeFileSync(join(folder, 'kanoogi.json'), JSON.stringify({ game: 'rock-war', repo: 'acme/mono', paths: ['../etc'] }));
		const bad = await run(['games', '--json', '--project', folder]);
		assert.equal(bad.code, 0, bad.stderr);
		assert.deepEqual(bad.json.data.projectProblems.map(p => [p.folder, p.code]), [[folder, 'bad_project']]);
		assert.equal(bad.json.data.games.find(g => g.slug === 'rock-war').project, null);
	} finally {
		gh.close();
	}
});

// Build status is independent of publisher sign-in and never runs a project command.
test('local builds bind a result to its game, repository, branch and exact commit', async () => {
	const state = mkdtempSync(join(tmpdir(), 'build-status-'));
	const dir = join(state, 'builds');
	const opts = { extraEnv: { KANOOGI_STATE_DIR: state, KANOOGI_API: 'http://127.0.0.1:1' } };
	const args = ['builds','status','--json'];
	assert.deepEqual((await run(args,opts)).json.data,{builds:[],rejected:0});
	mkdirSync(dir, { mode:0o700 });
	const now = Math.floor(Date.now()/1000);
	const sha = 'a'.repeat(40);
	const j = { id:17, sha, state:'passed', updatedAt:now, counts:{pass:14,fail:0,skipped:2,cancelled:0}, checksum:'c'.repeat(64), gates:{compile:'passed', tests:'passed'} };
	const f = { schema:'kanman.build-status/1',game:'sample',repo:'studio/sample',branch:'main',target:'linux',recipe:'full',condition:'complete',updatedAt:now,head:sha,jobs:[j] };
	const save = data => writeFileSync(join(dir,'sample.json'),JSON.stringify(data),{mode:0o600});
	save(f);
	const { json } = await run(args,opts);
	assert.equal(json.command,'builds status');
	assert.equal(json.organization,null);
	assert.deepEqual(json.data.builds,[{...f,status:'passed'}]);
	assert.match((await run(args.slice(0,2),opts)).stdout,/14 passed/);
	const project = {game:f.game,repo:f.repo,branch:f.branch};
	const filter = async p => {
		writeFileSync(join(state,'kanoogi.json'),JSON.stringify(p));
		return (await run([...args,'--project',state],opts)).json.data.builds;
	};
	assert.equal((await filter(project)).length,1);
	assert.equal((await filter({...project,repo:'another/sample'})).length,0);
	assert.equal((await filter({...project,branch:'dev'})).length,0);
	const next = 'd'.repeat(40);
	save({...f,head:next,condition:'pending'});
	assert.equal((await run(args,opts)).json.data.builds[0].status,'pending');
	save({...f,updatedAt:now-400,jobs:[{...j,updatedAt:now-500}]});
	assert.equal((await run(args,opts)).json.data.builds[0].status,'stale');
	save({...f,jobs:[{...j,state:'failed',gates:{tests:'failed'},counts:{...j.counts,fail:1}}]});
	assert.match((await run(args.slice(0,2),opts)).stdout,/tests failed/);
	save({...f,condition:'building',jobs:[{id:18,sha,state:'running',updatedAt:now}]});
	assert.equal((await run(args,opts)).json.data.builds[0].status,'building');
	for (const bad of [{head:next},{jobs:[j,j]},{jobs:[{...j,gates:{tests:'failed'}}]}, {jobs:[{...j,counts:{...j.counts,fail:2}}]}, {game:'other'},{extra:'private-data'}, {head:'bad'}, {branch:'x\ny'}]) {
		save({...f,...bad});
		const r=await run(args,opts);
		assert.deepEqual(r.json.data,{builds:[],rejected:1});
		assert.doesNotMatch(r.stdout+r.stderr,/private-data/);
	}
	const fs = await import('node:fs');
	fs.writeFileSync(join(dir,'sample.json'),'x'.repeat(65537));
	assert.equal((await run(args,opts)).json.data.rejected,1);
	if (process.platform !== 'win32') {
		fs.symlinkSync(join(dir,'sample.json'),join(dir,'alias.json'));
		assert.equal((await run(args,opts)).json.data.rejected,2);
	}
	assert.equal((await run(['builds','start','--json'],opts)).code,2);
});

test('local game tests are private, scoped and independent of build verdicts', async () => {
	const state = mkdtempSync(join(tmpdir(), 'game-tests-'));
	const dir = join(state,'game-tests');
	mkdirSync(dir,{mode:0o700});
	const opts = {extraEnv:{KANOOGI_STATE_DIR:state,KANOOGI_API:'http://127.0.0.1:1'}};
	const args = ['builds','status','--json'];
	const now = Math.floor(Date.now()/1000);
	const t = {id:'a'.repeat(32), game:'sample',repo:'studio/sample',branch:'main',title:'Quick game',owner:'QA',
		session:'codex://threads/12345678-1234-1234-1234-123456789abc',machine:'local',location:'device',display:'Tablet',
		mode:'silent',state:'running',startedAt:now-90,updatedAt:now,clients:[{pid:42,app:'Sample'}]};
	const file = join(dir,'activity.json');
	const save = tests => writeFileSync(file,JSON.stringify({schema:'kanman.game-tests/1',tests}),{mode:0o600});
	save([t]);
	assert.deepEqual((await run(args,opts)).json.data,{builds:[],rejected:0,gameTests:[t]});
	const output = (await run(args.slice(0,2),opts)).stdout;
	for (const s of [t.title,t.session,'device Tablet','PID 42',t.owner,t.mode,new Date(t.startedAt*1000).toISOString()])
		assert.ok(output.includes(s));
	const browser = {...t,location:'window',display:'Game',state:'finished',
		clients:[{app:'Chromium',pid:43,url:'https://example.org/game/',exitCode:0}]};
	save([browser]);
	assert.deepEqual((await run(args,opts)).json.data.gameTests,[browser]);
	assert.match((await run(args.slice(0,2),opts)).stdout,/PID 43 · https:\/\/example.org\/game\/ · exited 0/);
	for (const url of ['https://secret@example.org/', 'https://example.org/?secret', 'https://example.org/#secret',
		'file:///secret']) {
		save([{...browser,clients:[{...browser.clients[0],url}]}]);
		const r = await run(args,opts);
		assert.equal(r.json.data.rejected,1);
		assert.doesNotMatch(r.stdout+r.stderr,/secret/);
	}
	save([t]);
	writeFileSync(join(state,'kanoogi.json'),JSON.stringify({game:t.game,repo:t.repo,branch:'other'}));
	assert.deepEqual((await run([...args,'--project',state],opts)).json.data,{builds:[],rejected:0});
	save([{...t,updatedAt:now-45}]);
	assert.equal((await run(args,opts)).json.data.gameTests[0].state,'stale');
	for (const bad of [{session:'https://example.org/'},{session:t.session+'?x=secret'}, {startedAt:now+180},
		{clients:[]}, {clients:[...t.clients,...t.clients]}, {mode:'other'}, {title:'hidden\ntext'}, {command:'secret'}]) {
		save([{...t,...bad}]);
		const r = await run(args,opts);
		assert.deepEqual(r.json.data,{builds:[],rejected:1});
		assert.doesNotMatch(r.stdout+r.stderr,/secret/);
	}
	if (process.platform !== 'win32') {
		const fs = await import('node:fs');
		save([t]);
		fs.chmodSync(file,0o644);
		assert.equal((await run(args,opts)).json.data.rejected,1);
	}
});
