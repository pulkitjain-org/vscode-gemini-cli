/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentsModel, type AgentTried, type TriedRepo } from '../../src/acp/agents';
import { mergeWouldOverwrite } from '../../src/acp/gitHead';
import { startOf } from '../../src/acp/worktreeApply';
import { copySpent, intoDefault, mergedElsewhere, takeNotes, takenIn } from '../../src/acp/take';
import { branchExists, commitAll, continueFrom, createWorktree, git, mergeBranch, mergeTargetStatus, pathExists, rebuildWorktree, removeWorktree, worktreeStatus } from '../../src/acp/worktrees';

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

describe('finishing an agent', () => {
	it('calls a copy spent only when git counted nothing its target lacks', () => {
		expect([copySpent({ commits: 0, uncommitted: 0 }), copySpent({ commits: 1, uncommitted: 0 }), copySpent({ commits: 0, uncommitted: 2 }), copySpent({ commits: undefined, uncommitted: 0 }), copySpent(undefined)])
			.toEqual([true, false, false, false, false]);
	});

	it('takes a merge made in GitLab as complete only at the very commit the copy is on, with nothing uncommitted', () => {
		expect({
			same: mergedElsewhere('abc', 'abc', 0),
			agentCommittedSince: mergedElsewhere('abc', 'def', 0),
			uncommittedSince: mergedElsewhere('abc', 'abc', 1),
			gitLabGaveNoCommit: mergedElsewhere(undefined, 'abc', 0),
			noTip: mergedElsewhere('abc', undefined, 0),
		}).toEqual({ same: true, agentCommittedSince: false, uncommittedSince: false, gitLabGaveNoCommit: false, noTip: false });
	});

	it('gives an agent that works again a record with nothing taken, kept or archived', () => {
		const model = new AgentsModel();
		const workspace = model.addWorkspace('/work/shop');
		const agent = model.addAgent(workspace.id, 'Login fix', { folder: '/copies/shop/fix', cwd: '/copies/shop/fix/src', branch: 'gemini/fix', base: 'main' });
		model.setTried(agent.id, tried('kept'));
		model.setResolved(agent.id, 'kept');
		model.archive(agent.id);
		model.rebuildCopy(agent.id, { folder: '/copies/shop/fix', cwd: '/copies/shop/fix/src', branch: 'gemini/fix', base: 'feature/login' });
		const after = model.agent(agent.id)!;
		expect({ worktree: after.worktree, tried: after.tried, resolved: after.resolved, archivedAt: after.archivedAt })
			.toEqual({ worktree: { folder: '/copies/shop/fix', cwd: '/copies/shop/fix/src', branch: 'gemini/fix', base: 'feature/login' }, tried: undefined, resolved: undefined, archivedAt: undefined });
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

	it('names the files a merge would overwrite: a fork\'s parent still holding the uncommitted change the fork started from', async () => {
		const home = path.join(root, 'home');
		const parent = await createWorktree(shop, 'gemini/parent', '', home);
		await fs.writeFile(path.join(parent.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		// The fork starts from the parent's branch with the parent's uncommitted change copied in, and adds a file.
		const fork = path.join(home, 'fork');
		await git(shop, ['worktree', 'add', '--quiet', '-b', 'gemini/fork', fork, 'gemini/parent']);
		await fs.writeFile(path.join(fork, 'src', 'cart.ts'), 'export const total = 2;\n');
		await fs.writeFile(path.join(fork, 'src', 'tax.ts'), 'export const tax = 1;\n');
		const uncommittedFork = await mergeWouldOverwrite(parent.folder, 'gemini/fork', fork);
		await commitAll(fork, 'Fork work');
		const committedFork = await mergeWouldOverwrite(parent.folder, 'gemini/fork', fork);
		// An untracked file in the way counts too.
		await fs.writeFile(path.join(parent.folder, 'src', 'tax.ts'), 'mine\n');
		const withUntracked = await mergeWouldOverwrite(parent.folder, 'gemini/fork', fork);
		await fs.rm(path.join(parent.folder, 'src', 'tax.ts'));
		// Git refuses as things are, and merges once the parent's change is a commit, as the fix makes it.
		const refused = await mergeBranch(parent.folder, 'gemini/fork').then(() => 'merged', err => /would be overwritten/.test(String(err)) ? 'refused' : String(err));
		await commitAll(parent.folder, 'Parent work');
		const after = await mergeWouldOverwrite(parent.folder, 'gemini/fork', fork);
		const merged = await mergeBranch(parent.folder, 'gemini/fork');
		expect({ uncommittedFork, committedFork, withUntracked, refused, after, merged, tax: await fs.readFile(path.join(parent.folder, 'src', 'tax.ts'), 'utf8'), left: (await git(parent.folder, ['status', '--porcelain'])).trim() })
			.toEqual({ uncommittedFork: ['src/cart.ts'], committedFork: ['src/cart.ts'], withUntracked: ['src/cart.ts', 'src/tax.ts'], refused: 'refused', after: [], merged: { kind: 'merged' }, tax: 'export const tax = 1;\n', left: '' });
	});

	it('finds nothing to overwrite when the target\'s uncommitted files are not ones the merge touches', async () => {
		const worktree = await createWorktree(shop, 'gemini/fix', '', path.join(root, 'home'));
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await fs.writeFile(path.join(shop, 'notes.txt'), 'mine\n');
		expect(await mergeWouldOverwrite(shop, worktree.branch, worktree.folder)).toEqual([]);
	});

	it('lets an agent kept after a merge carry on from the merged result, so its start is the target and not where its branch began', async () => {
		const worktree = await createWorktree(shop, 'gemini/fix', '', path.join(root, 'home'));
		const began = (await git(shop, ['rev-parse', 'main'])).trim();
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Total');
		await mergeBranch(shop, worktree.branch);
		const before = await startOf(shop, worktree.branch, 'main');
		await continueFrom(worktree, 'main');
		const merged = (await git(shop, ['rev-parse', 'main'])).trim();
		expect({ before: before === began, after: await startOf(shop, worktree.branch, 'main') === merged, tip: (await git(worktree.folder, ['rev-parse', 'HEAD'])).trim() === merged, status: await worktreeStatus(worktree, 'main') })
			.toEqual({ before: true, after: true, tip: true, status: { uncommitted: 0, commits: 0 } });
	});

	it('removes a merged agent\'s copy and branch, and starts a new copy on the same branch name from where the work now is', async () => {
		const home = path.join(root, 'home');
		const worktree = await createWorktree(shop, 'gemini/fix', 'src', home);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Total');
		await mergeBranch(shop, worktree.branch);
		const spent = copySpent(await worktreeStatus(worktree, 'main'));
		await removeWorktree(shop, worktree, true, home);
		const gone = { folder: await pathExists(worktree.folder), branch: await branchExists(shop, worktree.branch) };
		const rebuilt = await rebuildWorktree(shop, worktree);
		expect({
			spent, gone, rebuilt,
			// The new copy has the merged work, and its branch has nothing main lacks.
			total: await fs.readFile(path.join(rebuilt.folder, 'src', 'cart.ts'), 'utf8'),
			status: await worktreeStatus(rebuilt, 'main'),
			// A second copy under the same name is refused: the branch exists again.
			again: await rebuildWorktree(shop, worktree).then(() => 'made', () => 'refused'),
		}).toEqual({
			spent: true, gone: { folder: false, branch: false }, rebuilt: { ...worktree, base: 'main' },
			total: 'export const total = 2;\n', status: { uncommitted: 0, commits: 0 }, again: 'refused',
		});
	});
});
