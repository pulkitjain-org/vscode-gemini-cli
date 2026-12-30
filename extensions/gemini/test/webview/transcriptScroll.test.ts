/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// Where the transcript stays as it changes: at the bottom through a long
// reply's late draws, where the user reads when a prompt is only updated, and
// at the very end after Latest while a reply streams. Also the composer's
// keys while text is being composed.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement } from 'happy-dom';
import type { TranscriptItem } from '../../src/acp/chatTranscript';
import { page, posted, sendToPage, showChatPage, startScript } from './pages';

const { document } = page;

const prompt: TranscriptItem = { id: 'u1', kind: 'user', text: 'Explain the cart' };
let transcript: HTMLElement;
/** The view's scroll position, which happy-dom does not lay out: the content is as tall as its text is long. */
let scrollTop = 0;
const viewHeight = 100;
const contentHeight = () => viewHeight + (transcript.textContent?.length ?? 0);
const scrolls: unknown[] = [];

function reset(items: readonly TranscriptItem[], busy: boolean): void {
	sendToPage({ type: 'reset', items, busy, status: { phase: 'ready', text: '' }, settings: {} });
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

beforeAll(async () => {
	await showChatPage();
	await startScript('chat');
	sendToPage({ type: 'foldWork', on: false });
	transcript = document.getElementById('transcript') as unknown as HTMLElement;
	Object.defineProperties(transcript, {
		clientHeight: { get: () => viewHeight },
		scrollHeight: { get: contentHeight },
		scrollTop: { get: () => scrollTop, set: (value: number) => scrollTop = Math.min(value, contentHeight() - viewHeight) },
		scrollTo: { value: (options: { top: number; behavior: string }) => {
			scrolls.push(options.behavior);
			scrollTop = Math.min(options.top, contentHeight() - viewHeight);
		} },
	});
});

describe('the transcript\'s scroll position', () => {
	it('stays at the bottom when a long reply\'s tail is drawn late, between updates', async () => {
		reset([prompt], true);
		// One long paragraph: its tail is drawn again at most every 150 ms.
		const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
		sendToPage({ type: 'items', items: [{ id: 'a1', kind: 'agent', text: words(1000) }] });
		sendToPage({ type: 'items', items: [{ id: 'a1', kind: 'agent', text: words(3000) }] });
		const waiting = { drawn: (transcript.textContent?.length ?? 0) < words(3000).length, atBottom: scrollTop === contentHeight() - viewHeight };
		await wait(250);
		expect({ waiting, drawn: transcript.textContent?.includes('word2999'), atBottom: scrollTop === contentHeight() - viewHeight, latest: (document.getElementById('scroll-down') as unknown as HTMLElement).hidden }).toEqual(
			{ waiting: { drawn: true, atBottom: true }, drawn: true, atBottom: true, latest: true });
	});

	it('jumps to the end at once from Latest while a reply streams', () => {
		scrollTop = 0;
		(document.getElementById('scroll-down') as unknown as HTMLElement).click();
		expect({ scrolls, atBottom: scrollTop === contentHeight() - viewHeight }).toEqual({ scrolls: ['auto'], atBottom: true });
	});

	it('stays where the user reads when a prompt is updated in place, as by a reaction to it', () => {
		const long: TranscriptItem = { id: 'a1', kind: 'agent', text: 'A long answer. '.repeat(100) };
		reset([prompt, long, { id: 'e1', kind: 'turnEnd', durationMs: 1000 }], false);
		scrollTop = 0;
		sendToPage({ type: 'items', items: [{ ...prompt, agentReaction: '\u{1F44D}' }] });
		const updated = scrollTop;
		sendToPage({ type: 'items', items: [{ id: 'u2', kind: 'user', text: 'And the totals?' }] });
		expect({ updated, sent: scrollTop === contentHeight() - viewHeight }).toEqual({ updated: 0, sent: true });
	});
});

describe('the message box while text is being composed', () => {
	it('leaves Escape and Return to the input method, also when the key comes only as key code 229', () => {
		reset([prompt], true);
		const input = document.getElementById('input') as unknown as HTMLElement & { value: string };
		input.value = 'nihon';
		const before = posted.length;
		const press = (init: object) => input.dispatchEvent(new page.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
		press({ key: 'Escape', isComposing: true });
		press({ key: 'Escape', isComposing: true });
		press({ key: 'Enter', isComposing: true });
		press({ key: 'Enter', keyCode: 229 });
		const composing = posted.slice(before).map(message => message.type);
		press({ key: 'Escape' });
		press({ key: 'Escape' });
		expect({ composing, after: posted.slice(before).map(message => message.type), kept: input.value }).toEqual({ composing: [], after: ['stop'], kept: 'nihon' });
	});
});
