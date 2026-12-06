/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// Counts that admit they're partial, checks that couldn't be read, and what
// a posted review leaves on the Mac: the Checks and Review pages.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement } from 'happy-dom';
import type { ChecksView, ReviewView } from '../../src/host/teamFlowProtocol';
import { page, posted, sendToPage, showTeamFlowPage, startScript } from './pages';

const { document } = page;

const checks: ChecksView = {
	kind: 'checks', agentTitle: 'Login fix', branch: 'feature/login', findings: [],
	rows: [{
		tool: 'sonar', name: 'SonarQube: new code', state: 'done', detail: 'Quality gate passed · 50 of 312 issues shown',
		pill: { text: '50', tone: 'warn' }, link: { label: 'Open in SonarQube', url: 'https://sonar.example.com/project/issues?id=shop' },
	}],
};

const review: ReviewView = {
	kind: 'review', project: 'shop/api', state: 'ready', summary: '', comments: [], threads: [], resolvedThreads: 0, rev: 0, approvedByMe: false,
	mr: { iid: 482, title: 'Rate limit', url: 'https://gitlab.example.com/shop/api/-/merge_requests/482', author: 'ada', source: 'rate-limit', target: 'main', files: 1 },
	side: [{ tool: 'people', label: 'Approvals', detail: 'couldn\'t read, counted as pending', pill: { text: 'pending', tone: 'muted' }, retry: true }],
	files: [{ path: 'src/limit.ts', dir: 'src/', name: 'limit.ts', added: 3, removed: 1, comments: 0 }],
	moreFiles: 39,
	agentId: 'reviewer',
	done: 'Posted 6 comments to !482.',
	leftover: 'The reviewer agent and its checkout (review/482-rate-limit) are still on this Mac.',
};

/** The buttons on the page, by their text. */
function buttonNamed(text: string): HTMLElement | undefined {
	return [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === text) as HTMLElement | undefined;
}

beforeAll(async () => {
	await showTeamFlowPage();
	await startScript('teamFlow');
});

describe('partial counts and unread checks', () => {
	it('opens SonarQube\'s list beside a cut list of issues', () => {
		sendToPage({ type: 'state', state: { view: checks } });
		buttonNamed('Open in SonarQube')?.click();
		expect({
			detail: document.body.textContent?.includes('50 of 312 issues shown'),
			posted: posted.filter(message => message.type === 'act'),
		}).toEqual({ detail: true, posted: [{ type: 'act', action: 'open', value: checks.rows[0].link!.url }] });
	});

	it('shows a review\'s unread approvals as pending with Retry, how many files it shows, and what Post left behind', () => {
		posted.length = 0;
		sendToPage({ type: 'state', state: { view: review } });
		buttonNamed('Retry')?.click();
		buttonNamed('Keep for Re-review')?.click();
		buttonNamed('Remove Reviewer and Checkout')?.click();
		const text = document.body.textContent ?? '';
		expect({
			pending: text.includes('couldn\'t read, counted as pending'),
			files: text.includes('1 of 40 files shown. The rest are in GitLab.'),
			leftover: text.includes(review.leftover!),
			actions: posted.filter(message => message.type === 'act').map(message => message.action),
		}).toEqual({ pending: true, files: true, leftover: true, actions: ['retrySide', 'keepReviewer', 'removeReviewer'] });
	});

	it('shows threads that could not be read as an error with Retry, never as none', () => {
		posted.length = 0;
		const failed = 'Couldn\'t read this merge request\'s threads: GitLab answered 502.';
		sendToPage({ type: 'state', state: { view: { ...review, threadsError: failed } } });
		const banner = document.querySelector('.flow-main .flow-banner.warn');
		(banner?.querySelector('button') as HTMLElement | null)?.click();
		expect({ text: banner?.textContent?.includes(failed), role: banner?.getAttribute('role'), actions: posted.filter(message => message.type === 'act').map(message => message.action) })
			.toEqual({ text: true, role: 'alert', actions: ['retryThreads'] });
	});

	it('says the reviewer and its checkout went with an approval, with nothing left to remove or keep', () => {
		const cleaned = 'The reviewer agent and its checkout were removed. Ask Gemini Again starts a new one if you review this merge request once more.';
		const { leftover, ...approved } = review;
		sendToPage({ type: 'state', state: { view: { ...approved, cleaned } } });
		expect({ said: (document.body.textContent ?? '').includes(cleaned), leftover: (document.body.textContent ?? '').includes(leftover!), remove: !!buttonNamed('Remove Reviewer and Checkout'), keep: !!buttonNamed('Keep for Re-review') })
			.toEqual({ said: true, leftover: false, remove: false, keep: false });
	});
});

