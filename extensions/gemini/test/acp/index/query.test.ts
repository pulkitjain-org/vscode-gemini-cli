/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cappedNote, formatSearch, formatSymbol, searchFooter } from '../../../src/acp/index/format';
import { IndexStore } from '../../../src/acp/index/indexStore';
import { findSymbol, maxScanned, search } from '../../../src/acp/index/query';

/**
 * A store where a common word is everywhere outside one folder, and the
 * folder's own mentions rank last: `outside` chunks of the word repeated, then
 * three long chunks under src/cart that say it once.
 */
async function storeWith(dir: string, name: string, outside: number): Promise<IndexStore> {
	const store = await IndexStore.open(path.join(dir, name));
	const file = (relative: string, text: string) => store.writeFile(
		{ path: relative, lang: 'typescript', size: text.length, mtime: 1, hash: relative },
		{ lang: 'typescript', symbols: [], imports: [], chunks: [{ startLine: 1, endLine: 2, text }] },
	);
	store.transaction(() => {
		for (let i = 0; i < outside; i++) {
			file(`lib/f${i}.ts`, '// widget widget widget widget\nexport const a = 1;');
		}
		for (let i = 0; i < 3; i++) {
			file(`src/cart/c${i}.ts`, `// the cart keeps one widget for each line of the order, ${'and this comment goes on at length '.repeat(6)}\nexport const b = 1;`);
		}
	});
	return store;
}

describe('search with a path filter', () => {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'query-')));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('finds a folder\'s matches when a common word outranks them elsewhere, as a folder and as a glob', async () => {
		const store = await storeWith(dir, 'wide.db', 600);
		try {
			const folder = search(store, { query: 'widget', path: 'src/cart' });
			expect(folder.hits.map(h => h.path).sort()).toEqual(['src/cart/c0.ts', 'src/cart/c1.ts', 'src/cart/c2.ts']);
			expect([folder.total, folder.capped]).toEqual([3, undefined]);
			const glob = search(store, { query: 'widget', path: 'src/cart/*.ts' });
			expect(glob.hits.map(h => h.path).sort()).toEqual(['src/cart/c0.ts', 'src/cart/c1.ts', 'src/cart/c2.ts']);
			expect(glob.capped).toBeUndefined();
			// A folder narrows the ranking itself, so the file it names and nothing beside it.
			expect(search(store, { query: 'widget', path: '/src/cart/c1.ts' }).hits.map(h => h.path)).toEqual(['src/cart/c1.ts']);
			expect(search(store, { query: 'widget', path: 'src/car' }).hits).toEqual([]);
		} finally {
			store.close();
		}
	});

	it('says when a glob was checked against only the best-ranked matches', async () => {
		const store = await storeWith(dir, 'huge.db', maxScanned + 100);
		try {
			const folder = search(store, { query: 'widget', path: 'src/cart' });
			expect([folder.hits.length, folder.capped]).toEqual([3, undefined]);
			const glob = search(store, { query: 'widget', path: 'src/cart/*.ts' });
			expect([glob.hits, glob.capped]).toEqual([[], true]);
			expect(formatSearch('widget', glob)).toContain(cappedNote);
			const shown = formatSearch('widget', { hits: glob.hits.length ? glob.hits : [{ path: 'lib/f0.ts', startLine: 1, endLine: 2, text: 'widget' }], total: 400, terms: ['widget'], capped: true });
			expect(shown).toContain('showing 1 of at least 400');
			expect(shown).toContain(cappedNote);
			expect(shown).not.toContain(searchFooter);
		} finally {
			store.close();
		}
	});
});

describe('results that hit a limit', () => {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'limits-')));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	/** `files` files that each define `render` and call it once. */
	async function storeOf(name: string, files: number): Promise<IndexStore> {
		const store = await IndexStore.open(path.join(dir, name));
		store.transaction(() => {
			for (let i = 0; i < files; i++) {
				const relative = `src/view${String(i).padStart(4, '0')}.ts`;
				const text = 'export function render() {\n\treturn widget;\n}\nrender();';
				store.writeFile(
					{ path: relative, lang: 'typescript', size: text.length, mtime: 1, hash: relative },
					{ lang: 'typescript', symbols: [{ name: 'render', kind: 'function', line: 1, endLine: 3, exported: true }], imports: [], chunks: [{ startLine: 1, endLine: 4, symbol: 'render', text }] },
				);
			}
		});
		return store;
	}

	it('says that a count of matches is the least there are once the ranking read its fill', async () => {
		const store = await storeOf('many.db', 600);
		const few = await storeOf('few.db', 12);
		try {
			const result = search(store, { query: 'widget' });
			expect([result.hits.length, result.total, result.atLeast]).toEqual([8, 150, true]);
			expect(formatSearch('widget', result)).toContain('showing 8 of at least 150');
			const small = search(few, { query: 'widget' });
			expect([small.total, small.atLeast]).toEqual([12, undefined]);
			expect(formatSearch('widget', small)).toContain('showing 8 of 12;');
		} finally {
			store.close();
			few.close();
		}
	});

	it('claims every definition and use of a name only when none was left out', async () => {
		const store = await storeOf('names.db', 600);
		const few = await storeOf('fewNames.db', 3);
		try {
			const all = findSymbol(few, 'render', { references: true });
			const cut = findSymbol(store, 'render', { references: true });
			const definitionsOnly = findSymbol(few, 'render');
			expect([
				[all.definitions.length, all.referenceTotal, all.moreDefinitions, all.moreReferences],
				[cut.definitions.length, cut.references.length, cut.referenceTotal, cut.moreDefinitions, cut.moreReferences],
			]).toEqual([
				[3, 3, undefined, undefined],
				// 20 of 600 definitions, and the lines with the name in the first 500 chunks of 600, less the 20 listed definitions.
				[20, 60, 980, true, true],
			]);
			const text = formatSymbol('render', cut);
			expect([
				formatSymbol('render', all).includes('These are every definition the index has, and every line that uses the name; no need to grep for them.'),
				formatSymbol('render', definitionsOnly).includes('These are every definition the index has; no need to grep for them.'),
				text.includes('every definition'),
				text.includes('This result is not complete: more than 20 definitions have this name'),
				text.includes('the name is used in more places than were read'),
				// Sixty of sixty-one uses listed: the count is right, the list is short.
				formatSymbol('render', { ...all, referenceTotal: 61, references: Array.from({ length: 60 }, (_, i) => ({ path: 'a.ts', line: i + 1, text: 'render();' })) }).includes('This result is not complete: only 60 of the 61 lines that use the name are listed.'),
			]).toEqual([true, true, false, true, true, true]);
		} finally {
			store.close();
			few.close();
		}
	});

	it('keeps the closing note when a long list of uses is cut', () => {
		const references = Array.from({ length: 60 }, (_, i) => ({ path: `src/some/long/folder/name/file${i}.ts`, line: i + 1, text: `render(${'argument, '.repeat(18)});` }));
		const text = formatSymbol('render', { definitions: [{ name: 'render', kind: 'function', path: 'a.ts', line: 1, endLine: 1, exported: true, signature: 'export function render() {}' }], similar: [], references, referenceTotal: 60 });
		expect([text.length > 8_000, text.length < 8_200, text.endsWith('This result is not complete: the list above was cut for length.')]).toEqual([true, true, true]);
	});
});
