// dist/sea/kanoogi: the CLI as ONE executable with Node inside it (a Node single executable
// application), so KanMan for Mac and its users need no Node installed.
//   node build-sea.mjs        (run by npm run build:sea, on macOS, with the Node that will be embedded)
// The result is signed ad hoc; mac/package_release.sh signs it again with a Developer ID.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const [major] = process.versions.node.split('.').map(Number);
if (major < 22) throw new Error(`build:sea needs Node 22 or newer to embed (this is ${process.version})`);
if (process.platform !== 'darwin') throw new Error('build:sea builds the macOS binary; run it on a Mac');

// The embedded Node must be self-contained: a Node linked to Homebrew's libuv, OpenSSL or ICU (brew
// install node) runs here and dies at launch on every other Mac. Official nodejs.org builds link
// only the system's libraries.
const linked = execFileSync('otool', ['-L', process.execPath], { encoding: 'utf8' }).split('\n').slice(1)
	.map(l => l.trim().split(' ')[0]).filter(Boolean);
const foreign = linked.filter(l => !l.startsWith('/usr/lib/') && !l.startsWith('/System/'));
if (foreign.length) throw new Error(`${process.execPath} links ${foreign.join(', ')}: embed an official nodejs.org Node (set KANMAN_BUILD_NODE)`);

const out = 'dist/sea';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
	entryPoints: ['src/sea.ts'],
	outfile: `${out}/kanoogi.cjs`,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: `node${major}`,
	legalComments: 'none',
	logLevel: 'warning'
});
writeFileSync(`${out}/sea-config.json`, JSON.stringify({
	main: `${out}/kanoogi.cjs`,
	output: `${out}/kanoogi.blob`,
	disableExperimentalSEAWarning: true
}));
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
run(process.execPath, ['--experimental-sea-config', `${out}/sea-config.json`]);

const bin = `${out}/kanoogi`;
copyFileSync(process.execPath, bin);
chmodSync(bin, 0o755);
run('codesign', ['--remove-signature', bin]);
run(process.execPath, ['node_modules/postject/dist/cli.js', bin, 'NODE_SEA_BLOB', `${out}/kanoogi.blob`,
	'--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--macho-segment-name', 'NODE_SEA']);
run('codesign', ['--force', '--sign', '-', bin]);
console.log(`built ${bin} (Node ${process.version}, ${process.arch})`);
