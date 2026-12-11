// The entry of the single-file binary (build-sea.mjs). Node's single executable runs a CommonJS
// script, which has no top-level await, so this is bin.ts without it.
import { run } from './main.js';

run(process.argv.slice(2)).then(code => { process.exitCode = code; }, err => {
	process.stderr.write(`${err?.stack || err}\n`);
	process.exitCode = 1;
});
