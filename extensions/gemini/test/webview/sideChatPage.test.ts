/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// An agent's Side Chat page with its host (sideChatPage.ts) and a stand-in
// for the agent's chat: an empty page with no suggested questions, a thread
// that grows and is kept with the agent, a question that fails and is tried
// again, one that is stopped, New and Earlier, Send to Agent and Fork, and a
// question handed over from /btw's panel.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLButtonElement, HTMLElement, HTMLTextAreaElement } from 'happy-dom';
import type { SideExchange } from '../../src/acp/sideChat';
import type { SideAnswer } from '../../src/host/chat/sideAnswer';
import { fakePanels, type FakePanel, hostExport, page, posted, sendToPage, showSideChatPage, startScript } from './pages';

const { document } = page;

interface Pages {
	open(agentId: string, exchange?: SideExchange): Promise<void>;
	isOpen(agentId: string): boolean;
}

interface Asked {
	readonly question: string;
	readonly earlier: readonly SideExchange[];
	readonly readCode: boolean;
	readonly signal: AbortSignal;
	onText(text: string): void;
	answer(result: SideAnswer): void;
}

const stored: Record<string, unknown> = {};
const asked: Asked[] = [];
const drafts: string[] = [];
const forks: string[] = [];
const shown: string[] = [];
const changed: string[] = [];
let chatOpen = true;
let pages: Pages;
let panel: FakePanel;
let fromPage = 0;
let fromHost = 0;

const all = (selector: string) => [...document.querySelectorAll(selector)] as unknown as HTMLElement[];
const texts = (selector: string) => all(selector).map(node => node.textContent);
const button = (label: string) => all('button').find(node => node.textContent === label || node.getAttribute('aria-label') === label) as unknown as HTMLButtonElement;
const input = () => document.querySelector('.sc-input') as unknown as HTMLTextAreaElement;

/** Carries the page's messages to its host and the host's to the page, until neither has more. */
async function settle(): Promise<void> {
	for (let round = 0; round < 10; round++) {
		await new Promise(resolve => setTimeout(resolve));
		if (fromPage === posted.length && fromHost === panel.posted.length) {
			return;
		}
		for (; fromPage < posted.length; fromPage++) {
			panel.receive?.(posted[fromPage]);
		}
		for (; fromHost < panel.posted.length; fromHost++) {
			sendToPage(panel.posted[fromHost]);
		}
	}
}

async function ask(question: string): Promise<Asked> {
	input().value = question;
	input().dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	await settle();
	return asked.at(-1)!;
}

async function click(label: string): Promise<void> {
	button(label).click();
	await settle();
}

beforeAll(async () => {
	await showSideChatPage();
	const SideChatPages = await hostExport<new (host: unknown) => Pages>('src/host/sideChatPage.ts', 'SideChatPages');
	pages = new SideChatPages({
		extensionUri: 'ext',
		state: { get: (key: string) => stored[key], update: async (key: string, value: unknown) => void (stored[key] = value) },
		column: async () => 2,
		chat: () => chatOpen ? {
			readsCode: true,
			answer: (question: string, earlier: readonly SideExchange[], readCode: boolean, signal: AbortSignal, onText: (text: string) => void) =>
				new Promise<SideAnswer>(resolve => asked.push({ question, earlier, readCode, signal, onText, answer: resolve })),
			draft: (text: string) => drafts.push(text),
			fork: (question: string) => forks.push(question),
		} : undefined,
		showChat: (id: string) => shown.push(id),
		changed: (id: string) => changed.push(id),
	});
	await pages.open('a1');
	panel = fakePanels().at(-1)!;
	await startScript('sideChatPage');
	await settle();
});

