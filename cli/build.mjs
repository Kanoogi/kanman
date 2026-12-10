// One file, dist/kanoogi.mjs, with its dependencies inside: what npm ships and what KanMan bundles.
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

await build({
	entryPoints: ['src/bin.ts'],
	outfile: 'dist/kanoogi.mjs',
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node20',
	legalComments: 'linked',
	banner: { js: "#!/usr/bin/env node\nimport { createRequire as __kanoogiRequire } from 'node:module';\nconst require = __kanoogiRequire(import.meta.url);" },
	logLevel: 'warning'
});
chmodSync('dist/kanoogi.mjs', 0o755);
