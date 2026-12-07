/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run Checks on any branch, before a merge request exists: which branches to
// offer, and a checkout to run the checks in. A branch that is checked out
// already (the repository itself, or an agent's worktree) is used as it is; any
// other gets a worktree of its own under ~/.geminicode/worktrees/<repository>/checks/,
// detached at the branch's commit, so the branch stays free for the user to
// check out and no local branch is made for one that is only on the remote.
// The worktree goes when its Checks page closes (`removeChecksCheckout`), or
// becomes an agent's when Fix starts one in it (`attachChecksCheckout`); one a
// window left behind is Clean Up's (worktreeCleanup.ts). The user's own
// checkout is never changed.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { fetchBranches } from './releaseMerge';
import { AgentWorktree, branchExists, checkoutOf, freeFolder, git, removeWorktree, sharedWorktreesHome, worktreesHome } from './worktrees';

/** The folder, in a repository's worktrees folder, that holds the checkouts the checks run in. */
export const checksFolderName = 'checks';

export type BranchChoiceKind = 'current' | 'agent' | 'local' | 'remote';

export interface BranchChoice {
	readonly branch: string;
	readonly kind: BranchChoiceKind;
	/** The agent working on the branch, for `agent`. */
	readonly agent?: string;
}

/** The branches Run Checks offers: the current one first, then agents' branches, then local, then remote-only ones, once each. */
export function branchChoices(current: string | undefined, agents: readonly { readonly branch: string; readonly title: string }[], locals: readonly string[], remotes: readonly string[]): BranchChoice[] {
	const seen = new Set<string>();
	const choices: BranchChoice[] = [];
	const add = (branch: string, kind: BranchChoiceKind, agent?: string) => {
		if (branch && !seen.has(branch)) {
			seen.add(branch);
			choices.push({ branch, kind, ...agent ? { agent } : {} });
		}
	};
	if (current) {
		add(current, 'current');
	}
	for (const agent of agents) {
		add(agent.branch, 'agent', agent.title);
	}
	for (const branch of [...locals].sort()) {
		add(branch, 'local');
	}
	for (const branch of [...remotes].sort()) {
		add(branch, 'remote');
	}
	return choices;
}

/** The repository's local branches and `remote`'s branches (without the remote's name). */
export async function listBranches(repository: string, remote = 'origin'): Promise<{ readonly locals: string[]; readonly remotes: string[] }> {
	const text = await git(repository, ['for-each-ref', '--format=%(refname)', 'refs/heads', `refs/remotes/${remote}`]);
	const locals: string[] = [];
	const remotes: string[] = [];
	const remotePrefix = `refs/remotes/${remote}/`;
	for (const ref of text.split('\n').map(line => line.trim()).filter(Boolean)) {
		if (ref.startsWith('refs/heads/')) {
			locals.push(ref.slice('refs/heads/'.length));
		} else if (ref.startsWith(remotePrefix) && ref !== `${remotePrefix}HEAD`) {
			remotes.push(ref.slice(remotePrefix.length));
		}
	}
	return { locals, remotes };
}

export { checkoutOf };

export interface ChecksCheckout {
	/** Where to run the checks. */
	readonly cwd: string;
	/** The worktree made or found for the branch; none when the repository itself has it checked out. */
	readonly worktree?: AgentWorktree;
	/** Whether a worktree was made by this call, so the repository's setup should run in it. It is detached, and the caller's to remove. */
	readonly created: boolean;
}

/**
 * A checkout of `branch` to run checks in: the repository or an existing
 * worktree when one has it, else a new worktree detached at the branch's
 * commit (a remote-only branch is fetched first, and gets no local branch).
 */
