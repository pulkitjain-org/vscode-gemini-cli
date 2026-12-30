/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Git for the team flows: fetching branches, a worktree checked out at someone
// else's branch for a review, pushing, and a branch's summary for a merge
// request's description. The user's own checkout is never changed.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isInside } from './fileAccess';
import type { GitLabDiffFile } from './gitlab';
import { AgentWorktree, allReviewsHome, branchExists, checkoutOf, forgetMissingWorktree, freeFolder, git, pathExists, reviewsHome, uncommittedCount, worktreesHome } from './worktrees';

/** Fetches `branches` from `remote`, so checks see what GitLab has. */
export async function fetchBranches(repository: string, remote: string, branches: readonly string[]): Promise<void> {
	if (branches.length) {
		await git(repository, ['fetch', '--quiet', remote, ...branches.map(b => `+refs/heads/${b}:refs/remotes/${remote}/${b}`)]);
	}
}

/**
 * Fetches merge request `iid`'s own head, which its project keeps as a ref whichever project the
 * source branch is in, and resolves with the name it has here. A merge request from a fork can only
 * be read this way: its branch is not in the project, and a branch of the same name there is another.
 */
export async function fetchMergeRequestHead(repository: string, remote: string, iid: number): Promise<string> {
	const ref = `${remote}/merge-requests/${iid}`;
	await git(repository, ['fetch', '--quiet', remote, `+refs/merge-requests/${iid}/head:refs/remotes/${ref}`]);
	return ref;
}

/**
 * A worktree for the review of `remote/branch` (someone else's MR) on
 * GeminiCode's own local branch `local` (review/...), fetched first, in the
 * repository's reviews folder (`reviewsHome`), which the Gemini CLI never
 * trusts: the merge request's own Gemini settings, hooks and MCP servers
 * never run. A second review of the same merge request reuses the worktree
 * already on `local`, moved to the branch's new head; nothing in it is the
 * user's, since the reviewer only reads. One left in the agents' worktrees
 * folder by an earlier version, which is trusted with the repository, is made
 * again in the reviews folder, unless `inUse` says an agent works there.
 * Only a folder GeminiCode made is ever reset like this: the branch checked
 * out anywhere else (the user's own checkout, say) is refused, since a
 * reset there would drop their work. With `mergeRequest`, a merge request
 * from a fork, the checkout is of that merge request's own head rather than
 * of `remote/branch`.
 */
export async function reviewWorktree(repository: string, remote: string, branch: string, local: string, options: { readonly subfolder?: string; readonly home?: string; readonly inUse?: (folder: string) => boolean; readonly mergeRequest?: number } = {}): Promise<AgentWorktree> {
	if (!local.startsWith('review/')) {
		throw new Error(`${local} isn't a review branch; GeminiCode resets only its own review/ branches.`);
	}
	const subfolder = options.subfolder ?? '';
	const source = options.mergeRequest !== undefined ? await fetchMergeRequestHead(repository, remote, options.mergeRequest) : `${remote}/${branch}`;
	if (options.mergeRequest === undefined) {
		await fetchBranches(repository, remote, [branch]);
	}
	const existing = await checkoutOf(repository, local);
	if (existing && await pathExists(existing)) {
		const trusted = isInside(path.dirname(worktreesHome(repository, options.home)), existing);
		if (!trusted && !isInside(allReviewsHome(options.home), existing)) {
			throw new Error(`${local} is checked out in ${existing}, which GeminiCode didn't make. Switch branches there first.`);
		}
		// A checkout from before reviews had a folder of their own moves there, unless it holds anything: then it is
		// an agent's own work on a branch that only shares the name, and is neither removed nor reset.
		const empty = trusted && await Promise.all([uncommittedCount(existing), git(existing, ['rev-list', '--count', `${source}..HEAD`])]).then(([changes, ahead]) => !changes && !Number(ahead.trim()), () => false);
		const moved = trusted && empty && !options.inUse?.(existing) && await git(repository, ['worktree', 'remove', '--force', existing]).then(() => true, () => false);
		if (trusted && !moved && !empty) {
			throw new Error(`${local} is checked out in ${existing}, an agent's folder that holds work of its own. Remove that agent, or rename its branch, then try again.`);
		}
		if (!moved) {
			await git(existing, ['reset', '--quiet', '--hard', source]);
			return { folder: existing, cwd: path.join(existing, subfolder), branch: local, base: branch };
		}
	}
	// A folder removed by hand is still listed until git forgets it, and git refuses its branch meanwhile.
	if (existing) {
		await forgetMissingWorktree(repository, existing);
	}
	const parent = reviewsHome(repository, options.home);
	await fs.mkdir(parent, { recursive: true });
	const folder = await freeFolder(parent, local);
	await git(repository, ['worktree', 'add', '--quiet', '-B', local, folder, source]);
	return { folder, cwd: path.join(folder, subfolder), branch: local, base: branch };
}

/** The local branch has commits its remote copy lacks: working on it from the remote's copy would drop them. */
export class UnpushedCommitsError extends Error {
	constructor(readonly branch: string, readonly count: number) {
		super(count === 1
			? `Your local ${branch} has 1 commit that isn't pushed. Push it, or move it to another branch, then try again.`
			: `Your local ${branch} has ${count} commits that aren't pushed. Push them, or move them to another branch, then try again.`);
	}
}

