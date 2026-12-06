/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Review page for someone who cannot see it, or who works it from the
// keyboard: every tick box and field has a name, an error is announced, a
// long comment says that there is more of it, and a finding that has not
// changed keeps its elements through a redraw.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement, HTMLInputElement } from 'happy-dom';
import type { OpenMrView, ReviewView } from '../../src/host/teamFlowProtocol';
import { page, posted, sendToPage, showTeamFlowPage, startScript } from './pages';

const { document } = page;

const long = Array.from({ length: 8 }, (_, i) => `Line ${i + 1} of the comment.`).join('\n');

const review: ReviewView = {
	kind: 'review', project: 'shop/api', state: 'ready', summary: '', resolvedThreads: 0, rev: 0, approvedByMe: false,
	mr: { iid: 31, title: 'Round the order total once', url: 'https://gitlab.example.com/shop/api/-/merge_requests/31', author: 'nadia', source: 'round-total', target: 'main', files: 1 },
	side: [], files: [], agentId: 'reviewer',
	comments: [
		{ id: 'c1', by: 'gemini', kind: 'bug', title: 'Rounds before the discount', comment: 'The total is rounded too early.', checked: true, where: 'cart/total.ts:42', onLine: true, canSuggest: false },
		{ id: 'c2', by: 'you', comment: 'Name this constant.', checked: false, where: 'cart/total.ts:7', onLine: true, canSuggest: false },
	],
	threads: [
		{ id: 't1', where: 'cart/total.ts:42', onLine: true, resolvable: true, url: '', notes: [{ author: 'Nadia', body: long, when: '2h' }], reply: { id: 'r1', by: 'gemini', text: 'Fixed.', resolve: true, checked: true } },
		{ id: 't2', onLine: false, resolvable: false, url: '', notes: [{ author: 'Omar', body: 'Looks good.', when: '1h' }] },
	],
};

const openMr: OpenMrView = {
	kind: 'openMr', project: 'shop/web', source: 'fix-cart', host: 'gitlab.example.com', account: 'ada',
	targets: [{ branch: 'main', release: false, suggested: true, usual: true }], target: 'main', moreTargets: false,
	title: 'Fix cart', description: 'Fixes the total.', descriptionRev: 1, generating: false,
	attachments: [], reviewers: [], members: [], updateJira: false, deleteBranch: true, draft: false,
};

/** The names of the controls matching `selector` that no label wraps. */
const names = (selector: string) => ([...document.querySelectorAll(selector)] as HTMLElement[]).filter(node => !node.closest('label')).map(node => node.getAttribute('aria-label'));

beforeAll(async () => {
	await showTeamFlowPage();
	await startScript('teamFlow');
});

describe('the Review page', () => {
	it('names every tick box for what it includes and every field for what it holds', () => {
		sendToPage({ type: 'state', state: { view: review } });
		expect({ ticks: names('input[type="checkbox"]'), fields: names('textarea') }).toEqual({
			ticks: ['Include Rounds before the discount', 'Include cart/total.ts:7', 'Include the reply to Nadia'],
			fields: ['Comment', 'Comment', 'Gemini\'s reply'],
		});
	});

	it('cuts a long comment with Show more, which unfolds it and stays unfolded through a redraw; a short one has no button', () => {
		sendToPage({ type: 'state', state: { view: review } });
		const bodies = () => [...document.querySelectorAll('.flow-thread-body')] as HTMLElement[];
		const more = () => document.querySelector('.flow-more') as HTMLElement;
		const before = { clamped: bodies().map(body => body.classList.contains('clamped')), buttons: document.querySelectorAll('.flow-more').length, label: more().textContent, expanded: more().getAttribute('aria-expanded') };
		more().click();
		sendToPage({ type: 'state', state: { view: { ...review, summary: 'Two findings.' } } });
		expect({ before, after: { clamped: bodies().map(body => body.classList.contains('clamped')), label: more().textContent, expanded: more().getAttribute('aria-expanded') } }).toEqual({
			before: { clamped: [true, false], buttons: 1, label: 'Show more', expanded: 'false' },
			after: { clamped: [false, false], label: 'Show less', expanded: 'true' },
		});
	});

	it('keeps a finding\'s elements when only another finding changed, and its tick box still counts into the page\'s buttons', () => {
		sendToPage({ type: 'state', state: { view: review } });
		const first = document.querySelectorAll('.flow-finding')[0];
		const second = document.querySelectorAll('.flow-finding')[1];
		sendToPage({ type: 'state', state: { view: { ...review, comments: [review.comments[0], { ...review.comments[1], comment: 'Name this constant, please.' }] } } });
		const cards = document.querySelectorAll('.flow-finding');
		posted.length = 0;
		const box = cards[0].querySelector('input[type="checkbox"]') as HTMLInputElement;
		const count = () => [...document.querySelectorAll('.flow-actions button')].map(button => button.textContent)[0];
		const ticked = count();
		box.checked = false;
		box.dispatchEvent(new page.Event('change'));
		expect({ kept: cards[0] === first, redrawn: cards[1] !== second, ticked, unticked: count(), sent: posted }).toEqual({
			kept: true, redrawn: true, ticked: 'Post 2 Comments and Request Changes', unticked: 'Post 1 Comment and Request Changes',
			sent: [{ type: 'set', field: 'check:c1', value: false }],
		});
	});
});

describe('a team flow\'s page', () => {
	it('names the title and description fields, and announces an error', () => {
		sendToPage({ type: 'state', state: { view: openMr, error: 'GitLab answered 502.' } });
		const error = document.querySelector('.banner.error') as HTMLElement;
		expect({ fields: names('.flow-input'), role: error.getAttribute('role'), text: error.querySelector('.banner-text')!.textContent }).toEqual({
			fields: ['Title', 'Description'], role: 'alert', text: 'GitLab answered 502.',
		});
	});
});
