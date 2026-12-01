/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentTried, TriedRepo } from '../../src/acp/agents';
import { intoDefault, takeNotes, takenIn } from '../../src/acp/take';
import { commitAll, createWorktree, git, mergeTargetStatus } from '../../src/acp/worktrees';

const repo = (over: Partial<TriedRepo> = {}): TriedRepo => ({ key: '', repository: '/work/shop', worktree: '/copies/shop/fix', base: 'b', tree: 't', back: 'b', files: ['src/cart.ts'], ...over } as TriedRepo);
const tried = (state: AgentTried['state'], repos: readonly TriedRepo[] = [repo()]): AgentTried => ({ state, repos, at: 1 });

describe('take', () => {
	it('tells only what is there, in reading order', () => {
		expect({
			plain: takeNotes({ into: 'feature/login', defaultBranch: 'main', commits: 2, uncommitted: 0, behind: 0, dirty: 0 }),
			everything: takeNotes({ into: 'main', defaultBranch: 'main', commits: undefined, uncommitted: 3, behind: 4, dirty: 1 }),
			uncommittedOnly: takeNotes({ into: 'feature/login', commits: 0, uncommitted: 1, dirty: 0 }),
		}).toEqual({
			plain: [{ kind: 'commits', count: 2 }],
			everything: [{ kind: 'commits', count: undefined }, { kind: 'uncommitted', count: 3 }, { kind: 'moved', count: 4 }, { kind: 'dirty', count: 1 }, { kind: 'default' }],
			uncommittedOnly: [{ kind: 'uncommitted', count: 1 }],
		});
	});

	it('knows a merge into the default branch, and not when the default is unknown', () => {
		expect([intoDefault({ into: 'main', defaultBranch: 'main' }), intoDefault({ into: 'feature/x', defaultBranch: 'main' }), intoDefault({ into: 'main' })]).toEqual([true, false, false]);
	});

	it('counts work as taken once it is the user\'s own uncommitted changes in that repository', () => {
		expect({
			none: takenIn(undefined, '/work/shop'),
			previewing: takenIn(tried('trying'), '/work/shop'),
			taken: takenIn(tried('kept'), '/work/shop'),
			takenThenPreviewingMore: takenIn(tried('trying', [repo({ kept: 'k' })]), '/work/shop/'),
			anotherRepository: takenIn(tried('kept'), '/work/api'),
			onlyTheOtherRepositoryHasTakenWork: takenIn(tried('trying', [repo({ key: 'shop' }), repo({ key: 'api', repository: '/work/api', kept: 'k' })]), '/work/shop'),
		}).toEqual({ none: false, previewing: false, taken: true, takenThenPreviewingMore: true, anotherRepository: false, onlyTheOtherRepositoryHasTakenWork: false });
	});
});

describe('mergeTargetStatus', () => {
	let root: string;
	let shop: string;

	beforeAll(() => {
		Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
	});

	beforeEach(async () => {
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'take-')));
		shop = path.join(root, 'shop');
		await fs.mkdir(path.join(shop, 'src'), { recursive: true });
		await git(shop, ['init', '--quiet', '--initial-branch=main']);
		await fs.writeFile(path.join(shop, 'src', 'cart.ts'), 'export const total = 1;\n');
		await commitAll(shop, 'Initial');
	});

	afterEach(() => fs.rm(root, { recursive: true, force: true }));

	it('counts how far the target moved since the agent started, and the checkout\'s own uncommitted files', async () => {
		const worktree = await createWorktree(shop, 'gemini/fix', '', path.join(root, 'home'));
		const fresh = await mergeTargetStatus(shop, worktree.branch, 'main');
		await fs.writeFile(path.join(shop, 'src', 'tax.ts'), 'export const tax = 1;\n');
		await commitAll(shop, 'Tax');
		await fs.writeFile(path.join(shop, 'src', 'cart.ts'), 'export const total = 2;\n');
		await fs.writeFile(path.join(shop, 'notes.txt'), 'mine\n');
		expect({ fresh, later: await mergeTargetStatus(shop, worktree.branch, 'main'), goneBranch: await mergeTargetStatus(shop, 'no-such-branch', 'main') })
			.toEqual({ fresh: { behind: 0, dirty: 0 }, later: { behind: 1, dirty: 2 }, goneBranch: { behind: undefined, dirty: 2 } });
	});
});
