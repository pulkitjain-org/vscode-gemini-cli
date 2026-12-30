/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// An agent's Side Chat page (src/host/sideChatPage.ts): the current thread of
// side questions and their answers, the question being answered, and the
// message box under them; Earlier lists the agent's other threads in the
// thread's place. Answers are Markdown, drawn by the chunk Agent Home's
// Preview uses (draftMarkdown.js) with its styles (panels.css' composer-preview),
// so this page carries no parser.

import type { FromSideChat, SideChatStrings, SideChatView, ToSideChat } from '../src/host/sideChatProtocol';
import { button, el, format, icon } from './panelDom';
import { bootPage } from './panelBoot';
import { setTip } from './tooltip';

const { strings, post, main: page, start } = bootPage<ToSideChat, FromSideChat, SideChatStrings>();
const markdownUrl = document.querySelector<HTMLScriptElement>('script[data-draft-markdown]')?.dataset.draftMarkdown;
/** How often a streamed answer is drawn again: each draw parses the whole answer. */
const streamEveryMs = 150;

let view: SideChatView | undefined;
/** Whether Earlier's list shows in the thread's place. */
let listing = false;
let renderMarkdown: ((text: string) => Node[]) | undefined;
/** The pending answer's element, and the text it shows next. */
let pendingAnswer: HTMLElement | undefined;
let pendingText = '';
let drawTimer: ReturnType<typeof setTimeout> | undefined;
/** The next draw shows the thread's end wherever it was scrolled to: another thread, or a question just asked. */
let toEnd = true;

const head = el('header', 'sc-head');
const body = el('section', 'sc-body');
const form = el('form', 'sc-form');
const input = el('textarea', 'sc-input');
const readCodeLabel = el('label', 'sc-read-code');
const readCode = el('input');
const announce = el('div', 'sc-announce');

const earlier = button('icon-button', '', () => setListing(!listing), 'history', strings.earlier);
setTip(earlier, strings.earlier);
const fresh = button('icon-button', '', () => {
	listing = false;
	post({ type: 'newThread' });
	input.focus();
}, 'add', strings.newThread);
setTip(fresh, strings.newThread);
const close = button('icon-button', '', () => post({ type: 'close' }), 'close', strings.close);
setTip(close, strings.close);
head.append(el('h1', 'sc-title', strings.title), el('span', 'sc-note', strings.note), fresh, earlier, close);

input.rows = 2;
input.placeholder = strings.placeholder;
input.setAttribute('aria-label', strings.placeholder);
readCode.type = 'checkbox';
readCodeLabel.append(readCode, el('span', undefined, strings.readCode));
setTip(readCodeLabel, strings.readCodeTip);
const ask = el('button', 'primary sc-ask', strings.ask);
ask.type = 'submit';
const formFoot = el('div', 'sc-form-foot');
formFoot.append(readCodeLabel, ask);
form.append(input, formFoot);
form.addEventListener('submit', event => {
	event.preventDefault();
	const question = input.value.trim();
	if (question) {
		listing = false;
		post({ type: 'ask', question, ...readCode.checked ? { readCode: true } : {} });
		input.value = '';
	}
});
input.addEventListener('keydown', event => {
	if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
		event.preventDefault();
		form.requestSubmit();
	}
});
announce.setAttribute('aria-live', 'polite');
body.setAttribute('aria-label', strings.title);
page.append(head, body, form, announce);

function setListing(on: boolean): void {
	listing = on;
	draw();
}

function markdown(text: string): Node[] {
	return renderMarkdown ? renderMarkdown(text) : [document.createTextNode(text)];
}

function answerNode(text: string, failed = false): HTMLElement {
	const node = el('div', `sc-answer${failed ? ' sc-error' : ' composer-preview'}`);
	node.append(...failed ? [document.createTextNode(text)] : markdown(text));
	return node;
}

function drawThread(shown: SideChatView): void {
	if (!shown.exchanges.length && !shown.pending) {
		const empty = el('div', 'sc-empty');
		empty.append(el('h2', undefined, strings.emptyTitle), el('p', undefined, strings.empty));
		body.append(empty);
		return;
	}
	shown.exchanges.forEach((exchange, index) => {
		const actions = el('div', 'sc-actions');
		const send = button('secondary', strings.sendToAgent, () => post({ type: 'sendToAgent', index }));
		setTip(send, strings.sendToAgentTip);
		const fork = button('secondary', strings.fork, () => post({ type: 'fork', index }));
		setTip(fork, strings.forkTip);
		actions.append(send, fork, button('secondary', strings.copy, () => void navigator.clipboard.writeText(exchange.answer).then(() => announce.textContent = strings.copied, () => undefined)));
		body.append(el('div', 'sc-question', exchange.question), answerNode(exchange.answer), actions);
	});
	const pending = shown.pending;
	if (!pending) {
		return;
	}
	const actions = el('div', 'sc-actions');
	body.append(el('div', 'sc-question', pending.question));
	if (pending.failed) {
		actions.append(button('secondary', strings.retry, () => post({ type: 'retry' })));
		body.append(answerNode(pending.text, true), actions);
		return;
	}
	pendingAnswer = el('div', 'sc-answer composer-preview');
	pendingText = pending.text;
	drawPending();
	actions.append(button('secondary', strings.stop, () => post({ type: 'stop' })));
	body.append(pendingAnswer, actions);
}

