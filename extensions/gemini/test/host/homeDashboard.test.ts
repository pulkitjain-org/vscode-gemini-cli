/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import type { DailyTokens } from '../../src/acp/dailyTokens';
import type { GitLabMr } from '../../src/acp/gitlab';
import { buildDashboard, type DashboardInput } from '../../src/host/homeDashboard';

/** Home's Gemini card for a window with no team tools, with the day's tokens as given. */
function geminiRows(tokens?: DailyTokens, usage?: DashboardInput['usage']): string[] {
	const dashboard = buildDashboard({
		now: new Date(2026, 10, 25, 15), connected: new Set(), state: () => ({ kind: 'off' }), data: {}, agents: [],
		versions: { app: '1.9.0', cli: '0.71.1' }, signedIn: true, projectsOn: false, refreshing: false, hideUnconnected: false,
		...tokens ? { tokens } : {}, ...usage ? { usage } : {},
	});
	return dashboard.cards.find(card => card.id === 'gemini')!.rows.map(row => row.title);
}

describe('Home\'s Gemini card', () => {
	it('shows what the CLI\'s chat files say it used today, under the day\'s share of requests', () => {
		expect(geminiRows({ requests: 1_240, input: 3_140_000, cached: 2_400_000, output: 45_600 }, [{ model: 'gemini-3.8-flash', used: 0.42 }])).toEqual([
			'Today: 42% of daily requests',
			'Today on this Mac: 1,240 requests, 3.1M tokens in (2.4M from cache), 45.6K out',
			'GeminiCode 1.9.0 · CLI 0.71.1',
		]);
	});

	it('leaves the cache out when nothing came from it, and the row out before the first request or reading', () => {
		expect([geminiRows({ requests: 3, input: 9_000, cached: 0, output: 120 }), geminiRows({ requests: 0, input: 0, cached: 0, output: 0 }), geminiRows()]).toEqual([
			['Today on this Mac: 3 requests, 9K tokens in, 120 out', 'GeminiCode 1.9.0 · CLI 0.71.1'],
			['GeminiCode 1.9.0 · CLI 0.71.1'],
			['GeminiCode 1.9.0 · CLI 0.71.1'],
		]);
	});
});

describe('Home\'s agents', () => {
	it('lists an agent that waits for the quota\'s reset as waiting until then, though it is idle and changed nothing', () => {
		const agent = (id: string, more: object) => ({ id, title: id, folder: '/w', state: 'idle' as const, status: '', updatedAt: new Date(2026, 10, 25, 14).getTime(), ...more });
		const dashboard = buildDashboard({
			now: new Date(2026, 10, 25, 15), connected: new Set(), state: () => ({ kind: 'off' }), data: {},
			agents: [agent('Waits', { resumesAt: new Date(2026, 10, 25, 20, 39).getTime() }), agent('Quiet', {})],
			versions: { app: '2.0.0', cli: '0.74.1' }, signedIn: true, projectsOn: false, refreshing: false, hideUnconnected: false,
		});
		// The quiet one is under Earlier, in the full list only.
		const card = dashboard.cards.find(each => each.id === 'agents');
		expect([card?.rows.map(row => [row.title, row.pill?.text, row.pill?.tone]), card?.total]).toEqual([[['Waits', 'Waiting for quota until 8:39 PM', 'info']], 2]);
	});
});

describe('Home\'s Unfinished card', () => {
	it('lists a Run that was cut off, with Resume, in a window with no team tools', () => {
		const dashboard = buildDashboard({
			now: new Date(2026, 10, 25, 15), connected: new Set(), state: () => ({ kind: 'off' }), data: {}, agents: [],
			versions: { app: '1.9.0', cli: '0.71.1' }, signedIn: true, projectsOn: false, refreshing: false, hideUnconnected: false,
			unfinished: { flows: [], intents: [], runs: [{ id: 'a1', title: 'ACME-1 Gift message', step: 'verify' }, { id: 'a2', title: 'ACME-2 Refunds', step: 'review' }] },
		});
		expect(dashboard.cards.find(card => card.id === 'unfinished')?.rows.map(row => [row.title, row.detail, row.button?.label, row.button?.action])).toEqual([
			['ACME-1 Gift message', 'A Run, cut off while its checks ran', 'Resume', { kind: 'command', command: 'gemini.agents.resumeRun', args: ['a1'] }],
			['ACME-2 Refunds', 'A Run, cut off while a second agent read its changes', 'Resume', { kind: 'command', command: 'gemini.agents.resumeRun', args: ['a2'] }],
		]);
	});
});

