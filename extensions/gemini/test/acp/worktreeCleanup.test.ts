/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRecord } from '../../src/acp/agents';
import { checkoutForChecks } from '../../src/acp/checksBranch';
import { clearBusy, markBusy } from '../../src/acp/copyBusy';
import { cleanupPlan, runCleanup } from '../../src/acp/storageUsage';
import { cleanupWorktrees, rememberLeftover, retryLeftovers } from '../../src/acp/worktreeCleanup';
import { allReviewsHome, allThreadsHome, type AgentWorktree, commitAll, createWorktree, createWorktreeAt, git, mergeBranch, pathExists, removeWorktree } from '../../src/acp/worktrees';
import { templateRepo } from '../helpers';

let root: string;
let repo: string;
let home: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

// The repository every test starts from, made once and copied for each.
const shop = templateRepo(async folder => {
	await git(folder, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(folder, 'cart.ts'), 'export const total = 1;\n');
	await commitAll(folder, 'Initial');
});

beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-cleanup-')));
	repo = path.join(root, 'shop');
	home = path.join(root, 'home');
	await shop(repo);
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

function record(id: string, fields: Partial<AgentRecord>): AgentRecord {
	return { id, workspaceId: 'w', title: id, createdAt: 1, updatedAt: 1, ...fields };
}

