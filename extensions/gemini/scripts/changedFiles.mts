/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The files of a folder that differ from the branch's base: committed on the
// branch, changed in the working tree, or new and not ignored.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string[]> {
	const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 });
	return stdout.split('\0').filter(Boolean);
}

/** Paths relative to `folder`, which is inside a repository, of its files that differ from where the branch left `base`; deleted files are left out. */
export async function changedFiles(folder: string, base = 'origin/main'): Promise<string[]> {
	// Without the base (a clone that never fetched it), only what is not committed yet.
	const start = (await exec('git', ['merge-base', base, 'HEAD'], { cwd: folder }).catch(() => undefined))?.stdout.trim() || 'HEAD';
	const [tracked, added] = await Promise.all([
		git(folder, 'diff', '--name-only', '--relative', '--diff-filter=d', '-z', start, '--', '.'),
		git(folder, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.'),
	]);
	return [...new Set([...tracked, ...added])].sort();
}
