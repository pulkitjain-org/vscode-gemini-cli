/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The worktrees Clean Up may offer (Settings' and Project Settings' button are
// the same one), with what git says of each
// (storageUsage.ts offers only those with nothing uncommitted and nothing
// unmerged): merged threads', plain agents' whose work was merged or taken,
// reviewers' whose review is over, the checkouts Run Checks on a Branch
// left (checksBranch.ts), and folders
// in ~/.geminicode/worktrees, ~/.geminicode/reviews or ~/.geminicode/threads
// that no agent has any more. An agent at work in this window is never
// offered, nor one another window's agent is at work in (copyBusy.ts). Each copy goes with its branch: what is offered has nothing its
// repository lacks. A removal that could not finish leaves a folder that is no
// worktree any more, only files: those are offered as left-over folders, and
// the ones a removal remembered (`rememberLeftover`) are tried again at the
// next start (`retryLeftovers`).

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentRecord } from './agents';
import { busyElsewhere, copyMark } from './copyBusy';
import { checksFolderName } from './checksBranch';
import { samePath, writeFileAtomic } from './fsUtil';
import { foldersTwoDown, type WorktreeCandidate } from './storageUsage';
import { mergedCopyUntouched } from './take';
import { allReviewsHome, allThreadsHome, type AgentWorktree, copyStatus, currentBranch, git, inBatches, isAgentFolder, isReviewCheckout, mainRepository, pathExists, uncommittedCount, worktreeStatus, type WorktreeStatus } from './worktrees';

/** How many agents' worktrees are asked of git at once. */
const batchSize = 8;

export interface CleanupAgents {
	readonly records: readonly AgentRecord[];
	/** The repository a single-repository agent's worktree belongs to. */
	repositoryOf(record: AgentRecord): Promise<string | undefined>;
	/** Running in this window: its folder is in use. */
	running(id: string): boolean;
	/** A reviewer whose review is still in progress. */
	reviewing(id: string): boolean;
	/** A thread whose work was taken rather than merged, and whose copy holds nothing beyond what was taken. */
	keptClean?(record: AgentRecord): Promise<boolean>;
}