/** Whether the thread is scrolled to its end, or near it: only then does a growing answer keep it there. */
function atEnd(): boolean {
	return body.scrollHeight - body.scrollTop - body.clientHeight < 40;
}

/** The answer so far, or Answering... before its first words. */
function drawPending(): void {
	if (!pendingAnswer) {
		return;
	}
	// Someone reading further up stays there while the answer streams.
	const follow = atEnd();
	if (pendingText) {
		pendingAnswer.replaceChildren(...markdown(pendingText));
	} else {
		pendingAnswer.replaceChildren(el('span', 'sc-thinking', strings.answering));
	}
	if (follow) {
		body.scrollTop = body.scrollHeight;
	}
}

function drawList(shown: SideChatView): void {
	if (!shown.threads.length) {
		body.append(el('p', 'sc-empty', strings.noEarlier));
		return;
	}
	const list = el('ul', 'sc-threads');
	for (const thread of shown.threads) {
		const row = el('li', 'sc-thread');
		const day = new Date(thread.at).toLocaleDateString(undefined, { dateStyle: 'medium' });
		const open = button(`sc-thread-open${thread.id === shown.current ? ' current' : ''}`, '', () => {
			listing = false;
			post({ type: 'openThread', id: thread.id });
		});
		if (thread.id === shown.current) {
			open.setAttribute('aria-current', 'true');
		}
		open.append(el('span', 'sc-thread-title', thread.title), el('span', 'sc-thread-meta', thread.questions === 1 ? format(strings.oneQuestion, day) : format(strings.threadMeta, thread.questions, day)));
		const remove = button('icon-button', '', () => post({ type: 'removeThread', id: thread.id }), 'trash', strings.remove);
		setTip(remove, strings.remove);
		row.append(open, remove);
		list.append(row);
	}
	body.append(list);
}

function draw(): void {
	if (!view) {
		return;
	}
	clearTimeout(drawTimer);
	drawTimer = undefined;
	pendingAnswer = undefined;
	// Every button under the heading is drawn again: the one with focus, if any, is found again by its place.
	const active = document.activeElement;
	const focused = active instanceof HTMLElement && body.contains(active) ? { index: [...body.querySelectorAll('button')].indexOf(active as HTMLButtonElement), label: active.textContent, listing: body.classList.contains('listing') } : undefined;
	// A thread read further up stays where it is when an answer ends or another view of it comes.
	const follow = toEnd || body.classList.contains('listing') || atEnd();
	const top = body.scrollTop;
	toEnd = false;
	body.replaceChildren();
	body.classList.toggle('listing', listing);
	earlier.setAttribute('aria-pressed', String(listing));
	earlier.replaceChildren(icon(listing ? 'arrow-left' : 'history'));
	const tip = listing ? strings.back : strings.earlier;
	earlier.setAttribute('aria-label', tip);
	setTip(earlier, tip);
	readCodeLabel.hidden = !view.readsCode;
	if (listing) {
		drawList(view);
	} else {
		drawThread(view);
		body.scrollTop = follow ? body.scrollHeight : top;
	}
	if (focused) {
		const buttons = [...body.querySelectorAll('button')];
		// In Earlier's list, the row that took a deleted one's place, or the last; in the thread, the same button if it
		// is still there. Otherwise the question box (Stop and Try Again are gone once pressed), or Back from an emptied list.
		const next = listing && focused.listing ? buttons[Math.min(focused.index, buttons.length - 1)] : buttons[focused.index]?.textContent === focused.label && !focused.listing ? buttons[focused.index] : undefined;
		(next ?? (listing ? earlier : input)).focus();
	}
}

async function loadMarkdown(): Promise<void> {
	if (!markdownUrl) {
		return;
	}
	try {
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const module = await import(/* webpackIgnore: true */ markdownUrl) as { renderDraft(text: string, label: (kind: string) => string): Node[] };
		renderMarkdown = text => module.renderDraft(text, kind => kind.charAt(0).toUpperCase() + kind.slice(1));
		draw();
	} catch {
		// The answers show as text.
	}
}

start(message => {
	switch (message.type) {
		case 'view': {
			const answered = view?.pending && !message.view.pending && message.view.exchanges.length > view.exchanges.length;
			// A question asked or answered meanwhile (one handed over from /btw's panel) shows in its thread, not behind the list.
			if (message.view.pending || view && message.view.current === view.current && message.view.exchanges.length > view.exchanges.length) {
				listing = false;
			}
			if (!view || message.view.current !== view.current || (message.view.pending && !view.pending)) {
				toEnd = true;
			}
			view = message.view;
			draw();
			if (answered) {
				// Said once, at its end: a streamed answer is not a live region.
				announce.textContent = message.view.exchanges[message.view.exchanges.length - 1].answer;
			}
			break;
		}
		case 'progress':
			pendingText = message.text;
			drawTimer ??= setTimeout(() => {
				drawTimer = undefined;
				drawPending();
			}, streamEveryMs);
			break;
	}
});
void loadMarkdown();
input.focus();
