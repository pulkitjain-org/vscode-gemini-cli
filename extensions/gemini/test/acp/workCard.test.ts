/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import type { AgentTried, TriedRepo } from '../../src/acp/agents';
import { discardOffer, forkCard } from '../../src/acp/workCard';

const repo: TriedRepo = { key: '', repository: '/work/shop', worktree: '/threads/fix', base: 'base', start: 'c0', tree: 'tree', files: ['src/cart.ts', 'src/tax.ts'] };

describe('workCard', () => {
	it('offers discarded work as the main button, or from the menu once later turns replaced it', () => {
		const saved = { key: '', folder: '/threads/fix', commit: 'c1', head: 'c0', reset: 'r' };
		expect([discardOffer(undefined), discardOffer([saved]), discardOffer([saved, { ...saved, key: 'api', superseded: true }])]).toEqual([undefined, 'restore', 'menu']);
	});

	it('gives a fork\'s card its work to take while it has some, and none once the work was kept or merged or lives in its parent\'s folder', () => {
		const worktree = { folder: '/threads/fork', cwd: '/threads/fork', branch: 'gemini/fork', base: 'main' };
		const fork = { title: 'Refund UI', createdAt: 5, worktree, changes: { files: 2, added: 9, removed: 1 } };
		const at = { state: 'done', tryChoice: 'try', mergeRequests: false, guideSeen: true } as const;
		const trying: AgentTried = { state: 'trying', repos: [{ ...repo, conflicts: ['src/cart.ts'] }], at: 1, updates: 2 };
		expect([
			forkCard(fork, at),
			forkCard({ ...fork, tried: trying }, { ...at, state: 'working', detail: 'Editing cart.ts', edits: ['src/tax.ts'], guideSeen: false, into: 'main', mergeRequests: true, tryChoice: 'mr' }),
			forkCard({ ...fork, tried: { ...trying, state: 'kept' }, resolved: { kind: 'kept', at: 9 } }, at),
			forkCard({ ...fork, resolved: { kind: 'merged', at: 9 } }, { ...at, tryChoice: 'merge', into: 'main' }),
			forkCard({ ...fork, discarded: [{ key: '', folder: '/threads/fork', commit: 'c1', head: 'c0', reset: 'r' }] }, at),
			forkCard({ ...fork, worktree: undefined }, { ...at, state: 'waiting', detail: 'Run tests' }),
		]).toEqual([
			{ title: 'Refund UI', state: 'done', startedAt: 5, changes: { files: 2, added: 9, removed: 1 } },
			{ title: 'Refund UI', state: 'working', detail: 'Editing cart.ts', startedAt: 5, changes: { files: 2, added: 9, removed: 1 }, tried: { state: 'trying', files: 2, updates: 2, conflicts: ['src/cart.ts'], edits: ['src/tax.ts'] }, guide: true, tryChoice: 'mr', into: 'main', mergeRequests: true },
			{ title: 'Refund UI', state: 'done', startedAt: 5, tried: { state: 'kept', files: 2, updates: 2, conflicts: ['src/cart.ts'] } },
			{ title: 'Refund UI', state: 'done', startedAt: 5, merged: true, tryChoice: 'merge', into: 'main' },
			{ title: 'Refund UI', state: 'done', startedAt: 5, changes: { files: 2, added: 9, removed: 1 }, discarded: true },
			{ title: 'Refund UI', state: 'waiting', detail: 'Run tests', startedAt: 5 },
		]);
	});
});
