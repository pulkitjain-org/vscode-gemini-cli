/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: tests for common/geminiSearchModel.ts.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { geminiSearchLabelParts, geminiSearchMove, geminiSearchNextScope, geminiSearchRows, GeminiSearchHit, GeminiSearchResults, GeminiSearchRow } from '../../common/geminiSearchModel.js';

suite('GeminiSearchModel', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const hits = (prefix: string, count: number): GeminiSearchHit[] => Array.from({ length: count }, (_, i) => ({ label: `${prefix}${i}`, detail: '', open: i }));
	const results: GeminiSearchResults = { terms: ['sow'], agents: hits('a', 1), chats: hits('c', 7), files: [], totals: { agents: 1, chats: 12, files: 0 } };
	const told = (rows: readonly GeminiSearchRow[]) => rows.map(row => row.type === 'heading' ? `# ${row.kind}` : row.type === 'more' ? `+${row.count} ${row.kind}` : row.hit.label);

	test('All lists a few of each kind under its heading with a row for the rest; one kind lists all it was sent', () => {
		assert.deepStrictEqual({
			all: told(geminiSearchRows(results, 'all')),
			chats: told(geminiSearchRows(results, 'chats')),
			files: told(geminiSearchRows(results, 'files')),
		}, {
			all: ['# agents', 'a0', '# chats', 'c0', 'c1', 'c2', 'c3', 'c4', '+7 chats'],
			chats: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
			files: [],
		});
	});

	test('the arrow keys skip the headings and go around the ends', () => {
		const rows = geminiSearchRows(results, 'all');
		assert.deepStrictEqual({
			first: geminiSearchMove(rows, -1, 1),
			pastHeading: geminiSearchMove(rows, 1, 1),
			aroundTheEnd: geminiSearchMove(rows, 8, 1),
			upFromFirst: geminiSearchMove(rows, 1, -1),
			nothingToChoose: geminiSearchMove([{ type: 'heading', kind: 'chats' }], -1, 1),
			noRows: geminiSearchMove([], -1, 1),
		}, { first: 1, pastHeading: 3, aroundTheEnd: 1, upFromFirst: 8, nothingToChoose: -1, noRows: -1 });
	});

	test('the chips go around, past the kinds with nothing found', () => {
		assert.deepStrictEqual({
			fromAll: geminiSearchNextScope(results, 'all', 1),
			fromAgents: geminiSearchNextScope(results, 'agents', 1),
			fromChats: geminiSearchNextScope(results, 'chats', 1),
			back: geminiSearchNextScope(results, 'all', -1),
			nothingYet: geminiSearchNextScope(undefined, 'all', 1),
		}, { fromAll: 'agents', fromAgents: 'chats', fromChats: 'all', back: 'chats', nothingYet: 'all' });
	});

	test('a row marks the whole phrase where it has it, else each word', () => {
		const terms = ['rounding half up', 'rounding', 'half', 'up'];
		assert.deepStrictEqual({
			phrase: geminiSearchLabelParts('Use Rounding  half up here', terms),
			words: geminiSearchLabelParts('half of it rounds up', terms),
			none: geminiSearchLabelParts('cart.ts', terms),
			special: geminiSearchLabelParts('a.b and axb', ['a.b']),
			noTerms: geminiSearchLabelParts('cart.ts', []),
			empty: geminiSearchLabelParts('', terms),
		}, {
			phrase: [{ text: 'Use ', match: false }, { text: 'Rounding  half up', match: true }, { text: ' here', match: false }],
			words: [{ text: 'half', match: true }, { text: ' of it rounds ', match: false }, { text: 'up', match: true }],
			none: [{ text: 'cart.ts', match: false }],
			special: [{ text: 'a.b', match: true }, { text: ' and axb', match: false }],
			noTerms: [{ text: 'cart.ts', match: false }],
			empty: [],
		});
	});
});
