/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { rememberSetup, setupsFile, sweepSetups } from '../../src/acp/setupLeftovers';
import { branchExists, commitAll, createWorktree, git, pathExists } from '../../src/acp/worktrees';

let root: string;
let repo: string;
let home: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'setup-leftovers-')));
	repo = path.join(root, 'shop');
	home = path.join(root, 'home');
	await fs.mkdir(repo, { recursive: true });
	await git(repo, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(repo, 'cart.ts'), 'export const total = 1;\n');
	await commitAll(repo, 'Initial');
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe('copies whose window ended while they were set up', () => {
	it('go at the next start with their branch, unless an agent has them, their window still runs, or they hold a commit', async () => {
		const file = setupsFile(home);
		const make = async (branch: string, pid: number) => {
			const worktree = await createWorktree(repo, branch, '', home);
			// What a setup script leaves: files git does not know.
			await fs.writeFile(path.join(worktree.folder, 'installed.txt'), 'x\n');
			await rememberSetup(worktree.folder, repo, branch, file, pid);
			return worktree;
		};
		const orphan = await make('gemini/orphan', 1);
		const owned = await make('gemini/owned', 1);
		const live = await make('gemini/live', 2);
		const worked = await make('gemini/worked', 1);
		await commitAll(worked.folder, 'Work');

		const removed = await sweepSetups([owned.folder], file, home, pid => pid === 2);
		expect({
			removed,
			folders: await Promise.all([orphan, owned, live, worked].map(each => pathExists(each.folder))),
			branches: await Promise.all([orphan, owned, live, worked].map(each => branchExists(repo, each.branch))),
			listed: (JSON.parse(await fs.readFile(file, 'utf8')) as { folder: string }[]).map(each => each.folder),
		}).toEqual({
			removed: [orphan.folder, worked.folder],
			folders: [false, true, true, false],
			// A commit made before the window ended stays on its branch.
			branches: [false, true, true, true],
			listed: [live.folder],
		});

		// Its window gone too, the last one goes and the list with it.
		expect(await sweepSetups([owned.folder], file, home, () => false)).toEqual([live.folder]);
		expect(await pathExists(file)).toBe(false);
	});

	it('never removes a folder GeminiCode did not make', async () => {
		const file = setupsFile(home);
		await rememberSetup(repo, repo, 'main', file, 1);
		expect(await sweepSetups([], file, home, () => false)).toEqual([]);
		expect(await pathExists(path.join(repo, 'cart.ts'))).toBe(true);
	});
});