describe('the worktrees Clean Up may offer', () => {
	it('never offers a worktree whose commits git cannot count', async () => {
		const gone = await createWorktree(repo, 'gemini/gone', '', home);
		await fs.writeFile(path.join(gone.folder, 'a.ts'), 'a\n');
		await commitAll(gone.folder, 'A');
		// Its branch's ref was removed by hand: nothing says whether its commit is anywhere else.
		await git(repo, ['update-ref', '-d', 'refs/heads/gemini/gone']);
		const records = [record('gone', { worktree: gone, project: { role: 'thread', coordinator: 'c', byCoordinator: false, resolved: true } })];
		const candidates = await cleanupWorktrees({ records, repositoryOf: async () => repo, running: () => false, reviewing: () => false }, home);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(['gone']), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		expect({ status: candidates.map(each => each.status), offered: plan.filter(item => item.area === 'worktrees') }).toEqual({ status: [undefined], offered: [] });
	});

	it('offers the copy of a plain agent whose work was merged or taken, and never one that still holds work or was neither', async () => {
		const merged = await createWorktree(repo, 'gemini/merged-agent', '', home);
		await fs.writeFile(path.join(merged.folder, 'a.ts'), 'a\n');
		await commitAll(merged.folder, 'A');
		await mergeBranch(repo, merged.branch);
		// Merged, kept, and worked in again since.
		const since = await createWorktree(repo, 'gemini/merged-then-more', '', home);
		await fs.writeFile(path.join(since.folder, 'b.ts'), 'b\n');
		// Never taken: an agent still at work, however clean its copy.
		const open = await createWorktree(repo, 'gemini/open', '', home);
		const records = [
			record('merged', { worktree: merged, resolved: { kind: 'merged', at: 1 } }),
			record('since', { worktree: since, resolved: { kind: 'merged', at: 1 } }),
			record('open', { worktree: open }),
		];
		const candidates = await cleanupWorktrees({ records, repositoryOf: async () => repo, running: () => false, reviewing: () => false }, home);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(['merged', 'since', 'open']), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		expect({ considered: candidates.map(each => [each.agent, each.kind, each.status]), offered: plan.filter(item => item.area === 'worktrees').map(item => [item.agent, item.reason]) }).toEqual({
			considered: [['merged', 'merged', { uncommitted: 0, commits: 0 }], ['since', 'merged', { uncommitted: 1, commits: 0 }]],
			offered: [['merged', 'mergedWorktree']],
		});
	});

	it('offers a copy GitLab merged at the commit it is on, though the local target lacks the merge, and a thread whose work was taken', async () => {
		// Squash-merged or not pulled yet: main here never gets the branch's commit.
		const squashed = await createWorktree(repo, 'gemini/squashed', '', home);
		await fs.writeFile(path.join(squashed.folder, 'a.ts'), 'a\n');
		await commitAll(squashed.folder, 'A');
		const sha = (await git(squashed.folder, ['rev-parse', 'HEAD'])).trim();
		// Worked in again after GitLab merged it: the copy is past the merged commit.
		const moved = await createWorktree(repo, 'gemini/moved', '', home);
		await fs.writeFile(path.join(moved.folder, 'b.ts'), 'b\n');
		await commitAll(moved.folder, 'B');
		const movedSha = (await git(moved.folder, ['rev-parse', 'HEAD'])).trim();
		await fs.writeFile(path.join(moved.folder, 'c.ts'), 'c\n');
		await commitAll(moved.folder, 'C');
		// A thread whose work was taken into the user's checkout, never merged.
		const taken = await createWorktree(repo, 'gemini/taken', '', home);
		await fs.writeFile(path.join(taken.folder, 'd.ts'), 'd\n');
		await commitAll(taken.folder, 'D');
		const kept = { state: 'kept' as const, repos: [], at: 1 };
		const thread = { role: 'thread' as const, coordinator: 'c', byCoordinator: false, resolved: true };
		const records = [
			record('squashed', { worktree: squashed, resolved: { kind: 'merged', at: 1, sha } }),
			record('moved', { worktree: moved, resolved: { kind: 'merged', at: 1, sha: movedSha } }),
			record('taken', { worktree: taken, project: thread, tried: kept }),
			record('taken-more', { worktree: { ...taken, folder: taken.folder }, project: thread, tried: kept }),
		];
		const agents = { records, repositoryOf: async () => repo, running: () => false, reviewing: () => false, keptClean: async (each: AgentRecord) => each.id === 'taken' };
		const candidates = await cleanupWorktrees(agents, home);
		// Taken work says so, for Clean Up's list.
		expect(candidates.map(each => [each.agent, each.status, !!each.taken])).toEqual([
			['squashed', { uncommitted: 0, commits: 0 }, false],
			['moved', { uncommitted: 0, commits: 2 }, false],
			['taken', { uncommitted: 0, commits: 0 }, true],
			['taken-more', { uncommitted: 0, commits: 1 }, true],
		]);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(records.map(each => each.id)), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		expect(plan.filter(item => item.area === 'worktrees').map(item => [item.agent, !!item.taken])).toEqual([['squashed', false], ['taken', true]]);
	});

	it.skipIf(process.platform === 'win32')('reads each copy\'s changes from git once', async () => {
		const merged = await createWorktree(repo, 'gemini/merged', '', home);
		await mergeBranch(repo, merged.branch);
		const removed = await createWorktree(repo, 'gemini/removed', '', home);
		const records = [record('merged', { worktree: merged, resolved: { kind: 'merged', at: 1 } })];
		// A git that notes each `status` it is asked for, then runs the real one.
		const bin = path.join(root, 'bin');
		const log = path.join(root, 'status.log');
		await fs.mkdir(bin);
		await fs.writeFile(path.join(bin, 'git'), `#!/bin/sh\ncase "$1" in status) pwd >> '${log}';; esac\nexec '${execFileSync('which', ['git'], { encoding: 'utf8' }).trim()}' "$@"\n`, { mode: 0o755 });
		const before = process.env.PATH;
		process.env.PATH = `${bin}${path.delimiter}${before}`;
		try {
			const candidates = await cleanupWorktrees({ records, repositoryOf: async () => repo, running: () => false, reviewing: () => false }, home);
			const asked = (await fs.readFile(log, 'utf8')).trim().split('\n').map(folder => path.basename(folder)).sort();
			expect({ listed: candidates.map(each => [each.kind, !!each.seen]), asked }).toEqual({
				listed: [['merged', true], ['removed', true]],
				asked: [path.basename(merged.folder), path.basename(removed.folder)].sort(),
			});
		} finally {
			process.env.PATH = before;
		}
	});

	it('offers merged threads\', ended reviews\' and removed agents\' worktrees only when nothing would be lost', async () => {
		const merged = await createWorktree(repo, 'gemini/merged', '', home);
		await fs.writeFile(path.join(merged.folder, 'a.ts'), 'a\n');
		await commitAll(merged.folder, 'A');
		await mergeBranch(repo, merged.branch);
		const unmerged = await createWorktree(repo, 'gemini/unmerged', '', home);
		await fs.writeFile(path.join(unmerged.folder, 'b.ts'), 'b\n');
		await commitAll(unmerged.folder, 'B');
		// An agent of the user's on a branch they named review/...: an agent like any other, never a throw-away review checkout.
		const review = await createWorktree(repo, 'review/482-rate-limit', '', home);
		await fs.writeFile(path.join(review.folder, 'mine.ts'), 'mine\n');
		await commitAll(review.folder, 'Mine');
		const reviewing = await createWorktree(repo, 'review/483-other', '', home);
		// Review checkouts made since they moved to ~/.geminicode/reviews: one with its reviewer, one without.
		const inReviews = async (branch: string): Promise<AgentWorktree> => {
			const folder = path.join(allReviewsHome(home), 'shop', branch.split('/').pop()!);
			await fs.mkdir(path.dirname(folder), { recursive: true });
			await git(repo, ['worktree', 'add', '--quiet', '-b', branch, folder]);
			return { folder, cwd: folder, branch, base: 'main' };
		};
		const newReview = await inReviews('review/484-new');
		await inReviews('review/485-left');
		const running = await createWorktree(repo, 'gemini/running', '', home);
		await createWorktree(repo, 'gemini/removed-clean', '', home);
		const removedAhead = await createWorktree(repo, 'gemini/removed-ahead', '', home);
		await fs.writeFile(path.join(removedAhead.folder, 'c.ts'), 'c\n');
		await commitAll(removedAhead.folder, 'C');
		const removedDirty = await createWorktree(repo, 'gemini/removed-dirty', '', home);
		await fs.writeFile(path.join(removedDirty.folder, 'cart.ts'), 'changed\n');
		const thread = (id: string, worktree: typeof merged) => record(id, { worktree, project: { role: 'thread', coordinator: 'c', byCoordinator: false, resolved: true } });
		const records = [
			thread('merged', merged), thread('unmerged', unmerged), thread('running', running),
			record('reviewer', { worktree: review }), record('reviewing', { worktree: reviewing }), record('newReviewer', { worktree: newReview }),
		];
		const candidates = await cleanupWorktrees({
			records,
			repositoryOf: async () => repo,
			running: id => id === 'running',
			reviewing: id => id === 'reviewing',
		}, home);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(records.map(each => each.id)), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		expect({
			candidates: candidates.map(each => [each.kind, path.basename(each.worktree.folder), each.status]).sort(),
			offered: plan.filter(item => item.area === 'worktrees').map(item => [item.reason, path.basename(item.path)]).sort(),
		}).toEqual({
			candidates: [
				['merged', 'merged', { uncommitted: 0, commits: 0 }],
				['merged', 'unmerged', { uncommitted: 0, commits: 1 }],
				['removed', '485-left', { uncommitted: 0, commits: 0 }],
				['removed', 'removed-ahead', { uncommitted: 0, commits: 1 }],
				['removed', 'removed-clean', { uncommitted: 0, commits: 0 }],
				['removed', 'removed-dirty', { uncommitted: 1, commits: 0 }],
				['review', '484-new', { uncommitted: 0, commits: 0 }],
			],
			offered: [
				['mergedWorktree', 'merged'],
				['removedWorktree', '485-left'],
				['removedWorktree', 'removed-clean'],
				['reviewWorktree', '484-new'],
			],
		});
	});
});

