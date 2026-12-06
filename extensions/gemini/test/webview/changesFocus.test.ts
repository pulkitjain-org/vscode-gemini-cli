/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Changes panel through an update: keyboard focus stays where it was,
// moves to the next change when the focused one is kept, and a file whose
// data is unchanged keeps its elements.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement } from 'happy-dom';
import type { ChangedFileView, ChangesPanelView } from '../../src/host/panelProtocol';
import { page, posted, sendToPage, showChangesPage, startScript } from './pages';

const { document } = page;

function file(name: string, hunks: number[]): ChangedFileView {
	return {
		path: `/work/shop/${name}`, name, dir: '', created: false, added: hunks.length, removed: 0,
		hunks: hunks.map(index => ({ index, key: `k${index}`, hidden: 0, lines: [{ kind: 'add' as const, text: `${name} change ${index}` }] })),
	};
}

function view(files: ChangedFileView[]): ChangesPanelView {
	return { agent: { title: 'Agent', busy: false, canCommit: true }, totals: { files: files.length, added: 3, removed: 0 }, files };
}

function chip(key: string): HTMLElement {
	return ([...document.querySelectorAll('.hunk-actions button')] as HTMLElement[]).find(node => node.dataset.focusKey === key)!;
}

const focused = () => (document.activeElement as HTMLElement | null)?.dataset.focusKey;

beforeAll(async () => {
	await showChangesPage();
	await startScript('changes');
});

describe('Changes panel focus', () => {
	it('keeps focus on a change\'s Keep through an update, and puts the buttons ahead of the lines they act on', () => {
		sendToPage({ type: 'view', view: view([file('cart.ts', [0, 1]), file('total.ts', [0])]) });
		chip('keep:/work/shop/cart.ts:1').focus();
		sendToPage({ type: 'view', view: view([file('cart.ts', [0, 1]), file('total.ts', [0])]) });
		const hunk = document.querySelector('.hunk') as HTMLElement;
		expect({ focused: focused(), first: hunk.firstElementChild!.className }).toEqual({ focused: 'keep:/work/shop/cart.ts:1', first: 'hunk-actions' });
	});

	it('moves focus to the next change\'s Keep when the focused one is kept, in the next file when it was the file\'s last', () => {
		sendToPage({ type: 'view', view: view([file('cart.ts', [0, 1]), file('total.ts', [0])]) });
		const keep = chip('keep:/work/shop/cart.ts:1');
		keep.focus();
		keep.click();
		sendToPage({ type: 'view', view: view([file('cart.ts', [0]), file('total.ts', [0])]) });
		const afterLast = focused();
		chip('keep:/work/shop/total.ts:0').focus();
		sendToPage({ type: 'view', view: view([file('cart.ts', [0])]) });
		expect({ sent: posted.at(-1), afterLast, afterFile: focused() }).toEqual({
			sent: { type: 'keep', path: '/work/shop/cart.ts', index: 1, key: 'k1' },
			afterLast: 'keep:/work/shop/total.ts:0',
			afterFile: 'keep:/work/shop/cart.ts:0',
		});
	});

	it('keeps the elements of a file whose changes are the same, and draws a changed one again', () => {
		sendToPage({ type: 'view', view: view([file('cart.ts', [0, 1]), file('total.ts', [0])]) });
		const before = [...document.querySelectorAll('section.file')];
		sendToPage({ type: 'view', view: view([file('cart.ts', [0]), file('total.ts', [0])]) });
		const after = [...document.querySelectorAll('section.file')];
		expect({ files: after.length, cart: after[0] === before[0], total: after[1] === before[1] }).toEqual({ files: 2, cart: false, total: true });
	});
});