export async function checkoutForChecks(repository: string, remote: string, branch: string, home?: string): Promise<ChecksCheckout> {
	const existing = await checkoutOf(repository, branch);
	if (existing) {
		const real = await fs.realpath(existing).catch(() => existing);
		const repo = await fs.realpath(repository).catch(() => repository);
		return real === repo ? { cwd: repository, created: false } : { cwd: existing, worktree: { folder: existing, cwd: existing, branch, base: branch }, created: false };
	}
	const local = await branchExists(repository, branch);
	if (!local) {
		await fetchBranches(repository, remote, [branch]);
	}
	const parent = path.join(worktreesHome(repository, home), checksFolderName);
	await fs.mkdir(parent, { recursive: true });
	const folder = await freeFolder(parent, branch);
	await git(repository, ['worktree', 'add', '--quiet', '--detach', folder, local ? `refs/heads/${branch}` : `refs/remotes/${remote}/${branch}`]);
	const base = local ? (await git(repository, ['rev-parse', '--abbrev-ref', `${branch}@{upstream}`]).catch(() => '')).trim() || branch : branch;
	return { cwd: folder, worktree: { folder, cwd: folder, branch, base }, created: true };
}

/**
 * Puts a checkout the checks made on its branch, for the agent Fix starts in
 * it: its commits then land on the branch. A branch only on the remote gets
 * its local branch now. Rejects, with the checkout as it was, when the branch
 * was checked out somewhere else meanwhile or has moved off the commit checked.
 */
export async function attachChecksCheckout(repository: string, remote: string, worktree: AgentWorktree): Promise<void> {
	if (await branchExists(repository, worktree.branch)) {
		const [tip, here] = await Promise.all([git(repository, ['rev-parse', `refs/heads/${worktree.branch}`]), git(worktree.folder, ['rev-parse', 'HEAD'])]);
		if (tip.trim() !== here.trim()) {
			throw new Error(`${worktree.branch} has moved since the checks ran. Run them again on it.`);
		}
		await git(worktree.folder, ['checkout', '--quiet', worktree.branch]);
	} else {
		await git(worktree.folder, ['checkout', '--quiet', '--track', '-b', worktree.branch, `${remote}/${worktree.branch}`]);
	}
}

/**
 * Removes a checkout the checks made, when its page closes: only one still
 * detached in the checks folder, which holds no one's work. One Fix put an
 * agent in is on its branch, and stays. Resolves whether it went.
 */
export async function removeChecksCheckout(repository: string, worktree: AgentWorktree, home?: string): Promise<boolean> {
	// One made before a repository's folder carried its path is in the folder repositories of its name shared.
	if (![worktreesHome(repository, home), sharedWorktreesHome(repository, home)].some(each => path.dirname(worktree.folder) === path.join(each, checksFolderName))) {
		return false;
	}
	const attached = await git(worktree.folder, ['symbolic-ref', '--quiet', 'HEAD']).then(() => true, () => false);
	if (attached) {
		return false;
	}
	await removeWorktree(repository, worktree, false, home);
	return true;
}

/**
 * The files a branch changed: what it committed since it left `target` (its remote copy, else the
 * local branch), and what isn't committed yet. Paths are relative to `cwd`; deleted files are left out.
 */
export async function changedFiles(cwd: string, target: string, remote = 'origin'): Promise<string[]> {
	const files = new Set<string>();
	for (const base of [`${remote}/${target}`, target]) {
		const mergeBase = (await git(cwd, ['merge-base', 'HEAD', base]).catch(() => '')).trim();
		if (mergeBase) {
			for (const file of (await git(cwd, ['diff', '--name-only', '-z', '--relative', '--diff-filter=ACMR', `${mergeBase}...HEAD`])).split('\0')) {
				if (file) {
					files.add(file);
				}
			}
			break;
		}
	}
	// Git names the top folder by its real path (/private/var, not /var), so `cwd` is compared the same way.
	const top = await repositoryTop(cwd);
	const here = await fs.realpath(cwd).catch(() => cwd);
	// NUL-ended entries, so a name with spaces, quotes or non-ASCII characters comes as it is.
	const entries = (await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.'])).split('\0');
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		// "XY path"; a rename or copy is "XY new" followed by the old path as an entry of its own.
		if (entry.length <= 3) {
			continue;
		}
		if (/[RC]/.test(entry.slice(0, 2))) {
			i++;
		}
		// A deleted file has nothing left to analyse.
		if (!entry.startsWith(' D') && !entry.startsWith('D ')) {
			files.add(path.relative(here, path.join(top, entry.slice(3))));
		}
	}
	return [...files].sort();
}

async function repositoryTop(cwd: string): Promise<string> {
	return (await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => cwd)).trim() || cwd;
}