describe('Address Comments: the Review page for the author of a merge request', () => {
	const thread = (id: string, extra: object = {}) => ({ id, onLine: true, resolvable: true, where: 'src/limit.ts:4', notes: [{ author: 'tom', body: `Thread ${id}`, when: 'Dec 3' }], url: 'https://gitlab.example.com/x', ...extra });
	const mine: ReviewView = {
		kind: 'review', author: true, project: 'shop/api', state: 'ready', summary: '', comments: [], resolvedThreads: 0, rev: 0, approvedByMe: false,
		mr: review.mr, side: [], files: review.files,
		threads: [
			thread('d1'),
			thread('d2', { fixing: true }),
			thread('d3', { reply: { id: 'f1-0', by: 'gemini', text: 'Trimmed in 4f2a91c0.', resolve: true, checked: true } }),
			thread('d4', { fixNote: 'Gemini pushed nothing for this thread: it made no commit. Its chat says why.' }),
		],
	};

	it('offers Fix with Gemini, Reply and Resolve on a thread, says which one is being fixed, and posts with one button', () => {
		posted.length = 0;
		sendToPage({ type: 'state', state: { view: mine } });
		const cards = [...document.querySelectorAll('.flow-thread')] as HTMLElement[];
		const labels = (card: HTMLElement) => [...card.querySelectorAll('button')].map(button => button.textContent?.trim()).filter(text => !!text && text !== 'Open in Diff');
		(cards[0].querySelectorAll('button')[1] as HTMLElement).click();
		buttonNamed('Post 1 Reply')?.click();
		const text = document.body.textContent ?? '';
		expect({
			open: labels(cards[0]),
			fixing: [labels(cards[1]), cards[1].textContent?.includes('Gemini is fixing this.')],
			note: cards[3].textContent?.includes('it made no commit'),
			heading: text.includes('Your replies'),
			// A thread with a reply drafted is still open in GitLab: it is counted apart, not as closed.
			counts: text.includes('Open: 3 \u00b7 Reply drafted: 1 \u00b7 Resolved: 0'),
			reviewer: { approve: text.includes('Approve'), request: text.includes('Request Changes'), add: text.includes('Add comment'), nothing: text.includes('Nothing to raise.') },
			actions: posted.filter(message => message.type === 'act').map(message => [message.action, message.value]),
		}).toEqual({
			open: ['Fix with Gemini', 'Reply', 'Resolve'],
			fixing: [[], true],
			note: true,
			heading: true,
			counts: true,
			reviewer: { approve: false, request: false, add: false, nothing: false },
			actions: [['fix', 'd1'], ['post', 'comments']],
		});
	});

	it('offers Fix All with Gemini while more than one thread waits, and sends them in one go', () => {
		posted.length = 0;
		sendToPage({ type: 'state', state: { view: mine } });
		buttonNamed('Fix All with Gemini')?.click();
		const all = posted.filter(message => message.type === 'act').map(message => message.action);
		sendToPage({ type: 'state', state: { view: { ...mine, threads: mine.threads.slice(0, 3) } } });
		expect({ all, oneLeft: !!buttonNamed('Fix All with Gemini') }).toEqual({ all: ['fixAll'], oneLeft: false });
	});

	it('says so when the agent fixes in the user\'s own checkout, not in a copy', () => {
		sendToPage({ type: 'state', state: { view: { ...mine, threads: [thread('d2', { fixing: true, fixingIn: '~/code/api' })] } } });
		expect(document.querySelector('.flow-thread')?.textContent).toContain('Gemini is fixing this in your own checkout, ~/code/api, which already has the branch.');
	});

	it('keeps Fix with Gemini off a reviewer\'s page', () => {
		const { author: _author, ...theirs } = mine;
		sendToPage({ type: 'state', state: { view: theirs } });
		expect({ fix: !!buttonNamed('Fix with Gemini') || !!buttonNamed('Fix All with Gemini'), approve: (document.body.textContent ?? '').includes('Approve') }).toEqual({ fix: false, approve: true });
	});
});

