/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { diagnosticFiles, errorsNotice, filesUnder, formatCalls, formatDiagnostics, formatExactReferences, formatHover, resolveTarget } from '../../src/acp/editorTools';
import { changedSince, gitHead } from '../../src/acp/index/gitChanges';

describe('editor tools', () => {
	it('lists a few errors after a turn, never warnings, and nothing without errors', () => {
		const errors = Array.from({ length: 7 }, (_, i) => ({ file: `/repo/src/f${i}.ts`, line: i + 1, severity: 'error' as const, message: `Bad   thing ${i}.` }));
		expect({
			one: errorsNotice('/repo', [errors[0], { file: '/repo/src/w.ts', line: 3, severity: 'warning', message: 'Unused.' }]),
			many: errorsNotice('/repo', errors)?.split('\n').slice(0, 2),
			none: errorsNotice('/repo', [{ file: '/repo/src/w.ts', line: 3, severity: 'warning', message: 'Unused.' }]),
		}).toEqual({
			one: 'The language server reports 1 error in the changed files:\n- src/f0.ts:1  Bad thing 0.',
			many: ['The language servers report 7 errors in the changed files, the first 5 here:', '- src/f0.ts:1  Bad thing 0.'],
			none: undefined,
		});
	});

	it('finds the changed files of a folder opened through a link', async () => {
		const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'editor-tools-')));
		try {
			const repo = path.join(root, 'real');
			const link = path.join(root, 'link');
			await fs.mkdir(path.join(repo, 'src'), { recursive: true });
			execFileSync('git', ['init', '--quiet'], { cwd: repo });
			await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 1;\n');
			await fs.symlink(repo, link);
			const changed = (await changedSince(link, await gitHead(link)))?.paths ?? [];
			expect(filesUnder(link, [...changed, path.join(root, 'elsewhere.ts'), link])).toEqual([path.join(link, 'src', 'cart.ts')]);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it('cuts long lines and keeps every result within its size', () => {
		const long = 'x'.repeat(100_000);
		const target = { folder: '/repo', file: '/repo/src/a.ts', line: 1, name: 'a' };
		const references = formatExactReferences('/repo', Array.from({ length: 50 }, (_, i) => ({ file: '/repo/dist/app.min.js', line: i + 1, text: long })));
		const results = [
			references,
			formatHover(target, '/repo', long),
			formatDiagnostics('/repo', 1, Array.from({ length: 50 }, () => ({ file: '/repo/src/a.ts', line: 1, severity: 'error' as const, message: long }))),
			formatCalls(target, '/repo', 'incoming', Array.from({ length: 50 }, () => ({ name: long, file: '/repo/src/a.ts', line: 1 }))),
		];
		expect({ line: references.split('\n')[1], within: results.map(result => result.length <= 8_002) }).toEqual({
			line: `  dist/app.min.js:1  ${'x'.repeat(200)}\u2026`,
			within: [true, true, true, true],
		});
	});

	it('picks a symbol\'s place from one definition, lists several, and keeps paths inside the folder', () => {
		const def = (container: string) => ({ name: 'checkout', kind: 'method', container, path: `src/${container}.ts`, line: 4, endLine: 9, exported: true, signature: '' });
		expect({
			one: resolveTarget('/repo', 'Cart.checkout', [def('Cart'), def('Order')]),
			several: resolveTarget('/repo', 'checkout', [def('Cart'), def('Order')]),
			files: diagnosticFiles('/repo', ['src/a.ts', '../b.ts', 7, '']),
		}).toEqual({
			one: { folder: '/repo', file: '/repo/src/Cart.ts', line: 4, name: 'checkout' },
			several: 'checkout has 2 definitions; call again with path and line:\n  method Cart.checkout · src/Cart.ts:4\n  method Order.checkout · src/Order.ts:4',
			files: ['/repo/src/a.ts'],
		});
	});
});
