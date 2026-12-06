/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { copiesKey, copyOwner, firstHandEdit, idleCopy, workingIn } from '../../src/acp/agentCopies';

const copy = (name: string, branch: string) => ({ folder: `/home/.geminicode/worktrees/shop/${name}`, cwd: `/home/.geminicode/worktrees/shop/${name}`, branch, base: 'main' });
const fix = { id: 'a', title: 'Fix total', worktree: copy('fix', 'gemini/fix') };
const fixes = { id: 'b', title: 'Fix totals', worktree: copy('fix-2', 'gemini/fix-2') };
const thread = {
	id: 't', title: 'Refunds', worktree: { ...copy('refunds', 'gemini/refunds'), folder: '/home/.geminicode/threads/p/refunds' },
	repos: [{ key: 'api', repository: '/work/api', folder: '/home/.geminicode/threads/p/refunds/api', cwd: '/home/.geminicode/threads/p/refunds/api', branch: 'gemini/refunds-api', base: 'main' }],
};
const plain = { id: 'p', title: 'In the folder' };

describe('agentCopies', () => {
	it('names the agent and branch of the copy a file is in, and nobody for a file anywhere else', () => {
		const agents = [plain, fix, fixes, thread];
		expect([
			copyOwner('/home/.geminicode/worktrees/shop/fix/src/cart.ts', agents),
			copyOwner('/home/.geminicode/worktrees/shop/fix', agents),
			copyOwner('/home/.geminicode/worktrees/shop/fix-2/src/cart.ts', agents),
			copyOwner('/home/.geminicode/threads/p/refunds/api/main.go', agents),
			copyOwner('/home/.geminicode/threads/p/refunds/notes.md', agents),
			copyOwner('/work/shop/src/cart.ts', agents),
			copyOwner('/home/.geminicode/worktrees/shop/gone/src/cart.ts', agents),
			// A file whose name starts with two dots is in the copy; only `..` itself climbs out of it.
			copyOwner('/home/.geminicode/worktrees/shop/fix/..cache/x', agents),
			copyOwner('/home/.geminicode/worktrees/shop/fix/../other', agents),
		]).toEqual([
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			{ id: 'b', title: 'Fix totals', branch: 'gemini/fix-2' },
			{ id: 't', title: 'Refunds', branch: 'gemini/refunds-api' },
			{ id: 't', title: 'Refunds', branch: 'gemini/refunds' },
			undefined,
			undefined,
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			undefined,
		]);
	});

	it('changes its key when a copy is added, renamed or moved to another branch, and not for an agent without one', () => {
		const key = copiesKey([fix]);
		expect([
			copiesKey([plain, fix]) === key,
			copiesKey([{ ...fix, title: 'Fix the total' }]) === key,
			copiesKey([{ ...fix, worktree: copy('fix', 'gemini/other') }]) === key,
			copiesKey([fix, fixes]) === key,
		]).toEqual([true, false, false, false]);
	});

	it('tells of a hand edit once for each agent, and never for the user\'s own folder', () => {
		const told = new Set<string>();
		expect([
			firstHandEdit('/work/shop/src/total.ts', [fix, fixes], told),
			firstHandEdit(`${fix.worktree.folder}/src/total.ts`, [fix, fixes], told),
			firstHandEdit(`${fix.worktree.folder}/src/cart.ts`, [fix, fixes], told),
			firstHandEdit(`${fixes.worktree.folder}/src/total.ts`, [fix, fixes], told),
		]).toEqual([
			undefined,
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			undefined,
			{ id: 'b', title: 'Fix totals', branch: 'gemini/fix-2' },
		]);
	});

	it('finds an agent at work in the folder itself, not one in a copy, archived, idle or elsewhere', () => {
		const agents = [
			{ id: 'copy', title: 'In a copy', workspaceId: 'shop', worktree: fix.worktree },
			{ id: 'old', title: 'Archived', workspaceId: 'shop', archivedAt: 1 },
			{ id: 'idle', title: 'Idle', workspaceId: 'shop' },
			{ id: 'other', title: 'Elsewhere', workspaceId: 'api' },
			{ id: 'busy', title: 'Refactor cart', workspaceId: 'shop' },
		];
		const folderOf = (id: string) => `/work/${id}`;
		const busy = (id: string) => id !== 'idle';
		expect([
			workingIn('/work/shop', agents, folderOf, busy),
			workingIn('/work/shop', agents, folderOf, () => false),
			workingIn('/work/docs', agents, folderOf, busy),
		]).toEqual(['Refactor cart', undefined, undefined]);
	});

	it('counts a copy as idle only with untaken work, unused for the days set', () => {
		const day = 86_400_000;
		const now = 100 * day;
		const old = { worktree: fix.worktree, changes: { files: 2, added: 3, removed: 1 }, updatedAt: now - 8 * day };
		expect([
			idleCopy(old, now, 7),
			idleCopy({ ...old, updatedAt: now - 6 * day }, now, 7),
			idleCopy({ ...old, keptIdleAt: now - day }, now, 7),
			idleCopy({ ...old, keptIdleAt: now - 7 * day }, now, 7),
			idleCopy({ ...old, changes: undefined }, now, 7),
			idleCopy({ ...old, worktree: undefined }, now, 7),
			idleCopy({ ...old, resolved: { kind: 'merged' as const, at: now } }, now, 7),
			idleCopy({ ...old, project: { role: 'thread' as const, coordinator: 'c', byCoordinator: true } }, now, 7),
			// A review checkout is GeminiCode's own; an agent on a branch the user named review/... is an agent like any other.
			idleCopy({ ...old, worktree: { ...copy('mr-12', 'review/mr-12'), folder: '/home/.geminicode/reviews/shop/mr-12' } }, now, 7, '/home'),
			idleCopy({ ...old, worktree: copy('mr-12', 'review/mr-12') }, now, 7, '/home'),
			idleCopy(old, now, 0),
		]).toEqual([true, false, false, true, false, false, false, false, false, true, false]);
	});
});
