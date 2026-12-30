/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatSearch, matchMessages, messagesOf, searchTerms, snippetOf } from '../../src/acp/chatSearch';
import type { TranscriptItem } from '../../src/acp/chatTranscript';

const invoice: TranscriptItem[] = [
	{ id: 'i0', kind: 'user', text: 'Use rounding  half up for the VAT line,\nnot banker\'s', at: 1000 },
	{ id: 'i1', kind: 'thought', text: 'rounding half up, they said' },
	{ id: 'i2', kind: 'toolCall', title: 'Edit totals.ts rounding half up', toolKind: 'edit', status: 'completed', locations: [], details: [] },
	{ id: 'i3', kind: 'agent', text: 'I switched to Rounding Half Up in `totals.ts` and updated two tests.' },
	{ id: 'i4', kind: 'turnEnd', durationMs: 5, at: 1100 },
	{ id: 'i5', kind: 'user', text: 'Does half of the suite still round up?', at: 2000 },
	{ id: 'i6', kind: 'agent', text: '   ' },
];

describe('chatSearch', () => {
	const dirs: string[] = [];

	afterEach(async () => {
		await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true })));
	});

	it('splits a query into its phrase and words', () => {
		expect([searchTerms('  Rounding   half-up '), searchTerms('up up'), searchTerms(' ')]).toEqual([
			{ phrase: 'rounding half-up', words: ['rounding', 'half', 'up'] },
			{ phrase: 'up up', words: ['up'] },
			{ phrase: '', words: [] },
		]);
	});

	it('finds the phrase in prompts and answers, then messages with every word, the newest first', () => {
		expect(matchMessages(messagesOf(invoice), 'rounding half up')).toEqual([
			{ itemId: 'i3', who: 'agent', snippet: 'I switched to Rounding Half Up in `totals.ts` and updated two tests.', fingerprint: 'I switched to Rounding Half Up in `totals.ts` and updated two tests.', at: 1000, phrase: true },
			{ itemId: 'i0', who: 'user', snippet: 'Use rounding half up for the VAT line, not banker\'s', fingerprint: 'Use rounding half up for the VAT line, not banker\'s', at: 1000, phrase: true },
		]);
		expect(matchMessages(messagesOf(invoice), 'up half').map(match => [match.itemId, match.phrase])).toEqual([['i5', false], ['i3', false], ['i0', false]]);
		expect([matchMessages(messagesOf(invoice), 'banker half down'), matchMessages(messagesOf(invoice), '  ')]).toEqual([[], []]);
	});

	it('cuts a long message around the match', () => {
		const text = `${'alpha '.repeat(30)}the needle is here ${'omega '.repeat(30)}`.trim();
		const start = text.indexOf('needle');
		expect([snippetOf(text, start, 6), snippetOf('short needle', 6, 6), snippetOf(text, 0, 5)]).toEqual([
			'\u2026alpha alpha alpha alpha alpha the needle is here omega omega omega omega omega omega omega omega omega omega\u2026',
			'short needle',
			`${'alpha '.repeat(18).trim()}\u2026`,
		]);
	});

	it('searches every saved chat, lists the phrase\'s chats first, and reads a changed file again', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'chat-search-'));
		dirs.push(dir);
		const save = (agent: string, items: readonly TranscriptItem[]) => writeFile(path.join(dir, `${agent}.json`), JSON.stringify({ version: 2, items, changes: [] }));
		await save('invoice', invoice);
		await save('cart', [{ id: 'c0', kind: 'user', text: 'cart totals', at: 5000 }, { id: 'c1', kind: 'agent', text: 'Up to half of the rounding is done.' }]);
		await writeFile(path.join(dir, 'broken.json'), '{"items": [');
		await writeFile(path.join(dir, 'cart.changes.json'), '{"version":2,"files":[]}');
		const search = new ChatSearch(dir);
		const agents = ['cart', 'invoice', 'broken', 'missing', 'open'];
		const found = await search.search(agents, 'rounding half up', agent => agent === 'open' ? [{ id: 'o0', kind: 'user', text: 'rounding half up, live', at: 9000 }] : agent === 'invoice' ? [] : undefined);
		// The same second on some file systems: the size differs, so the file is read again.
		await save('cart', [{ id: 'c0', kind: 'user', text: 'now rounding half up here', at: 5000 }]);
		await utimes(path.join(dir, 'cart.json'), new Date(), new Date());
		const again = await search.search(agents, 'rounding half up');
		expect({
			found: { ...found, chats: found.chats.map(chat => [chat.agent, chat.matches.map(match => `${match.itemId}${match.phrase ? '' : '?'}`)]) },
			again: again.chats.map(chat => [chat.agent, chat.matches.map(match => match.itemId)]),
		}).toEqual({
			found: { chats: [['open', ['o0']], ['invoice', ['i3', 'i0']], ['cart', ['c1?']]], searched: 5, terms: ['rounding half up', 'rounding', 'half', 'up'] },
			again: [['cart', ['c0']], ['invoice', ['i3', 'i0']]],
		});
	});
});
