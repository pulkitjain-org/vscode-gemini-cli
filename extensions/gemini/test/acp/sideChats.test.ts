/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// An agent's side chats as its Side Chat page keeps them: one current thread,
// a new one only once the current has a question, the oldest dropped past
// the limits, and whatever was stored read back safely.

import { describe, expect, it } from 'vitest';
import { currentThread, maxExchanges, maxThreads, readSideChats, type SideChats, sideChatsKey, threadRows, threadTitle, withCurrent, withExchange, withNewThread, withoutThread } from '../../src/acp/sideChats';

const exchange = (n: number) => ({ question: `question ${n}`, answer: `answer ${n}` });
const empty = () => readSideChats(undefined, 100);

/** `threads` threads of one question each, the last one current. */
function chatsOf(threads: number): SideChats {
	let chats = empty();
	for (let i = 1; i <= threads; i++) {
		chats = withExchange(withNewThread(chats, i), exchange(i), i);
	}
	return chats;
}

describe('an agent\'s side chats', () => {
	it('start as one empty thread, whatever was stored', () => {
		expect([undefined, 'text', { threads: [] }, { current: 1, threads: [{ id: 'a' }] }].map(stored => readSideChats(stored, 100))).toEqual(
			Array.from({ length: 4 }, () => ({ current: 1, threads: [{ id: 1, at: 100, exchanges: [] }] })));
	});

	it('read back what was saved, with the newest thread current when the saved one is gone', () => {
		const saved = chatsOf(2);
		expect({
			same: readSideChats(JSON.parse(JSON.stringify(saved)), 100),
			lost: readSideChats({ current: 99, threads: saved.threads }, 100).current,
			key: sideChatsKey('agent-1'),
		}).toEqual({ same: saved, lost: 2, key: 'gemini.sideChats.agent-1' });
	});

	it('add to the current thread and keep its newest exchanges', () => {
		let chats = empty();
		for (let i = 1; i <= maxExchanges + 2; i++) {
			chats = withExchange(chats, exchange(i), i);
		}
		const thread = currentThread(chats);
		expect({ at: thread.at, kept: thread.exchanges.length, first: thread.exchanges[0].question, last: thread.exchanges.at(-1)?.question }).toEqual(
			{ at: maxExchanges + 2, kept: maxExchanges, first: 'question 3', last: `question ${maxExchanges + 2}` });
	});

	it('start a new thread only once the current one has a question, and drop the oldest past the limit', () => {
		const once = empty();
		const many = withNewThread(chatsOf(maxThreads), 500);
		expect({
			unchanged: withNewThread(once, 200) === once,
			threads: many.threads.length,
			oldest: many.threads[0].exchanges[0].question,
			current: currentThread(many),
		}).toEqual({ unchanged: true, threads: maxThreads, oldest: 'question 2', current: { id: maxThreads + 1, at: 500, exchanges: [] } });
	});

	it('open an earlier thread, dropping the empty one left behind', () => {
		const chats = withNewThread(chatsOf(2), 300);
		const opened = withCurrent(chats, 1);
		expect({ before: chats.threads.map(thread => thread.id), current: opened.current, after: opened.threads.map(thread => thread.id), unknown: withCurrent(chats, 99) === chats }).toEqual(
			{ before: [1, 2, 3], current: 1, after: [1, 2], unknown: true });
	});

	it('remove a thread, starting a new one when it was the current', () => {
		const chats = chatsOf(2);
		const other = withoutThread(chats, 1, 300);
		const current = withoutThread(chats, 2, 300);
		expect({
			other: { current: other.current, ids: other.threads.map(thread => thread.id) },
			current: { current: current.current, threads: current.threads.map(thread => [thread.id, thread.exchanges.length]) },
			unknown: withoutThread(chats, 99, 300) === chats,
		}).toEqual({ other: { current: 2, ids: [2] }, current: { current: 3, threads: [[1, 1], [3, 0]] }, unknown: true });
	});

	it('list the threads with a question, newest first, named by their first question on one line', () => {
		const long = withExchange(empty(), { question: `why\n  ${'x'.repeat(100)}`, answer: 'a' }, 1);
		const title = threadTitle(currentThread(long));
		expect({
			rows: threadRows(withNewThread(withExchange(chatsOf(2), exchange(3), 9), 10)),
			title: [title.length, title.startsWith('why x'), title.endsWith('\u2026')],
		}).toEqual({
			rows: [{ id: 2, title: 'question 2', at: 9, questions: 2 }, { id: 1, title: 'question 1', at: 1, questions: 1 }],
			title: [80, true, true],
		});
	});
});