describe('what Run Checks on a Branch and other windows leave', () => {
	it('offers a checks checkout no page has any more, keeps its branch, and never one an agent took over or one another window works in', async () => {
		await git(repo, ['branch', 'feature/pay']);
		await git(repo, ['branch', 'feature/old']);
		const left = await checkoutForChecks(repo, 'origin', 'feature/pay', home);
		await fs.writeFile(path.join(left.cwd, 'report.json'), '{}');
		// From before checkouts were detached: on its branch, with a file of someone's in it.
		const before = path.join(path.dirname(left.cwd), 'old');
		await git(repo, ['worktree', 'add', '--quiet', before, 'feature/old']);
		await fs.writeFile(path.join(before, 'note.txt'), 'mine\n');
		// Fix put an agent in this one: it is the agent's now.
		const fixed = await checkoutForChecks(repo, 'origin', 'feature/pay', home);
		const agents = { records: [record('fixer', { worktree: fixed.worktree! })], repositoryOf: async () => repo, running: () => false, reviewing: () => false };
		const candidates = await cleanupWorktrees(agents, home);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(['fixer']), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		expect(plan.filter(item => item.area === 'worktrees').map(item => ({ path: item.path, reason: item.reason, seen: typeof item.seen }))).toEqual([{ path: left.cwd, reason: 'checksWorktree', seen: 'string' }]);

		// Another window's agent starts a turn in a merged copy: it is not offered while that runs.
		const merged = await createWorktree(repo, 'gemini/merged', '', home);
		const thread = record('merged', { worktree: merged, project: { role: 'thread', coordinator: 'c', byCoordinator: false, resolved: true } });
		const offered = async () => (await cleanupWorktrees({ ...agents, records: [thread] }, home)).filter(each => each.agent === 'merged').length;
		expect(await offered()).toBe(1);
		await markBusy(merged.folder, home, process.ppid);
		expect(await offered()).toBe(0);
		await clearBusy(merged.folder, home, process.ppid);
		expect(await offered()).toBe(1);
	});
});