describe('an agent\'s Side Chat page', () => {
	it('opens in the agent\'s side group, empty, with no suggested questions', () => {
		expect({
			column: panel.column, open: pages.isOpen('a1'), changed,
			title: texts('.sc-title'), note: texts('.sc-note'),
			empty: texts('.sc-empty h2'),
			bodyButtons: all('.sc-body button').length,
			readCode: (document.querySelector('.sc-read-code') as unknown as HTMLElement).hidden,
			focused: document.activeElement === input() as unknown,
		}).toEqual({
			column: { viewColumn: 2, preserveFocus: false }, open: true, changed: ['a1'],
			title: ['Side Chat'], note: ['The agent keeps working'],
			empty: ['Ask about this chat'],
			bodyButtons: 0, readCode: false, focused: true,
		});
	});

	it('answers a question in the thread, streaming, and keeps it with the agent', async () => {
		const first = await ask('Why backoff?');
		const waiting = { question: texts('.sc-question'), answer: texts('.sc-answer'), actions: texts('.sc-actions button'), box: input().value };
		first.onText('Because');
		await settle();
		await new Promise(resolve => setTimeout(resolve, 200));
		const streamed = texts('.sc-answer');
		first.answer({ answer: 'Because the server limits bursts.' });
		await settle();
		expect({
			waiting, streamed,
			thread: [texts('.sc-question'), texts('.sc-answer'), texts('.sc-actions button')],
			announced: texts('.sc-announce'),
			kept: stored['gemini.sideChats.a1'],
		}).toEqual({
			waiting: { question: ['Why backoff?'], answer: ['Answering...'], actions: ['Stop'], box: '' },
			streamed: ['Because'],
			thread: [['Why backoff?'], ['Because the server limits bursts.'], ['Send to Agent', 'Fork into Agent', 'Copy']],
			announced: ['Because the server limits bursts.'],
			kept: { current: 1, threads: [{ id: 1, at: expect.any(Number), exchanges: [{ question: 'Why backoff?', answer: 'Because the server limits bursts.' }] }] },
		});
	});

	it('gives a later question the thread so far, and reads the code when asked to', async () => {
		(document.querySelector('.sc-read-code input') as unknown as HTMLButtonElement).click();
		const second = await ask('Which tests cover it?');
		expect({ earlier: second.earlier, readCode: second.readCode }).toEqual({ earlier: [{ question: 'Why backoff?', answer: 'Because the server limits bursts.' }], readCode: true });
	});

	it('says why a question failed, and asks it again from Try Again', async () => {
		asked.at(-1)!.answer({ error: 'Couldn\'t answer: the request timed out' });
		await settle();
		const failed = { error: texts('.sc-error'), actions: texts('.sc-actions button').slice(-1), questions: texts('.sc-question') };
		await click('Try Again');
		const again = asked.at(-1)!;
		expect({ failed, again: [again.question, again.readCode], pending: texts('.sc-answer').at(-1) }).toEqual({
			failed: { error: ['Couldn\'t answer: the request timed out'], actions: ['Try Again'], questions: ['Why backoff?', 'Which tests cover it?'] },
			again: ['Which tests cover it?', true], pending: 'Answering...',
		});
	});

	it('stops a question, which then has no answer however the request ends', async () => {
		const running = asked.at(-1)!;
		await click('Stop');
		running.answer({ answer: 'too late' });
		await settle();
		expect({ stopped: running.signal.aborted, questions: texts('.sc-question'), answers: texts('.sc-answer') }).toEqual(
			{ stopped: true, questions: ['Why backoff?'], answers: ['Because the server limits bursts.'] });
	});

	it('puts an exchange in the agent\'s message box, and forks the agent with its question', async () => {
		await click('Send to Agent');
		await click('Fork into Agent');
		expect({ drafts, shown, forks }).toEqual({
			drafts: ['Why backoff?\n\n(I asked this on the side, and got this answer: Because the server limits bursts.)'],
			shown: ['a1'], forks: ['Why backoff?'],
		});
	});

	it('starts a new side chat, and lists the earlier ones to open or delete', async () => {
		await click('New Side Chat');
		const fresh = { empty: texts('.sc-empty h2'), questions: texts('.sc-question') };
		(await ask('What is left?')).answer({ answer: 'The tests.' });
		await settle();
		await click('Earlier Side Chats');
		const listed = { titles: texts('.sc-thread-title'), meta: texts('.sc-thread-meta').map(text => text?.split(' \u00b7 ')[0]), current: all('.sc-thread-open').map(node => node.getAttribute('aria-current')) };
		all('.sc-thread-open')[1].click();
		await settle();
		const opened = texts('.sc-question');
		await click('Earlier Side Chats');
		(all('.sc-thread')[0].querySelector('.icon-button') as unknown as HTMLButtonElement).click();
		await settle();
		expect({ fresh, listed, opened, left: texts('.sc-thread-title'), kept: (stored['gemini.sideChats.a1'] as { threads: { id: number }[] }).threads.map(thread => thread.id) }).toEqual({
			fresh: { empty: ['Ask about this chat'], questions: [] },
			listed: { titles: ['What is left?', 'Why backoff?'], meta: ['1 question', '1 question'], current: ['true', null] },
			opened: ['Why backoff?'],
			left: ['Why backoff?'], kept: [1],
		});
	});

	it('continues a question /btw answered, once, in the page already open', async () => {
		const panels = fakePanels().length;
		const exchange = { question: 'Is it safe?', answer: 'Yes.' };
		await pages.open('a1', exchange);
		await pages.open('a1', exchange);
		await settle();
		expect({ panels: fakePanels().length - panels, questions: texts('.sc-question') }).toEqual({ panels: 0, questions: ['Why backoff?', 'Is it safe?'] });
	});

	it('has New, Earlier and Close in its heading, and Close asks the host to close the page', async () => {
		const before = posted.length;
		button('Close Side Chat').click();
		expect({ heading: all('.sc-head button').map(node => node.getAttribute('aria-label')), posted: posted.slice(before) }).toEqual(
			{ heading: ['New Side Chat', 'Earlier Side Chats', 'Close Side Chat'], posted: [{ type: 'close' }] });
		await settle();
	});

	it('leaves the answer in flight when Earlier\'s list goes back to the thread it belongs to', async () => {
		const running = await ask('Still going?');
		await click('Earlier Side Chats');
		(all('.sc-thread-open').find(node => node.getAttribute('aria-current') === 'true') as unknown as HTMLButtonElement).click();
		await settle();
		const back = { stopped: running.signal.aborted, pending: texts('.sc-question').at(-1), actions: texts('.sc-actions button').at(-1) };
		running.answer({ answer: 'Yes.' });
		await settle();
		expect({ back, answered: texts('.sc-answer').at(-1) }).toEqual({ back: { stopped: false, pending: 'Still going?', actions: 'Stop' }, answered: 'Yes.' });
	});

	it('keeps the keyboard in the page after Stop, Try Again and Delete', async () => {
		await ask('One more?');
		button('Stop').focus();
		await click('Stop');
		const afterStop = document.activeElement === input() as unknown;
		(await ask('And this?')).answer({ error: 'No answer' });
		await settle();
		button('Try Again').focus();
		await click('Try Again');
		const afterRetry = document.activeElement === input() as unknown;
		await click('Stop');
		await click('New Side Chat');
		(await ask('A second thread?')).answer({ answer: 'Yes.' });
		await settle();
		await click('Earlier Side Chats');
		const remove = all('.sc-thread')[1].querySelector('.icon-button') as unknown as HTMLButtonElement;
		remove.focus();
		remove.click();
		await settle();
		const rows = all('.sc-thread');
		expect({ afterStop, afterRetry, rows: rows.length, afterDelete: document.activeElement === rows[0].querySelector('.icon-button') as unknown }).toEqual({ afterStop: true, afterRetry: true, rows: 1, afterDelete: true });
		await click('Back to the Side Chat');
	});

	it('says to open the agent\'s chat when it is not running', async () => {
		chatOpen = false;
		const before = asked.length;
		await ask('Still there?');
		expect({ asked: asked.length - before, error: texts('.sc-error') }).toEqual({ asked: 0, error: ['Open the agent\'s chat to ask about it.'] });
	});
});
