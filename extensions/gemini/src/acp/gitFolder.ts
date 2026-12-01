/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Branches and commits in a folder GeminiCode made for an agent (its own copy
// of a repository, a thread's or a review's checkout), with plain `git`. The
// chat's branch pill and commit actions use the built-in Git extension in the
// user's own folders; asking it about one of these folders would open the
// folder as a repository of its own in Source Control, where only the user's
// checkout belongs (`isAgentFolder`, `host/scmFolders.ts`).

import * as path from 'node:path';
import { git, repositoryRoot } from './worktrees';

/** A local branch and when its last commit was made, in ms since the epoch. */
export interface FolderBranch {
	readonly name: string;
	readonly committedAt?: number;
}

/** `folder`'s local branches, most recently committed first, and the one checked out (undefined on a detached HEAD). */
export async function folderBranches(folder: string): Promise<{ readonly branches: readonly FolderBranch[]; readonly current?: string }> {
	const [refs, head] = await Promise.all([
		git(folder, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(committerdate:unix)', 'refs/heads']),
		git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
	]);
	const branches = refs.split('\n').filter(Boolean).map((line): FolderBranch => {
		const [name, seconds] = line.split('\t');
		return Number(seconds) > 0 ? { name, committedAt: Number(seconds) * 1000 } : { name };
	});
	return { branches, ...head.trim() ? { current: head.trim() } : {} };
}

/** Checks out branch `name` in `folder`, creating it from what is checked out when `create` is set. */
export async function checkoutBranch(folder: string, name: string, create: boolean): Promise<void> {
	await git(folder, create ? ['checkout', '--quiet', '-b', name] : ['checkout', '--quiet', name]);
}

/** The absolute paths of the files staged in `folder`'s repository. */
export async function stagedFiles(folder: string): Promise<string[]> {
	const root = await repositoryRoot(folder);
	if (!root) {
		return [];
	}
	const names = await git(root, ['diff', '--cached', '--name-only', '-z']);
	return names.split('\0').filter(Boolean).map(name => path.join(root, name));
}

/** Stages `files` (absolute paths) in `folder`'s repository. */
export async function stageFiles(folder: string, files: readonly string[]): Promise<void> {
	if (files.length) {
		await git(folder, ['add', '--', ...files]);
	}
}

/** Commits what is staged, with the repository's own hooks, as a commit from Source Control would. */
export async function commitStaged(folder: string, message: string): Promise<void> {
	await git(folder, ['commit', '--quiet', '-m', message]);
}
