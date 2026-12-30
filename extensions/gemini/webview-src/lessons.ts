/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Lessons page (src/host/lessonsPage.ts): what recurred, the rule drafted
// from it as the change a save would make, where it is saved, and Approve.
// The host works out the change; the page shows it and sends the choices back.

import type { FromLessons, LessonsStrings, LessonsView, ToLessons } from '../src/host/lessonsProtocol';
import { bootPage } from './panelBoot';
import { button, el, keepFocus } from './panelDom';
import { selectMenu } from './selectMenu';

const { strings, post, main, start } = bootPage<ToLessons, FromLessons, LessonsStrings>();
let editing = false;
let ruleTimer: ReturnType<typeof setTimeout> | undefined;

function diff(view: LessonsView): HTMLElement {
	const box = el('div', 'lesson-diff');
	box.setAttribute('role', 'group');
	box.setAttribute('aria-label', strings.change);
	for (const line of view.diff ?? []) {
		const row = el('div', `lesson-line ${line.kind}`);
		row.append(el('span', 'lesson-sign', line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '), el('span', 'lesson-text', line.text));
		box.append(row);
	}
	return box;
}

function target(view: LessonsView): HTMLElement {
	const row = el('div', 'lesson-target');
	const select = el('select');
	select.id = 'lesson-target';
	select.setAttribute('aria-label', strings.saveTo);
	for (const option of view.targets) {
		const node = el('option', undefined, option.label);
		node.value = option.id;
		node.selected = option.id === view.target;
		select.append(node);
	}
	select.addEventListener('change', () => post({ type: 'target', target: select.value as LessonsView['target'] }));
	// A themed menu, not the system's: the <select> stays, hidden, as the value.
	const menu = selectMenu(select, strings.saveTo);
	menu.sync();
	row.append(el('span', 'lesson-label', strings.saveTo), menu.element);
	if (view.file) {
		row.append(el('code', 'lesson-file', view.file));
	}
	return row;
}

function editor(view: LessonsView): HTMLElement {
	const area = el('textarea', 'lesson-rule');
	area.value = view.rule ?? '';
	area.rows = 4;
	area.dataset.focusKey = 'lesson-rule';
	area.setAttribute('aria-label', strings.rule);
	area.addEventListener('input', () => {
		if (ruleTimer) {
			clearTimeout(ruleTimer);
		}
		ruleTimer = setTimeout(() => post({ type: 'rule', rule: area.value }), 300);
	});
	return area;
}

function render(view: LessonsView): void {
	const nodes: HTMLElement[] = [el('h1', 'lesson-title', view.title), el('p', 'lesson-about muted', view.about)];
	if (view.state === 'draft') {
		nodes.push(el('p', 'lesson-note muted', strings.nothingSaved), target(view));
		if (editing) {
			// The box the user is typing in stays as it is: only the change under it is drawn again.
			nodes.push(main.querySelector<HTMLTextAreaElement>('.lesson-rule') ?? editor(view));
		}
		nodes.push(diff(view));
	} else if (view.state === 'drafting') {
		nodes.push(el('p', 'lesson-note', strings.drafting));
	} else if (view.note) {
		nodes.push(el('p', 'lesson-note', view.note));
	}
	const evidence = el('ul', 'lesson-evidence');
	evidence.append(...view.evidence.map(line => el('li', 'muted', line)));
	nodes.push(el('h2', 'lesson-heading', strings.evidence), evidence);
	const actions = el('div', 'lesson-actions');
	if (view.state === 'draft') {
		const approve = button('primary', strings.approve, () => post({ type: 'approve' }));
		approve.disabled = !view.rule?.trim();
		actions.append(approve, button('secondary', editing ? strings.doneEditing : strings.edit, () => {
			editing = !editing;
			render(view);
			if (editing) {
				main.querySelector<HTMLTextAreaElement>('.lesson-rule')?.focus();
			}
		}));
	} else if (view.state !== 'drafting') {
		actions.append(button('primary', view.state === 'failed' ? strings.tryAgain : strings.draft, () => post({ type: 'draft' })));
	}
	actions.append(button('secondary', strings.notNow, () => post({ type: 'notNow' })), button('secondary', strings.never, () => post({ type: 'never' })));
	nodes.push(actions);
	// The rule's box keeps its cursor while the change under it is drawn again.
	keepFocus(main, () => main.replaceChildren(...nodes));
}

start(message => {
	if (message.type === 'view') {
		render(message.view);
	}
});