describe('a second reader\'s review of local changes', () => {
	const local: ReviewView = {
		kind: 'review', project: 'local:a1', local: { title: 'Review of Add a limit', sendTo: 'Add a limit' }, state: 'ready', summary: 'Nearly ready.', threads: [], resolvedThreads: 0, rev: 0, approvedByMe: false,
		mr: { iid: 1, title: 'Add a limit', url: '', author: '', source: 'task/limit', target: '0123456', files: 1 },
		side: [{ tool: 'review', label: 'Verify', detail: 'The reader was told this result', pill: { text: 'Failed', tone: 'error' } }],
		files: review.files, notReviewed: ['docs/limits.md'], agentId: 'reader',
		comments: [
			{ id: 'f1-0', by: 'gemini', kind: 'bug', title: 'Off by one', comment: 'Ends early.', checked: true, onLine: true, canSuggest: false, where: 'src/limit.ts:12', trigger: 'The last second.', evidence: 'if (now >= end - 1000) {' },
			{ id: 'f1-1', by: 'gemini', kind: 'shouldFix', title: 'Invented', comment: 'Not there.', checked: false, onLine: false, canSuggest: false, where: 'src/limit.ts:2', evidence: 'if (never) {', unchecked: true },
		],
	};

	it('shows what each finding rests on, and offers Send to the agent and Dismiss where a merge request has Post', () => {
		posted.length = 0;
		sendToPage({ type: 'state', state: { view: local } });
		const cards = [...document.querySelectorAll('.flow-finding')] as HTMLElement[];
		const text = document.body.textContent ?? '';
		buttonNamed('Send to Add a limit')?.click();
		buttonNamed('Dismiss')?.click();
		expect({
			title: document.querySelector('h1')?.textContent,
			first: ['When: The last second.', 'Rests on:', 'if (now >= end - 1000) {'].every(part => cards[0].textContent?.includes(part)),
			unchecked: [cards[1].textContent?.includes('isn\'t in the file'), (cards[1].querySelector('input[type=checkbox]') as unknown as { checked: boolean }).checked],
			left: text.includes('The reader left these unread: docs/limits.md'),
			verify: text.includes('Verify') && text.includes('Failed'),
			mergeRequest: { gitlab: text.includes('Open in GitLab'), approve: text.includes('Approve'), post: text.includes('Post '), suggest: text.includes('suggestion') },
			actions: posted.filter(message => message.type === 'act').map(message => message.action),
		}).toEqual({
			title: 'Review of Add a limit',
			first: true,
			unchecked: [true, false],
			left: true,
			verify: true,
			mergeRequest: { gitlab: false, approve: false, post: false, suggest: false },
			actions: ['send', 'dismiss'],
		});
	});

	it('sends to a new agent when the changes are the user\'s own, and says a reader is reading while it does', () => {
		const { sendTo: _sendTo, ...mine } = local.local!;
		sendToPage({ type: 'state', state: { view: { ...local, local: mine, state: 'reviewing', comments: [] } } });
		const send = buttonNamed('Send to a New Agent') as unknown as { disabled: boolean } | undefined;
		const text = document.body.textContent ?? '';
		expect({ send: send?.disabled, reading: text.includes('A second agent is reading the changes, in Plan mode...'), mergeRequest: text.includes('merge request') }).toEqual({ send: true, reading: true, mergeRequest: false });
	});
});