describe('folders a removal left behind', () => {
	/** A folder as git leaves it when something still wrote there: files, and no checkout. */
	async function halfRemoved(folder: string): Promise<string> {
		await fs.mkdir(path.join(folder, 'node_modules'), { recursive: true });
		await fs.writeFile(path.join(folder, 'node_modules', 'index.js'), 'x'.repeat(100));
		return folder;
	}

	it('are offered by Clean Up, with the worktrees of threads no agent has any more, and never a checkout its repository forgot', async () => {
		const single = await halfRemoved(path.join(home, '.geminicode', 'worktrees', 'shop', 'half'));
		const thread = await halfRemoved(path.join(allThreadsHome(home), 'project', 'half-thread'));
		// A thread in two repositories whose agent is gone: its worktree is whole, with nothing of its own.
		const whole = await createWorktreeAt(repo, 'gemini/whole', path.join(allThreadsHome(home), 'project', 'whole', 'shop'));
		// Its repository forgot it, but its files and its .git are there: it may hold work.
		const forgotten = await createWorktree(repo, 'gemini/forgotten', '', home);
		await fs.writeFile(path.join(forgotten.folder, 'work.ts'), 'work\n');
		await fs.rm(path.join(repo, '.git', 'worktrees', path.basename(forgotten.folder)), { recursive: true });
		// An agent's own folders are never offered, whatever they hold.
		const owned = await halfRemoved(path.join(allThreadsHome(home), 'project', 'owned'));
		const records = [record('owner', { worktree: { folder: owned, cwd: owned, branch: 'gemini/owned', base: 'main' } })];
		const candidates = await cleanupWorktrees({ records, repositoryOf: async () => repo, running: () => false, reviewing: () => false }, home);
		const plan = await cleanupPlan({ globalStorage: path.join(root, 'global'), agents: new Set(['owner']), merged: new Set(), keepLogsDays: 90, now: new Date(), running: () => true, worktrees: candidates });
		const offered = plan.filter(item => item.area === 'worktrees');
		const failed = await runCleanup(offered, (repository, worktree) => removeWorktree(repository, worktree, false, home));
		expect({
			offered: offered.map(item => [item.reason, path.relative(home, item.path), !!item.worktree]).sort(),
			failed,
			left: await Promise.all([single, thread, whole.folder, forgotten.folder, owned].map(pathExists)),
		}).toEqual({
			offered: [
				['leftoverFolder', path.join('.geminicode', 'threads', 'project', 'half-thread'), false],
				['leftoverFolder', path.join('.geminicode', 'worktrees', 'shop', 'half'), false],
				['removedWorktree', path.join('.geminicode', 'threads', 'project', 'whole', 'shop'), true],
			],
			failed: [],
			left: [false, false, false, true, true],
		});
	});

	it('are remembered and deleted at the next start, unless an agent has the folder again or it holds a checkout', async () => {
		const file = path.join(root, 'global', 'leftover-folders.json');
		const gone = await halfRemoved(path.join(home, '.geminicode', 'worktrees', 'shop', 'gone'));
		const taken = await halfRemoved(path.join(home, '.geminicode', 'worktrees', 'shop', 'taken'));
		const checkout = await createWorktree(repo, 'gemini/again', '', home);
		const outside = await halfRemoved(path.join(root, 'elsewhere'));
		for (const folder of [gone, gone, taken, checkout.folder, outside, path.join(home, '.geminicode', 'worktrees', 'shop', 'never-there')]) {
			await rememberLeftover(file, folder);
		}
		const listed = JSON.parse(await fs.readFile(file, 'utf8'));
		const still = await retryLeftovers(file, [taken], home);
		expect({
			listed: listed.length,
			still,
			left: await Promise.all([gone, taken, checkout.folder, outside].map(pathExists)),
			file: await pathExists(file),
			again: await retryLeftovers(file, [], home),
		}).toEqual({ listed: 5, still: [], left: [false, true, true, true], file: false, again: [] });
	});
});
