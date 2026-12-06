/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Startup's order. An await in activate() hands the starting extension host to
// every other extension, which measured up to a second each time on real
// machines (FINDINGS.md, startup marks), so Home's page is opened before the
// first one. No unit test can run activate(), which needs the editor; this
// reads its source instead, and fails when a statement that awaits moves above
// the call that opens Home, or when that call starts to wait itself.

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..', '..');

/** The body of the top-level function `name`, from its declaration to the brace that closes it at the margin. */
export function functionBody(source: string, name: string): string {
	const start = source.search(new RegExp(`^export (?:async )?function ${name}\\(`, 'm'));
	if (start < 0) {
		throw new Error(`No top-level function ${name}`);
	}
	const end = source.indexOf('\n}', start);
	return source.slice(start, end);
}

/**
 * The function's own statements that await before the first call of `call`: lines at its body's indent, so an
 * await inside a callback declared there, which runs later, is not one. Throws when `call` is not in the body.
 */
export function awaitsBefore(body: string, call: string): string[] {
	const at = body.indexOf(`${call}(`);
	if (at < 0) {
		throw new Error(`${call}() is not called`);
	}
	return body.slice(0, at).split('\n').slice(1).filter(line => /^\t(?!\t)/.test(line) && /\bawait\b/.test(line.replace(/\/\/.*$/, ''))).map(line => line.trim());
}

describe('activation', () => {
	it('opens Home before its first await', () => {
		const activate = functionBody(readFileSync(path.join(root, 'src', 'extension.ts'), 'utf8'), 'activate');
		expect(awaitsBefore(activate, 'openHomeEarly')).toEqual([]);
	});

	it('opens Home without waiting on anything read from disk', () => {
		const open = functionBody(readFileSync(path.join(root, 'src', 'host', 'agentHome.ts'), 'utf8'), 'openHomeEarly');
		expect(open.startsWith('export function ')).toBe(true);
		expect(open).not.toMatch(/\bawait\b|\bfs\b|readFile/);
	});

	it('reads an await above the call, and not one in a callback or a comment', () => {
		const body = [
			'export async function activate(): Promise<void> {',
			'\t// Nothing is awaited from here; an await costs a second.',
			'\tconst later = async () => {',
			'\t\tawait something();',
			'\t};',
			'\tconst product = await readProduct();',
			'\tconst home = openHomeEarly(uri);',
			'\tawait records;',
		].join('\n');
		expect(awaitsBefore(body, 'openHomeEarly')).toEqual(['const product = await readProduct();']);
		expect(() => awaitsBefore(body, 'openSomethingElse')).toThrow();
	});
});