describe('Home\'s own merge requests', () => {
	it('offers Address Comments with the count of open threads, beside Fix when the pipeline failed too', () => {
		const mr = (iid: number, extra: Partial<GitLabMr>): GitLabMr => ({
			projectId: 1, project: 'shop/api', iid, title: `MR ${iid}`, author: 'me', sourceBranch: 'f', targetBranch: 'main', draft: false,
			url: `https://gitlab.example.com/shop/api/-/merge_requests/${iid}`, updatedAt: '', reviewers: [], description: '', state: 'opened', ...extra,
		});
		const dashboard = buildDashboard({
			now: new Date(2026, 11, 3, 15), connected: new Set(['gitlab']), state: () => ({ kind: 'on', account: 'me' }), agents: [],
			versions: { app: '2.0.0', cli: '0.71.1' }, signedIn: true, projectsOn: false, refreshing: false, hideUnconnected: false,
			data: {
				reviews: { data: [], at: 1 },
				mine: {
					at: 1, data: [
						mr(1, { unresolved: true, unresolvedThreads: 3 }),
						mr(2, { unresolved: true, unresolvedThreads: 1, pipeline: { id: 7, status: 'failed' } }),
						mr(3, { unresolved: true }),
						mr(4, { unresolved: true, draft: true }),
					],
				},
			},
		} as unknown as DashboardInput);
		const rows = dashboard.cards.find(card => card.id === 'mergeRequests')!.rows;
		expect(rows.map(row => ({ pill: row.pill?.text, button: row.button?.label, command: row.button?.action.kind === 'command' ? row.button.action.command : undefined, detail: row.detail, menu: row.menu?.map(item => item.label) }))).toEqual([
			{ pill: '3 unresolved', button: 'Address Comments', command: 'gemini.team.addressComments', detail: undefined, menu: undefined },
			{ pill: 'Pipeline failed', button: 'Fix', command: 'gemini.team.fixMergeRequest', detail: '1 unresolved', menu: ['Address Comments'] },
			{ pill: 'Unresolved threads', button: 'Address Comments', command: 'gemini.team.addressComments', detail: undefined, menu: undefined },
			// A draft's threads wait for its author.
			{ pill: undefined, button: undefined, command: undefined, detail: undefined, menu: undefined },
		]);
	});
});

describe('Home\'s Lessons card', () => {
	const base = {
		now: new Date(2026, 10, 25, 15), connected: new Set<never>(), state: () => ({ kind: 'off' as const }), data: {}, agents: [],
		versions: { app: '2.0.0', cli: '0.74.1' }, signedIn: true, projectsOn: false, refreshing: false, hideUnconnected: false,
	};

	it('lists what recurred, five rows at most, and is absent while nothing has', () => {
		const rows = Array.from({ length: 6 }, (_, i) => ({ title: `Lesson ${i}`, detail: 'Failed in Verify 3 times' }));
		const card = buildDashboard({ ...base, lessons: rows }).cards.find(each => each.id === 'lessons');
		expect([card?.title, card?.rows.map(row => row.title), card?.total, buildDashboard(base).cards.some(each => each.id === 'lessons'), buildDashboard({ ...base, lessons: [] }).cards.some(each => each.id === 'lessons')]).toEqual([
			'Lessons', ['Lesson 0', 'Lesson 1', 'Lesson 2', 'Lesson 3', 'Lesson 4'], 6, false, false,
		]);
	});
});
