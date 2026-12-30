/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAgentFolder, branchesInAgentCopies, branchExists, commitAll, createWorktree, createWorktreeFrom, currentBranch, folderInRepository, forgetApprovedTests, forgetMissingWorktree, folderSize, freeFolder, git, inBatches, mainRepository, mergeBranch, mergeRefusal, pathExists, removeWorktree, repositoryRoot, restoreWorktree, sharedWorktreesHome, uncommittedCount, unfinishedOperation, worktreesHome, worktreeStatus } from '../../src/acp/worktrees';
import { templateRepo } from '../helpers';

let root: string;
let repo: string;
let home: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

// The repository every test starts from, made once and copied for each.
const shop = templateRepo(async folder => {
	await fs.mkdir(path.join(folder, 'src'), { recursive: true });
	await git(folder, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(folder, 'src', 'cart.ts'), 'export const total = 1;\n');
	await commitAll(folder, 'Initial');
});

beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'worktrees-')));
	repo = path.join(root, 'shop');
	home = path.join(root, 'home');
	await shop(repo);
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe('worktrees', () => {
	it('commits on an agent\'s behalf without running the checkout\'s hooks', async () => {
		const hooks = path.join(repo, 'hooks');
		await fs.mkdir(hooks);
		await fs.writeFile(path.join(hooks, 'pre-commit'), `#!/bin/sh\ntouch "${path.join(root, 'hook-ran')}"\nexit 1\n`, { mode: 0o755 });
		await fs.writeFile(path.join(hooks, 'post-commit'), `#!/bin/sh\ntouch "${path.join(root, 'hook-ran')}"\n`, { mode: 0o755 });
		await git(repo, ['config', 'core.hooksPath', 'hooks']);
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(repo, 'Total');
		expect({ ran: await pathExists(path.join(root, 'hook-ran')), subject: (await git(repo, ['log', '-1', '--format=%s'])).trim() }).toEqual({ ran: false, subject: 'Total' });
	});

	it('makes a branch in its own folder outside the repository', async () => {
		expect(await repositoryRoot(path.join(repo, 'src'))).toBe(repo);
		expect(await repositoryRoot(root)).toBeUndefined();
		const worktree = await createWorktree(repo, 'gemini/fix-total', 'src', home);
		expect(worktree).toEqual({ folder: path.join(worktreesHome(repo, home), 'fix-total'), cwd: path.join(worktreesHome(repo, home), 'fix-total', 'src'), branch: 'gemini/fix-total', base: 'main' });
		// The folder is trusted with its repository, so it carries the repository's path: another "shop" elsewhere gets its own.
		const elsewhere = path.join(path.dirname(repo), 'elsewhere', 'shop');
		expect([path.dirname(worktreesHome(repo, home)), /^shop-[0-9a-f]{8}$/.test(path.basename(worktreesHome(repo, home))), worktreesHome(repo, home) === worktreesHome(elsewhere, home), worktreesHome(repo, home) === worktreesHome(`${repo}${path.sep}`, home), sharedWorktreesHome(repo, home) === sharedWorktreesHome(elsewhere, home), sharedWorktreesHome(repo, home)])
			.toEqual([path.join(home, '.geminicode', 'worktrees'), true, false, true, true, path.join(home, '.geminicode', 'worktrees', 'shop')]);
		expect(await fs.readFile(path.join(worktree.cwd, 'cart.ts'), 'utf8')).toBe('export const total = 1;\n');
		expect(await currentBranch(worktree.folder)).toBe('gemini/fix-total');
		expect(await currentBranch(repo)).toBe('main');
		expect(await branchExists(repo, 'gemini/fix-total')).toBe(true);
		expect(await freeFolder(worktreesHome(repo, home), 'other/fix-total')).toBe(path.join(worktreesHome(repo, home), 'fix-total-2'));
	});

	it('finds a folder inside its repository through a symlink', async () => {
		const link = path.join(root, 'link');
		await fs.symlink(repo, link);
		expect(await folderInRepository(path.join(link, 'src'))).toBe('src');
		expect(await folderInRepository(link)).toBe('');
	});

	it('merges the agent\'s work back after committing it', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 0 });
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await fs.writeFile(path.join(worktree.folder, 'src', 'tax.ts'), 'export const tax = 0;\n');
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 2, commits: 0 });
		await commitAll(worktree.folder, 'Fix the total');
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 1 });
		expect(await mergeBranch(repo, worktree.branch)).toEqual({ kind: 'merged' });
		expect(await fs.readFile(path.join(repo, 'src', 'cart.ts'), 'utf8')).toBe('export const total = 2;\n');
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 0 });
	});

	it('counts what the copy has checked out, when the agent detached or switched branch and committed there', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		await git(worktree.folder, ['checkout', '--quiet', '--detach']);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Detached work');
		const detached = await worktreeStatus(worktree, 'main');
		await git(worktree.folder, ['checkout', '--quiet', '-b', 'side']);
		await fs.writeFile(path.join(worktree.folder, 'src', 'tax.ts'), 'export const tax = 0;\n');
		await commitAll(worktree.folder, 'More, on a branch of its own');
		expect([detached, await worktreeStatus(worktree, 'main')]).toEqual([{ uncommitted: 0, commits: 1 }, { uncommitted: 0, commits: 2 }]);
	});

	it('never counts a branch\'s commits as none when its base is gone', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Fix the total');
		// The base was renamed since: what no other branch has is what deleting the branch would lose.
		await git(repo, ['branch', '-m', 'main', 'trunk']);
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 1 });
		await mergeBranch(repo, worktree.branch);
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 0 });
		// Not even the branch itself: unknown, never 0.
		await git(repo, ['update-ref', '-d', 'refs/heads/gemini/fix-total']);
		expect((await worktreeStatus(worktree, 'main')).commits).toBeUndefined();
	});

	it('drops the tests approved for a branch with the branch, or when asked for a branch that stays', async () => {
		const ref = (branch: string) => git(repo, ['rev-parse', '--verify', '--quiet', `refs/geminicode/test-first/${branch}`]).then(() => 'kept', () => 'gone');
		const tree = (await git(repo, ['rev-parse', 'HEAD^{tree}'])).trim();
		const kept = await createWorktree(repo, 'gemini/kept', '', home);
		const deleted = await createWorktree(repo, 'gemini/deleted', '', home);
		await git(repo, ['update-ref', 'refs/geminicode/test-first/gemini/kept', tree]);
		await git(repo, ['update-ref', 'refs/geminicode/test-first/gemini/deleted', tree]);
		await removeWorktree(repo, kept, false, home);
		await removeWorktree(repo, deleted, true, home);
		// Clean Up keeps a branch's approval with the branch: its agent may come back to it.
		expect([await ref('gemini/kept'), await ref('gemini/deleted')]).toEqual(['kept', 'gone']);
		await forgetApprovedTests(repo, 'gemini/kept');
		await forgetApprovedTests(repo, 'gemini/none');
		expect([await ref('gemini/kept'), await branchExists(repo, 'gemini/kept')]).toEqual(['gone', true]);
	});

	it('leaves a conflicting merge for the user to finish', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Agent change');
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 3;\n');
		await commitAll(repo, 'My change');
		expect(await mergeBranch(repo, worktree.branch)).toEqual({ kind: 'conflicts', files: ['src/cart.ts'] });
	});

	it('refuses a merge that local changes are in the way of', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Agent change');
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 3;\n');
		await expect(mergeBranch(repo, worktree.branch)).rejects.toThrow(/local changes/);
	});

	it('removes the folder, and the branch when asked, even with unmerged work', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix-total', '', home);
		await fs.writeFile(path.join(worktree.folder, 'new.ts'), 'x\n');
		await removeWorktree(repo, worktree, false);
		await expect(fs.access(worktree.folder)).rejects.toThrow();
		expect(await branchExists(repo, 'gemini/fix-total')).toBe(true);

		const second = await createWorktree(repo, 'gemini/second', '', home);
		await fs.rm(second.folder, { recursive: true });
		await removeWorktree(repo, second, true);
		expect(await branchExists(repo, 'gemini/second')).toBe(false);
		expect(await git(repo, ['worktree', 'list'])).not.toContain('second');
	});

	it('removes what a removal that stopped half way left: files git no longer knows as a worktree', async () => {
		const worktree = await createWorktree(repo, 'gemini/half', '', home);
		// As git leaves it when something still wrote in the folder: its record dropped, files left.
		await fs.rm(path.join(worktree.folder, '.git'));
		await git(repo, ['worktree', 'prune']);
		await fs.mkdir(path.join(worktree.folder, 'node_modules', 'pkg'), { recursive: true });
		await fs.writeFile(path.join(worktree.folder, 'node_modules', 'pkg', 'index.js'), 'x');
		await removeWorktree(repo, worktree, true, home);
		expect({ folder: await pathExists(worktree.folder), branch: await branchExists(repo, 'gemini/half') }).toEqual({ folder: false, branch: false });
	});

	it('removes a locked worktree', async () => {
		const worktree = await createWorktree(repo, 'gemini/locked', '', home);
		await git(repo, ['worktree', 'lock', worktree.folder]);
		await removeWorktree(repo, worktree, true, home);
		expect({ folder: await pathExists(worktree.folder), branch: await branchExists(repo, 'gemini/locked'), listed: (await git(repo, ['worktree', 'list'])).includes('locked') }).toEqual({ folder: false, branch: false, listed: false });
	});

	it('removes a worktree whose workspace is no longer a repository: the worktree says whose it is', async () => {
		const worktree = await createWorktree(repo, 'gemini/moved', '', home);
		await removeWorktree(path.join(root, 'moved-away'), worktree, true, home);
		expect({ folder: await pathExists(worktree.folder), branch: await branchExists(repo, 'gemini/moved') }).toEqual({ folder: false, branch: false });
	});

	it('deletes left-over files only in the folders GeminiCode makes for agents', async () => {
		const outside = path.join(root, 'elsewhere', 'notes');
		await fs.mkdir(outside, { recursive: true });
		await fs.writeFile(path.join(outside, 'keep.txt'), 'mine\n');
		await expect(removeWorktree(repo, { folder: outside, cwd: outside, branch: 'gemini/none', base: 'main' }, false, home)).rejects.toThrow();
		expect({
			kept: await fs.readFile(path.join(outside, 'keep.txt'), 'utf8'),
			agentFolders: [path.join(home, '.geminicode', 'worktrees', 'shop', 'fix'), path.join(home, '.geminicode', 'threads', 'p', 'fix', 'shop'), path.join(home, '.geminicode', 'worktrees', 'shop'), path.join(home, '.geminicode', 'index', 'code', 'x'), path.join(home, '.geminicode', 'worktrees', 'shop', '..', '..', '..', 'x')].map(folder => isAgentFolder(folder, home)),
		}).toEqual({ kept: 'mine\n', agentFolders: [true, true, false, false, false] });
	});
});

