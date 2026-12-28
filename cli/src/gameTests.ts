import { z } from 'zod';

const text = z.string().min(1).max(200).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).refine(s => s.trim().length > 0);
const seconds = z.number().int().nonnegative();
// Display only. Allow simple, public-safe launch paths without credentials, query or fragment.
const launchUrl = z.string().max(500).regex(/^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._~/-]*)?$/)
	.refine(s => URL.canParse(s) && new URL(s).port !== '0');
const test = z.strictObject({
	id: z.string().regex(/^[a-f0-9]{32}$/),
	game: z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	repo: z.string().max(180).regex(/^[\w.-]+\/[\w.-]+$/),
	branch: z.string().max(160).regex(/^[\w./-]+$/),
	title: text, owner: text, machine: text,
	session: z.string().regex(/^codex:\/\/threads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
	location: z.enum(['window','device']), display: text,
	state: z.enum(['starting','running','retained','finished','failed','cancelled','stale']),
	mode: z.enum(['silent','interactive','audio-test']),
	startedAt: seconds, updatedAt: seconds,
	clients: z.array(z.strictObject({ pid: z.number().int().positive(), app: text,
		url: launchUrl.optional(), exitCode: z.number().int().optional() })).max(4)
});
const report = z.strictObject({ schema:z.literal('kanman.game-tests/1'), tests:z.array(test).max(32) });

export function gameTests(data: unknown, now: number) {
	const { tests } = report.parse(data);
	if (new Set(tests.map(t => t.id)).size !== tests.length) throw Error();
	return tests.map(t => {
		if (t.clients.some(c => c.url && t.location !== 'window') ||
			t.startedAt > t.updatedAt || t.updatedAt > now + 60 ||
			(['running','retained'].includes(t.state) && !t.clients.length) ||
			new Set(t.clients.map(c => c.pid)).size !== t.clients.length) throw Error();
		if (['starting','running','retained'].includes(t.state) && now - t.updatedAt > 30) t.state = 'stale';
		return t;
	});
}
