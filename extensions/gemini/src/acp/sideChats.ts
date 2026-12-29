/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// An agent's side chats, as its Side Chat page keeps them: threads of side
// questions and their answers, one of them the current one. Kept with the
// agent and forgotten with it. Pure: the page's host (sideChatPage.ts) reads
// and writes them, and every change returns a new value.

import type { SideExchange } from './sideChat';

export interface SideThread {
	readonly id: number;
	/** When its latest question was answered, or when it was started. */
	readonly at: number;
	readonly exchanges: readonly SideExchange[];
}

export interface SideChats {
	/** The thread the page shows and adds to. */
	readonly current: number;
	readonly threads: readonly SideThread[];
}

/** A thread in the Earlier list. */
export interface SideThreadRow {
	readonly id: number;
	readonly title: string;
	readonly at: number;
	readonly questions: number;
}

/** How many threads an agent keeps: the oldest go first. */
export const maxThreads = 20;
/** How many exchanges a thread keeps: the oldest go first. */
export const maxExchanges = 50;
const titleLength = 80;

/** Where agent `agentId`'s side chats are kept in the workspace's state; removed with the agent. */
export function sideChatsKey(agentId: string): string {
	return `gemini.sideChats.${agentId}`;
}

function isExchange(value: unknown): value is SideExchange {
	const exchange = value as SideExchange | undefined;
	return typeof exchange?.question === 'string' && typeof exchange.answer === 'string';
}

function isThread(value: unknown): value is SideThread {
	const thread = value as SideThread | undefined;
	return typeof thread?.id === 'number' && typeof thread.at === 'number' && Array.isArray(thread.exchanges) && thread.exchanges.every(isExchange);
}

/** The side chats in `stored`, as last saved; one empty thread when nothing usable is there. */
export function readSideChats(stored: unknown, now: number): SideChats {
	const chats = stored as SideChats | undefined;
	const threads = Array.isArray(chats?.threads) ? chats.threads.filter(isThread) : [];
	if (!threads.length) {
		return { current: 1, threads: [{ id: 1, at: now, exchanges: [] }] };
	}
	return { current: threads.some(thread => thread.id === chats?.current) ? chats!.current : threads[threads.length - 1].id, threads };
}

export function currentThread(chats: SideChats): SideThread {
	return chats.threads.find(thread => thread.id === chats.current) ?? chats.threads[chats.threads.length - 1];
}

/** With `exchange` at the end of the current thread. */
export function withExchange(chats: SideChats, exchange: SideExchange, now: number): SideChats {
	const current = currentThread(chats);
	const exchanges = [...current.exchanges, exchange].slice(-maxExchanges);
	return { current: current.id, threads: chats.threads.map(thread => thread === current ? { id: thread.id, at: now, exchanges } : thread) };
}

/** With a new, empty current thread; unchanged when the current one is empty already. Past `maxThreads`, the oldest go. */
export function withNewThread(chats: SideChats, now: number): SideChats {
	if (!currentThread(chats).exchanges.length) {
		return chats;
	}
	const id = Math.max(...chats.threads.map(thread => thread.id)) + 1;
	// An empty thread is never kept: only the current one can be empty.
	return { current: id, threads: [...chats.threads, { id, at: now, exchanges: [] }].slice(-maxThreads) };
}

/** With thread `id` the current one; an empty thread left behind is dropped. */
export function withCurrent(chats: SideChats, id: number): SideChats {
	if (!chats.threads.some(thread => thread.id === id)) {
		return chats;
	}
	return { current: id, threads: chats.threads.filter(thread => thread.id === id || thread.exchanges.length) };
}

/** Without thread `id`; removing the current one starts a new one. */
export function withoutThread(chats: SideChats, id: number, now: number): SideChats {
	const threads = chats.threads.filter(thread => thread.id !== id);
	if (threads.length === chats.threads.length) {
		return chats;
	}
	if (id !== chats.current) {
		return { current: chats.current, threads };
	}
	const next = Math.max(...chats.threads.map(thread => thread.id)) + 1;
	return { current: next, threads: [...threads, { id: next, at: now, exchanges: [] }] };
}

/** A thread's name in the Earlier list: its first question, on one line. */
export function threadTitle(thread: SideThread): string {
	const first = (thread.exchanges[0]?.question ?? '').replace(/\s+/g, ' ').trim();
	return first.length > titleLength ? `${first.slice(0, titleLength - 1)}\u2026` : first;
}

/** The threads with a question in them, newest first. */
export function threadRows(chats: SideChats): SideThreadRow[] {
	return chats.threads
		.filter(thread => thread.exchanges.length)
		.map(thread => ({ id: thread.id, title: threadTitle(thread), at: thread.at, questions: thread.exchanges.length }))
		.sort((a, b) => b.at - a.at || b.id - a.id);
}
