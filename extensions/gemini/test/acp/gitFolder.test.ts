/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkoutBranch, commitStaged, folderBranches, stagedFiles, stageFiles } from '../../src/acp/gitFolder';
import { commitAll, createWorktree, git } from '../../src/acp/worktrees';

let root: string;
let repo: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-folder-')));
	repo = path.join(root, 'shop');
	await fs.mkdir(path.join(repo, 'src'), { recursive: true });
	await git(repo, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 1;\n');
	await commitAll(repo, 'Initial');
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe('gitFolder', () => {
	it('lists an agent folder\'s branches with the one it has checked out', async () => {
		const worktree = await createWorktree(repo, 'gemini/login-fix', '', path.join(root, 'home'));
		const { branches, current } = await folderBranches(worktree.folder);
		expect({ names: branches.map(branch => branch.name).sort(), dated: branches.every(branch => (branch.committedAt ?? 0) > 0), current })
			.toEqual({ names: ['gemini/login-fix', 'main'], dated: true, current: 'gemini/login-fix' });
	});

	it('names no current branch on a detached HEAD', async () => {
		await git(repo, ['checkout', '--quiet', '--detach']);
		expect((await folderBranches(repo)).current).toBeUndefined();
	});

	it('creates a branch and switches back', async () => {
		await checkoutBranch(repo, 'feature/totals', true);
		const created = (await folderBranches(repo)).current;
		await checkoutBranch(repo, 'main', false);
		expect({ created, back: (await folderBranches(repo)).current }).toEqual({ created: 'feature/totals', back: 'main' });
	});

	it('stages the files it is given, reports what is staged, and commits only that', async () => {
		const cart = path.join(repo, 'src', 'cart.ts');
		const other = path.join(repo, 'src', 'other file.ts');
		await fs.writeFile(cart, 'export const total = 2;\n');
		await fs.writeFile(other, 'export const other = 1;\n');
		const before = await stagedFiles(repo);
		await stageFiles(path.join(repo, 'src'), [cart]);
		const staged = await stagedFiles(path.join(repo, 'src'));
		await commitStaged(repo, 'Total\n\nTwo now.');
		expect({
			before, staged,
			subject: (await git(repo, ['log', '-1', '--format=%s'])).trim(),
			committed: (await git(repo, ['show', '--name-only', '--format=', 'HEAD'])).trim(),
			left: (await git(repo, ['status', '--porcelain'])).trim(),
		}).toEqual({ before: [], staged: [cart], subject: 'Total', committed: 'src/cart.ts', left: '?? "src/other file.ts"' });
	});

	it('runs the repository\'s hooks on a commit, as Source Control does', async () => {
		const hooks = path.join(repo, 'hooks');
		await fs.mkdir(hooks);
		await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "not today" >&2\nexit 1\n', { mode: 0o755 });
		await git(repo, ['config', 'core.hooksPath', 'hooks']);
		await fs.writeFile(path.join(repo, 'src', 'cart.ts'), 'export const total = 3;\n');
		await stageFiles(repo, [path.join(repo, 'src', 'cart.ts')]);
		await expect(commitStaged(repo, 'Total')).rejects.toThrow('not today');
	});
});
