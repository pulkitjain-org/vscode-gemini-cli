/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { copiesKey, copyOwner } from '../../src/acp/agentCopies';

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
		]).toEqual([
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			{ id: 'a', title: 'Fix total', branch: 'gemini/fix' },
			{ id: 'b', title: 'Fix totals', branch: 'gemini/fix-2' },
			{ id: 't', title: 'Refunds', branch: 'gemini/refunds-api' },
			{ id: 't', title: 'Refunds', branch: 'gemini/refunds' },
			undefined,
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
});