describe('the merge card in the Changes panel', () => {
	it('shows a check GitLab didn\'t answer as pending, with Retry', async () => {
		const { renderTeam } = await startScript('mrPanel') as { renderTeam: (view: unknown, post: (message: unknown) => void) => HTMLElement };
		const sent: unknown[] = [];
		const card = renderTeam({
			mr: {
				iid: 482, heading: '!482 Rate limit', target: 'into main', url: 'https://gitlab.example.com/x', openIn: 'Open in GitLab', address: 'Address Comments', rows: [],
				merge: {
					heading: 'Merge !482', readAt: 'read live 2 s ago', ready: false, button: 'Merge...', note: '',
					squash: { label: 'Squash', on: false }, removeSourceBranch: { label: 'Delete', on: true }, request: { path: '/merge_requests/482/merge', sha: 'abc1234' },
					checks: [{ name: 'Approvals', state: 'pending', detail: 'couldn\'t read, counted as pending', source: 'approval_state', retry: 'Retry' }],
				},
			},
		}, message => sent.push(message));
		const retry = [...card.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry');
		retry?.click();
		// Address Comments opens the threads on the Review page.
		([...card.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Address Comments') as HTMLElement | undefined)?.click();
		expect({ pending: !!card.querySelector('.mr-check.pending'), sent }).toEqual({ pending: true, sent: [{ type: 'team', action: 'retry' }, { type: 'team', action: 'address' }] });
	});
	it('is one card: the pipeline and review threads show once, as their checks, with the failed job and open thread under them', async () => {
		const { renderTeam } = await startScript('mrPanel') as { renderTeam: (view: unknown, post: (message: unknown) => void) => HTMLElement };
		const sent: unknown[] = [];
		const section = renderTeam({
			mr: {
				iid: 14, heading: '!14 Guest checkout', target: '→ develop', url: 'https://gitlab.example.com/x', openIn: 'Open in GitLab',
				rows: [
					{ tool: 'gitlab', label: 'Pipeline for a79d1f6', pill: { text: 'failed', tone: 'error' }, jobs: [{ id: 7, name: 'test · semgrep-sast', fix: 'Fix' }], covers: 'pipeline' },
					{ tool: 'review', label: 'Review threads', pill: { text: '1 unresolved', tone: 'warn' }, threads: [{ id: 't1', author: 'Ana', text: 'Rename this step' }], covers: 'threads' },
					{ tool: 'jira', label: 'VCAAUTO-13', detail: 'AU guest checkout', pill: { text: 'In Review', tone: 'info' } },
				],
				fixAll: { label: 'Fix Pipeline and {0} Comments', one: 'Fix Pipeline and 1 Comment', pipelineOnly: 'Fix Pipeline', commentsOnly: 'Fix {0} Comments' },
				merge: {
					heading: 'Merge !14', readAt: 'read live 2 s ago', ready: false, button: 'Merge...', note: '',
					squash: { label: 'Squash', on: false }, removeSourceBranch: { label: 'Delete', on: true }, request: { path: '/merge_requests/14/merge', sha: 'a79d1f6' },
					checks: [
						{ name: 'Pipeline', state: 'missing', detail: 'head pipeline failed', source: 'head_pipeline.status', kind: 'pipeline' },
						{ name: 'Review threads', state: 'ok', detail: '1 unresolved', source: 'discussions', kind: 'threads' },
						{ name: 'No conflicts with the target', state: 'ok', detail: 'clean', source: 'has_conflicts' },
					],
				},
			},
		}, message => sent.push(message));
		const checks = [...section.querySelectorAll('.mr-check')].map(check => [check.querySelector('.mr-check-text > div')?.textContent, [...(check.nextElementSibling?.classList.contains('mr-check-under') ? check.nextElementSibling.querySelectorAll('.mr-sub-text') : [])].map(node => node.textContent)]);
		[...section.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Fix')?.click();
		[...section.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Fix Pipeline and 1 Comment')?.click();
		expect({
			cards: section.querySelectorAll('.mr-card').length,
			rows: [...section.querySelectorAll('.mr-row-text')].map(node => node.textContent),
			checks,
			sent,
		}).toEqual({
			cards: 1,
			rows: ['VCAAUTO-13'],
			checks: [['Pipeline', ['test · semgrep-sast']], ['Review threads', ['Ana · Rename this step']], ['No conflicts with the target', []]],
			sent: [{ type: 'team', action: 'fixJob', job: 7 }, { type: 'team', action: 'fixMr', jobs: true, threads: ['t1'] }],
		});
	});

	it('says a read failed above what was read before, with Refresh, pills without their colour and threads as not read', async () => {
		const { renderTeam } = await startScript('mrPanel') as { renderTeam: (view: unknown, post: (message: unknown) => void) => HTMLElement };
		const sent: unknown[] = [];
		const text = 'GitLab could not be reached. This is what was read 2 minutes ago.';
		const section = renderTeam({
			notice: { text, detail: 'Can\'t reach GitLab at gitlab.example.com. Check that your VPN is on.', refresh: 'Refresh' },
			mr: {
				iid: 31, stale: true, heading: '!31 Round the order total once', target: '\u2192 main', url: 'https://gitlab.example.com/x', openIn: 'Open in GitLab',
				rows: [
					{ tool: 'gitlab', label: 'Pipeline', pill: { text: 'passed', tone: 'ok' } },
					{ tool: 'review', label: 'Review threads', pill: { text: 'Not read', tone: 'muted' } },
				],
			},
		}, message => sent.push(message));
		const banner = section.querySelector('.flow-banner.warn');
		banner?.querySelector('button')?.click();
		expect({
			first: section.firstElementChild === banner,
			banner: banner?.textContent,
			stale: !!section.querySelector('.mr-card.stale'),
			pills: [...section.querySelectorAll('.pill')].map(pill => `${pill.textContent}: ${pill.className}`),
			sent,
		}).toEqual({ first: true, banner: `${text}Refresh`, stale: true, pills: ['passed: pill muted', 'Not read: pill muted'], sent: [{ type: 'team', action: 'retry' }] });
	});

	it('shows the error alone when nothing was read yet', async () => {
		const { renderTeam } = await startScript('mrPanel') as { renderTeam: (view: unknown, post: (message: unknown) => void) => HTMLElement };
		const section = renderTeam({ notice: { text: 'The merge request could not be read: timed out', detail: 'timed out', refresh: 'Refresh' } }, () => undefined);
		expect({ banner: section.querySelector('.flow-banner')?.textContent, card: !!section.querySelector('.mr-card') }).toEqual({ banner: 'The merge request could not be read: timed outRefresh', card: false });
	});
});