describe('branches held by agents\' copies', () => {
	it('names the branches checked out in copies GeminiCode made, and no other worktree\'s', async () => {
		const home = path.join(root, 'home');
		await createWorktree(repo, 'gemini/login-fix', '', home);
		await createWorktree(repo, 'gemini/cart-total', '', home);
		// A worktree the user made themselves, and a branch nothing has checked out.
		await git(repo, ['worktree', 'add', '--quiet', '-b', 'feature/own', path.join(root, 'own')]);
		await git(repo, ['branch', 'feature/idle']);
		expect({
			held: [...await branchesInAgentCopies(repo, home)].sort(),
			elsewhere: [...await branchesInAgentCopies(repo, path.join(root, 'other-home'))],
			notARepository: [...await branchesInAgentCopies(root, home)],
		}).toEqual({ held: ['gemini/cart-total', 'gemini/login-fix'], elsewhere: [], notARepository: [] });
	});
});

describe('forking a worktree', () => {
	it('branches from the parent with its uncommitted and untracked changes, leaving the parent as it is', async () => {
		const parent = await createWorktree(repo, 'gemini/refunds', 'src', home);
		await fs.writeFile(path.join(parent.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await git(parent.folder, ['add', 'src/cart.ts']);
		await fs.writeFile(path.join(parent.folder, 'src', 'cart.ts'), 'export const total = 3;\n');
		await fs.mkdir(path.join(parent.folder, 'src', 'new'));
		await fs.writeFile(path.join(parent.folder, 'src', 'new', 'refund.ts'), 'export const refund = 0;\n');
		await fs.writeFile(path.join(parent.folder, '.gitignore'), 'build/\n');
		await fs.mkdir(path.join(parent.folder, 'build'));
		await fs.writeFile(path.join(parent.folder, 'build', 'out.js'), 'ignored');
		const parentStatus = await git(parent.folder, ['status', '--porcelain']);

		expect(await mainRepository(parent.folder)).toBe(repo);
		const child = await createWorktreeFrom(parent.cwd, 'gemini/refunds-fork', 'src', home);
		expect(child).toEqual({ folder: path.join(worktreesHome(repo, home), 'refunds-fork'), cwd: path.join(worktreesHome(repo, home), 'refunds-fork', 'src'), branch: 'gemini/refunds-fork', base: 'gemini/refunds' });
		expect(await fs.readFile(path.join(child.cwd, 'cart.ts'), 'utf8')).toBe('export const total = 3;\n');
		expect(await fs.readFile(path.join(child.cwd, 'new', 'refund.ts'), 'utf8')).toBe('export const refund = 0;\n');
		expect(await pathExists(path.join(child.folder, 'build'))).toBe(false);
		expect(await git(parent.folder, ['status', '--porcelain'])).toBe(parentStatus);
		expect(await git(repo, ['stash', 'list'])).toBe('');
		// The child's branch starts where the parent's is, so merging it back brings only its own work.
		expect((await git(child.folder, ['rev-parse', 'HEAD'])).trim()).toBe((await git(parent.folder, ['rev-parse', 'HEAD'])).trim());
	});

	it('forks a folder whose tracked file was touched without being changed', async () => {
		const later = new Date(Date.now() + 60_000);
		await fs.utimes(path.join(repo, 'src', 'cart.ts'), later, later);
		const child = await createWorktreeFrom(repo, 'gemini/touched', '', home);
		expect(await git(child.folder, ['status', '--porcelain'])).toBe('');
	});

	it('forks a clean workspace folder too, and refuses one in the middle of a merge, leaving nothing behind', async () => {
		const child = await createWorktreeFrom(repo, 'gemini/clean', '', home);
		expect(child.base).toBe('main');
		expect(await git(child.folder, ['status', '--porcelain'])).toBe('');

		await git(repo, ['checkout', '--quiet', '-b', 'other']);
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 5;\n');
		await commitAll(repo, 'Other');
		await git(repo, ['checkout', '--quiet', 'main']);
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 6;\n');
		await commitAll(repo, 'Main');
		await git(repo, ['merge', 'other']).catch(() => undefined);
		expect(await unfinishedOperation(repo)).toBe('merge');
		expect(await mergeRefusal(repo)).toBe('merge');
		await expect(createWorktreeFrom(repo, 'gemini/mid-merge', '', home)).rejects.toThrow(/middle of a merge/);
		expect(await branchExists(repo, 'gemini/mid-merge')).toBe(false);
	});

	it('refuses a merge into a checkout with no branch, and allows one on a branch', async () => {
		expect(await mergeRefusal(repo)).toBeUndefined();
		await git(repo, ['checkout', '--quiet', '--detach']);
		expect(await mergeRefusal(repo)).toBe('detached');
	});
});

describe('a git command that never returns', () => {
	it('is ended after its time limit, with an error that names it', async () => {
		// Stands in for a hook that waits for an answer.
		await git(repo, ['config', 'alias.wait', '!sleep 5']);
		const started = Date.now();
		const message = await git(repo, ['-c', 'color.ui=false', 'wait'], 200).then(() => 'finished', (err: Error) => err.message);
		expect({ message, intime: Date.now() - started < 3_000 }).toEqual({
			message: 'git wait timed out after 0.2 s and was stopped. A hook or a signing prompt may be waiting for an answer.',
			intime: true,
		});
	});
});

describe('what a copy holds', () => {
	it('counts new files whatever the user\'s git settings show, and a rename once', async () => {
		const worktree = await createWorktree(repo, 'gemini/new-files', '', home);
		// As in a user's ~/.gitconfig: plain `git status` then lists no new file.
		await git(repo, ['config', 'status.showUntrackedFiles', 'no']);
		await fs.writeFile(path.join(worktree.folder, 'src', 'new one.ts'), 'export {};\n');
		await fs.mkdir(path.join(worktree.folder, 'docs'));
		await fs.writeFile(path.join(worktree.folder, 'docs', 'a.md'), 'a\n');
		await fs.writeFile(path.join(worktree.folder, 'docs', 'b.md'), 'b\n');
		const plain = (await git(worktree.folder, ['status', '--porcelain'])).trim();
		const onlyNew = await worktreeStatus(worktree, 'main');
		await git(worktree.folder, ['mv', 'src/cart.ts', 'src/basket.ts']);
		// The new file, the new folder, and the rename as one.
		expect({ plain, onlyNew, withRename: await uncommittedCount(worktree.folder) }).toEqual({ plain: '', onlyNew: { uncommitted: 2, commits: 0 }, withRename: 3 });
	});

	it('counts an agent on a merge request\'s own branch against what the branch tracks, and as unknown when it tracks nothing', async () => {
		const remote = path.join(root, 'remote.git');
		await git(root, ['init', '--quiet', '--bare', remote]);
		await git(repo, ['remote', 'add', 'origin', remote]);
		await git(repo, ['branch', 'fix/login']);
		await git(repo, ['push', '--quiet', '-u', 'origin', 'fix/login']);
		const folder = path.join(root, 'fix');
		await git(repo, ['worktree', 'add', '--quiet', folder, 'fix/login']);
		const worktree = { folder, cwd: folder, branch: 'fix/login', base: 'fix/login' };
		const pushed = await worktreeStatus(worktree, 'fix/login');
		await fs.writeFile(path.join(folder, 'src', 'cart.ts'), 'export const total = 3;\n');
		await commitAll(folder, 'Not pushed');
		const unpushed = await worktreeStatus(worktree, 'fix/login');
		await git(folder, ['branch', '--unset-upstream']);
		expect({ pushed, unpushed, untracked: await worktreeStatus(worktree, 'fix/login') }).toEqual({
			pushed: { uncommitted: 0, commits: 0 }, unpushed: { uncommitted: 0, commits: 1 }, untracked: { uncommitted: 0, commits: undefined },
		});
	});

	it('forgets the one worktree whose folder is gone, and leaves another whose folder is only away', async () => {
		const gone = await createWorktree(repo, 'gemini/gone', '', home);
		const away = path.join(root, 'drive', 'mine');
		await fs.mkdir(path.dirname(away));
		await git(repo, ['worktree', 'add', '--quiet', '-b', 'mine', away]);
		// The agent's folder was deleted; the user's own is on a drive that is not there now.
		await fs.rm(gone.folder, { recursive: true, force: true });
		await fs.rename(path.dirname(away), path.join(root, 'unmounted'));
		const listed = async () => (await git(repo, ['worktree', 'list', '--porcelain'])).split('\n').filter(line => line.startsWith('worktree ')).map(line => path.basename(line));
		const before = await listed();
		await forgetMissingWorktree(repo, gone.folder);
		// A folder that is there is never forgotten.
		await forgetMissingWorktree(repo, repo);
		expect({ before: [...before].sort(), after: await listed(), restored: await restoreWorktree(repo, gone) }).toEqual({ before: [path.basename(gone.folder), 'mine', 'shop'].sort(), after: ['shop', 'mine'], restored: true });
		expect((await listed()).sort()).toEqual([path.basename(gone.folder), 'mine', 'shop'].sort());
	});
});

describe('cleaning up a merged worktree', () => {
	it('puts the folder back on its branch, with the work it had', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix', '', home);
		await fs.writeFile(path.join(worktree.folder, 'src', 'cart.ts'), 'export const total = 2;\n');
		await commitAll(worktree.folder, 'Fix');
		await fs.mkdir(path.join(worktree.folder, 'node_modules', 'pkg'), { recursive: true });
		await fs.writeFile(path.join(worktree.folder, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(1000));
		expect(await folderSize(worktree.folder)).toBeGreaterThanOrEqual(1000);
		await removeWorktree(repo, worktree, false);
		expect(await folderSize(worktree.folder)).toBe(0);
		expect(await restoreWorktree(repo, worktree)).toBe(true);
		expect(await fs.readFile(path.join(worktree.folder, 'src', 'cart.ts'), 'utf8')).toBe('export const total = 2;\n');
		expect(await currentBranch(worktree.folder)).toBe('gemini/fix');
		expect(await worktreeStatus(worktree, 'main')).toEqual({ uncommitted: 0, commits: 1 });
		// There already: nothing to do.
		expect(await restoreWorktree(repo, worktree)).toBe(true);
	});

	it('puts the folder back when only a plain folder is left where the worktree was', async () => {
		const worktree = await createWorktree(repo, 'gemini/fix', '', home);
		await removeWorktree(repo, worktree, false);
		await fs.mkdir(worktree.folder, { recursive: true });
		expect(await restoreWorktree(repo, worktree)).toBe(true);
		expect({ top: (await git(worktree.folder, ['rev-parse', '--show-toplevel'])).trim(), branch: await currentBranch(worktree.folder) }).toEqual({ top: worktree.folder, branch: 'gemini/fix' });
	});

	it('cannot put a folder back once its branch is gone', async () => {
		const worktree = await createWorktree(repo, 'gemini/gone', '', home);
		await removeWorktree(repo, worktree, true);
		expect(await restoreWorktree(repo, worktree)).toBe(false);
	});
});

describe('inBatches', () => {
	it('runs a batch at a time, keeping the order', async () => {
		let running = 0;
		let most = 0;
		const results = await inBatches([1, 2, 3, 4, 5], 2, async n => {
			most = Math.max(most, ++running);
			await new Promise(resolve => setTimeout(resolve, 5 * (3 - n % 3)));
			running--;
			return n * 10;
		});
		expect({ results, most }).toEqual({ results: [10, 20, 30, 40, 50], most: 2 });
	});
});
