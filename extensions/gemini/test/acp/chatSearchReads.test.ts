/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatSearch, matchMessages, messagesOf } from '../../src/acp/chatSearch';
import type { TranscriptItem } from '../../src/acp/chatTranscript';

/** The chat files being read, the most at once, and how many were read in all. */
const reads = vi.hoisted(() => ({ now: 0, most: 0, all: 0 }));

vi.mock('node:fs/promises', async original => {
	const actual = await original<typeof import('node:fs/promises')>();
	return {
		...actual,
		readFile: async (...args: Parameters<typeof actual.readFile>) => {
			reads.all++;
			reads.most = Math.max(reads.most, ++reads.now);
			try {
				// Long enough for the searches that follow to find the read under way.
				await new Promise(resolve => setTimeout(resolve, 2));
				return await actual.readFile(...args);
			} finally {
				reads.now--;
			}
		},
	};
});

describe('chatSearch, reading the saved chats', () => {
	let dir: string;
	const agents = Array.from({ length: 20 }, (_, i) => `agent${i}`);

	beforeEach(async () => {
		Object.assign(reads, { now: 0, most: 0, all: 0 });
		dir = await mkdtemp(path.join(tmpdir(), 'chat-search-reads-'));
		await Promise.all(agents.map((agent, i) => writeFile(path.join(dir, `${agent}.json`), JSON.stringify({ items: [{ id: 'u0', kind: 'user', text: `round ${i} of the totals`, at: i }] }))));
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it('reads a chat once for searches that overlap, a few files at a time', async () => {
		const search = new ChatSearch(dir, () => () => undefined);
		const found = await Promise.all(['r', 'ro', 'round'].map(query => search.search(agents, query)));
		expect({ chats: found.map(result => result.chats.length), read: reads.all, most: reads.most }).toEqual({ chats: [20, 20, 20], read: 20, most: 8 });
	});

	it('reads no more for a search a later one has overtaken', async () => {
		const search = new ChatSearch(dir, () => () => undefined);
		let current = true;
		const overtaken = search.search(agents, 'round', undefined, () => current);
		current = false;
		const found = await overtaken;
		expect({ read: reads.all, chats: found.chats.length, after: (await search.search(agents, 'round')).chats.length }).toEqual({ read: 8, chats: 8, after: 20 });
	});

	it('lets the chats go a minute after the last search, and not while one follows another', async () => {
		const timers: { run: () => void; ms: number; stopped: boolean }[] = [];
		const search = new ChatSearch(dir, (run, ms) => {
			const timer = { run, ms, stopped: false };
			timers.push(timer);
			return () => { timer.stopped = true; };
		});
		const open: TranscriptItem[] = [{ id: 'o0', kind: 'user', text: 'round, live', at: 1 }];
		await search.search(['agent0', 'open'], 'round', agent => agent === 'open' ? open : undefined);
		const first = search.kept;
		await search.search(['agent0', 'agent1'], 'round');
		const second = search.kept;
		timers[1].run();
		expect({ first, second, idle: search.kept, timers: timers.map(timer => [timer.ms, timer.stopped]), again: (await search.search(['agent0'], 'round')).chats.length }).toEqual({
			first: 2, second: 3, idle: 0, timers: [[60_000, true], [60_000, false]], again: 1,
		});
	});

	it('flattens an open chat again only when it has changed', async () => {
		let flattened = 0;
		const item = (id: string, text: string): TranscriptItem => ({ id, kind: 'agent', get text() { flattened++; return text; } });
		const open = [item('a0', 'the rounding is half up')];
		const search = new ChatSearch(dir, () => () => undefined);
		const count = async () => {
			flattened = 0;
			const found = await search.search(['open'], 'round', () => open);
			return [found.chats[0].matches.length, flattened > 1];
		};
		const first = await count();
		const same = await count();
		open.push(item('a1', 'and the cart rounds to even'));
		expect([first, same, await count()]).toEqual([[1, true], [1, false], [2, true]]);
	});

	it('cuts a snippet only when it is asked for', () => {
		const [match] = matchMessages(messagesOf([{ id: 'u0', kind: 'user', text: `${'alpha '.repeat(40)}needle`, at: 1 }]), 'needle');
		expect([typeof Object.getOwnPropertyDescriptor(match, 'snippet')?.get, match.snippet.endsWith('alpha needle'), match.snippet.length < 120]).toEqual(['function', true, true]);
	});
});