/**
 * A worktree on `branch` itself (a merge request's source branch, to fix it),
 * fetched first. Never drops or moves back a commit of the user's:
 * - where the branch is checked out already (the clone or a worktree), that
 *   checkout is used as it is;
 * - a local branch with commits `remote` lacks is refused (UnpushedCommitsError);
 * - a local branch behind its remote copy is moved forward to it, then checked out;
 * - a branch only on the remote gets a local branch that tracks it.
 * `parent` is the folder new worktrees go in (the repository's worktrees folder by default).
 */
export async function branchWorktree(repository: string, remote: string, branch: string, options: { readonly parent?: string; readonly home?: string; readonly subfolder?: string } = {}): Promise<AgentWorktree & { readonly existing?: boolean }> {
	const subfolder = options.subfolder ?? '';
	await fetchBranches(repository, remote, [branch]);
	const existing = await checkoutOf(repository, branch);
	if (existing && await pathExists(existing)) {
		return { folder: existing, cwd: path.join(existing, subfolder), branch, base: branch, existing: true };
	}
	if (existing) {
		await forgetMissingWorktree(repository, existing);
	}
	const parent = options.parent ?? worktreesHome(repository, options.home);
	await fs.mkdir(parent, { recursive: true });
	const folder = await freeFolder(parent, branch);
	const upstream = `${remote}/${branch}`;
	const onRemote = await git(repository, ['rev-parse', '--verify', '--quiet', `refs/remotes/${upstream}`]).then(() => true, () => false);
	if (await branchExists(repository, branch)) {
		if (onRemote) {
			const ahead = Number((await git(repository, ['rev-list', '--count', `${upstream}..refs/heads/${branch}`])).trim()) || 0;
			if (ahead) {
				throw new UnpushedCommitsError(branch, ahead);
			}
			// Not ahead, so the local branch is in the remote's history: moving it forward loses nothing.
			await git(repository, ['branch', '--quiet', '-f', branch, upstream]);
		}
		await git(repository, ['worktree', 'add', '--quiet', folder, branch]);
	} else {
		await git(repository, ['worktree', 'add', '--quiet', '--track', '-b', branch, folder, upstream]);
	}
	return { folder, cwd: path.join(folder, subfolder), branch, base: branch };
}

/** Pushes `branch` from `folder` to `remote`, setting it as upstream. */
export async function pushBranch(folder: string, remote: string, branch: string): Promise<void> {
	await git(folder, ['push', '--quiet', '-u', remote, `HEAD:refs/heads/${branch}`]);
}

/**
 * The files `head` changes since `base`, each with its own diff from its
 * first hunk on, in the shape GitLab lists a merge request's diff: one
 * `git diff` for the lot, split per file, with the paths from
 * `--name-status -z` (never quoted, whatever the name). Renames are
 * followed. A file whose block can't be told apart (the two listings
 * disagree, which they shouldn't) is diffed on its own.
 */
export async function diffFiles(folder: string, base: string, head: string): Promise<GitLabDiffFile[]> {
	const [names, whole] = await Promise.all([
		git(folder, ['diff', '--name-status', '-z', '-M', base, head]),
		git(folder, ['diff', '-M', '--unified=3', base, head]),
	]);
	const files = nameStatus(names);
	const blocks = splitDiff(whole);
	return Promise.all(files.map(async (file, i) => {
		const diff = blocks.length === files.length ? blocks[i] : await git(folder, ['diff', '-M', '--unified=3', base, head, '--', ...new Set([file.oldPath, file.newPath])]);
		return { ...file, diff: fromFirstHunk(diff) };
	}));
}

/** `git diff --name-status -z`: a status, then the path, and for a rename or copy the old path first, each NUL-ended. */
function nameStatus(text: string): Omit<GitLabDiffFile, 'diff'>[] {
	const fields = text.split('\0');
	const files: Omit<GitLabDiffFile, 'diff'>[] = [];
	for (let i = 0; i + 1 < fields.length && fields[i]; i += 2) {
		const status = fields[i][0];
		const first = fields[i + 1];
		const second = status === 'R' || status === 'C' ? fields[++i + 1] : undefined;
		files.push({ oldPath: first, newPath: second ?? first, newFile: status === 'A', deletedFile: status === 'D' });
	}
	return files;
}

/** A diff's per-file blocks, each from its `diff --git` line. */
export function splitDiff(whole: string): string[] {
	return whole.split(/^(?=diff --git )/m).filter(block => block.startsWith('diff --git '));
}

/** A file's diff from its first hunk header, as GitLab gives it; the whole block when it has none (a binary file). */
function fromFirstHunk(diff: string): string {
	return diff.slice(Math.max(0, diff.indexOf('\n@@') + 1));
}

/** The commits, diffstat and diff of `HEAD` against `remote/target`, for a merge request's description. */
export async function branchSummary(folder: string, base: string): Promise<{ commits: string; diffStat: string; diff: string }> {
	const range = `${base}...HEAD`;
	const [commits, diffStat, diff] = await Promise.all([
		git(folder, ['log', '--no-merges', '--format=- %s%n%b', `${base}..HEAD`]).catch(() => ''),
		git(folder, ['diff', '--stat=120', range]).catch(() => ''),
		git(folder, ['diff', '--unified=2', range]).catch(() => ''),
	]);
	return { commits: commits.replace(/\n{2,}/g, '\n').trim(), diffStat: diffStat.trim(), diff };
}