/** What Clean Up may offer of the agents' worktrees; `home` holds ~/.geminicode. */
export async function cleanupWorktrees(agents: CleanupAgents, home: string = os.homedir()): Promise<WorktreeCandidate[]> {
	// Each copy's changes are read from git once, for its count and for what it holds (`copyMark`): the read walks the whole tree.
	const statuses = new Map<string, Promise<string>>();
	const changes = (folder: string) => {
		const read = statuses.get(folder) ?? copyStatus(folder);
		statuses.set(folder, read);
		return read;
	};
	// A count git couldn't give is no status at all: such a worktree is never offered.
	const statusOf = (worktree: AgentWorktree, into: string | undefined) => into ? worktreeStatus(worktree, into, changes).then(status => status.commits === undefined ? undefined : status, () => undefined) : Promise.resolve(undefined);
	const ofRecord = async (record: AgentRecord): Promise<WorktreeCandidate[]> => {
		const found: WorktreeCandidate[] = [];
		const project = record.project;
		if (project?.role === 'thread' && project.resolved) {
			// Taken into the user's checkout rather than merged: nothing is left over when the copy holds only what was taken.
			const kept = record.tried?.state === 'kept';
			const taken = kept && !!await agents.keptClean?.(record).catch(() => false);
			const parts = record.repos?.length
				? record.repos.filter(repo => !repo.merged).map(repo => ({ repository: repo.repository as string | undefined, worktree: repo as AgentWorktree }))
				: record.worktree ? [{ repository: await agents.repositoryOf(record), worktree: record.worktree }] : [];
			for (const { repository, worktree } of parts) {
				if (repository && await pathExists(worktree.folder)) {
					// Merged into what its repository has checked out, with nothing left over.
					found.push({ agent: record.id, kind: 'merged', ...kept ? { taken: true } : {}, repository, worktree, status: taken ? { uncommitted: 0, commits: 0 } : await statusOf(worktree, await currentBranch(repository).catch(() => undefined)) });
				}
			}
		} else if (!project && record.resolved && record.worktree && !record.repos?.length && !isReviewCheckout(record.worktree, home)) {
			// A plain agent whose work was merged or taken, kept after it: offered once its copy holds nothing its repository's checkout lacks.
			const repository = await agents.repositoryOf(record);
			if (repository && await pathExists(record.worktree.folder)) {
				// Merged in GitLab at the commit the copy is still on: nothing is left over, though the local target may lack the merge (not pulled yet, or squashed).
				const sha = record.resolved.sha;
				const there = await mergedCopyUntouched(record.worktree.folder, sha);
				found.push({ agent: record.id, kind: 'merged', ...record.resolved.kind === 'kept' ? { taken: true } : {}, repository, worktree: record.worktree, status: there ? { uncommitted: 0, commits: 0 } : await statusOf(record.worktree, await currentBranch(repository).catch(() => undefined)) });
			}
		} else if (record.worktree && isReviewCheckout(record.worktree, home) && !agents.reviewing(record.id)) {
			const repository = await agents.repositoryOf(record);
			if (repository && await pathExists(record.worktree.folder)) {
				// A review checkout is GeminiCode's own copy of the merge request: only uncommitted changes would be lost.
				const uncommitted = await uncommittedCount(record.worktree.folder, changes).catch(() => undefined);
				found.push({ agent: record.id, kind: 'review', repository, worktree: record.worktree, status: uncommitted === undefined ? undefined : { uncommitted, commits: 0 } });
			}
		}
		return found;
	};
	const found = (await inBatches(agents.records.filter(record => !agents.running(record.id)), batchSize, ofRecord)).flat();
	const known = agents.records.flatMap(record => [record.worktree?.folder, ...(record.repos ?? []).map(repo => repo.folder)].filter((folder): folder is string => !!folder));
	// Review checkouts are in ~/.geminicode/reviews, and were in ~/.geminicode/worktrees before.
	const owned = (folder: string) => known.some(each => samePath(each, folder));
	const leftOver = (await Promise.all([path.join(home, '.geminicode', 'worktrees'), allReviewsHome(home)].map(root => foldersTwoDown(root)))).flat();
	// A thread in several repositories has a folder of its own, with a worktree of each inside.
	const threadFolders = (await foldersTwoDown(allThreadsHome(home))).filter(folder => !owned(folder));
	const inThreads = (await Promise.all(threadFolders.map(subfolders))).flat();
	// Run Checks on a Branch keeps its checkouts one folder further down, in <repository>/checks.
	const checksFolders = (await Promise.all(leftOver.filter(folder => path.basename(folder) === checksFolderName).map(subfolders))).flat().filter(folder => !owned(folder));
	for (const [i, each] of (await inBatches(checksFolders, batchSize, folder => checksWorktree(folder, changes))).entries()) {
		if (each) {
			found.push({ agent: checksFolders[i], kind: 'checks', ...each });
		}
	}
	const unknown = [...leftOver, ...inThreads].filter(folder => !owned(folder));
	const removed = await inBatches(unknown, batchSize, folder => removedWorktree(folder, changes));
	for (const [i, each] of removed.entries()) {
		if (each) {
			found.push({ agent: unknown[i], kind: 'removed', ...each });
		}
	}
	// What a removal that could not finish left: files, with nothing of git's to say whose they were.
	const plain = [...leftOver.filter(folder => !owned(folder) && path.basename(folder) !== checksFolderName), ...checksFolders, ...threadFolders];
	for (const [i, isPlain] of (await inBatches(plain, batchSize, plainFolder)).entries()) {
		if (isPlain) {
			found.push(leftoverCandidate(plain[i]));
		}
	}
	// Never a copy another window's agent is at work in; and each with what it holds now, which the removal compares.
	const idle = await inBatches(found, batchSize, async candidate => {
		if (candidate.kind === 'leftover') {
			return candidate;
		}
		return await busyElsewhere(candidate.worktree.folder, home) ? undefined : { ...candidate, seen: await copyMark(candidate.worktree.folder, changes) };
	});
	return idle.filter((candidate): candidate is WorktreeCandidate => !!candidate);
}

/**
 * Why a copy Clean Up listed must stay after all, read with its repository
 * locked just before the removal: an agent of another window is at work in
 * it, or it holds something it did not when listed. Undefined when it may go.
 */
export async function cleanupRefusal(folder: string, seen: string | undefined, home: string = os.homedir()): Promise<'busy' | 'changed' | undefined> {
	if (await busyElsewhere(folder, home)) {
		return 'busy';
	}
	return seen !== undefined && await copyMark(folder) !== seen ? 'changed' : undefined;
}

/** A left-over folder as Clean Up lists it: no repository, and nothing git could count. */
function leftoverCandidate(folder: string): WorktreeCandidate {
	return { agent: folder, kind: 'leftover', repository: '', worktree: { folder, cwd: folder, branch: '', base: '' }, status: { uncommitted: 0, commits: 0 } };
}

async function subfolders(folder: string): Promise<string[]> {
	return (await fs.readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => path.join(folder, entry.name));
}

/**
 * Whether `folder` holds no checkout: no `.git` of its own, and none in the
 * folders right inside it (a thread's worktrees). A checkout whose repository
 * forgot it still has its `.git` file, and may hold work: never offered.
 */
async function plainFolder(folder: string): Promise<boolean> {
	const tops = [folder, ...await subfolders(folder)];
	return !(await Promise.all(tops.map(top => pathExists(path.join(top, '.git'))))).some(Boolean);
}

/** The folders removals left behind, as `file` lists them; none when it is missing or unreadable. */
async function leftovers(file: string): Promise<string[]> {
	try {
		const listed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
		return Array.isArray(listed) ? listed.filter((each): each is string => typeof each === 'string') : [];
	} catch {
		return [];
	}
}

/** Adds `folder` to the folders a removal could not delete, kept in `file`. */
export async function rememberLeftover(file: string, folder: string): Promise<void> {
	const listed = await leftovers(file);
	if (!listed.includes(folder)) {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await writeFileAtomic(file, JSON.stringify([...listed, folder]));
	}
}

/**
 * Deletes the folders `file` lists, which removals could not: each only when
 * it is one GeminiCode made (`isAgentFolder`), no agent in `owned` has it now
 * (a new thread may have taken the name) and it holds no checkout. Resolves
 * with those still there, which stay listed; the file goes once none is.
 */
export async function retryLeftovers(file: string, owned: readonly string[], home: string = os.homedir()): Promise<string[]> {
	const listed = await leftovers(file);
	const still: string[] = [];
	for (const folder of listed) {
		if (!isAgentFolder(folder, home) || owned.some(each => samePath(each, folder)) || !await pathExists(folder) || !await plainFolder(folder)) {
			continue;
		}
		await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
		if (await pathExists(folder)) {
			still.push(folder);
		}
	}
	if (still.length) {
		await writeFileAtomic(file, JSON.stringify(still));
	} else if (listed.length) {
		await fs.rm(file, { force: true });
	}
	return still;
}

/**
 * A checkout Run Checks on a Branch left (its page closes it; a window that
 * ended first leaves it), which no agent took over: undefined for a folder
 * that isn't a linked worktree's top. Detached, it has no work of its own:
 * what the checks wrote in it goes with it. One from before, on its branch,
 * counts what is uncommitted; the branch stays either way.
 */
async function checksWorktree(folder: string, changes: (folder: string) => Promise<string>): Promise<{ readonly repository: string; readonly worktree: AgentWorktree; readonly status: WorktreeStatus | undefined } | undefined> {
	try {
		const [top, repository] = await Promise.all([git(folder, ['rev-parse', '--show-toplevel']).then(out => out.trim()), mainRepository(folder)]);
		if (!samePath(top, folder) || samePath(repository, folder)) {
			return undefined;
		}
		const branch = await git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(out => out.trim(), () => '');
		const status = branch
			? await uncommittedCount(folder, changes).then(uncommitted => ({ uncommitted, commits: 0 }), () => undefined)
			// Detached at a commit some branch or remote has: nothing here is anyone's work.
			: await git(folder, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes']).then(count => ({ uncommitted: 0, commits: Number(count.trim()) || 0 }), () => undefined);
		return { repository, worktree: { folder, cwd: folder, branch, base: '' }, status };
	} catch {
		return undefined;
	}
}

/**
 * A worktree no agent has any more, with its repository and git's status;
 * undefined for a folder that isn't a linked worktree's top. Its commits
 * count as unmerged unless another branch or a remote has them.
 */
async function removedWorktree(folder: string, changes: (folder: string) => Promise<string>): Promise<{ readonly repository: string; readonly worktree: AgentWorktree; readonly status: WorktreeStatus | undefined } | undefined> {
	try {
		const [top, repository, branch] = await Promise.all([git(folder, ['rev-parse', '--show-toplevel']).then(out => out.trim()), mainRepository(folder), currentBranch(folder)]);
		if (!samePath(top, folder) || samePath(repository, folder)) {
			return undefined;
		}
		const worktree: AgentWorktree = { folder, cwd: folder, branch, base: '' };
		const status = await Promise.all([
			uncommittedCount(folder, changes),
			// --exclude names a branch as --branches lists it, without refs/heads/; branch names can't hold glob characters.
			git(folder, ['rev-list', '--count', 'HEAD', '--not', `--exclude=${branch}`, '--branches', '--remotes']),
		]).then(([uncommitted, count]) => ({ uncommitted, commits: Number(count.trim()) || 0 }), () => undefined);
		return { repository, worktree, status };
	} catch {
		return undefined;
	}
}
