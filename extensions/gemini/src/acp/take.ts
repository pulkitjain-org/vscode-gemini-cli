/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Taking an agent's work: what the user is told before the work of an agent
// on its own branch becomes theirs, and when it is theirs already. Preview in
// Workspace is temporary and can always be stopped; Take is the one way work
// becomes the user's (a merge into the branch their folder has checked out,
// the previewed files kept as their own uncommitted changes, or a merge
// request), and work is taken once: what was taken as uncommitted changes is
// not merged in again as commits. Taking by a merge finishes the agent: its
// copy and branch go once they hold nothing the target lacks (`copySpent`),
// and the agent is archived. The words are the host's
// (src/host/agents/agentMerge.ts); the decisions are here.

import * as path from 'node:path';
import type { AgentTried } from './agents';
import { git, uncommittedCount } from './worktrees';

/** What is known about a merge of an agent's branch before it is made. */
export interface TakeFacts {
	/** The branch the user's folder has checked out, which the agent's branch merges into. */
	readonly into: string;
	/** The repository's default branch, when it can be told. */
	readonly defaultBranch?: string;
	/** Commits on the agent's branch that `into` lacks; undefined when they could not be counted. */
	readonly commits: number | undefined;
	/** Files changed in the agent's copy and not committed yet. */
	readonly uncommitted: number;
	/** Commits `into` has that the agent's branch lacks: how far it moved since the agent started. Undefined when not counted. */
	readonly behind?: number;
	/** Files with uncommitted changes in the user's own checkout. */
	readonly dirty: number;
}

/** One thing to tell the user before the merge, in the order they read. */
export type TakeNote =
	| { readonly kind: 'commits'; readonly count: number | undefined }
	| { readonly kind: 'uncommitted'; readonly count: number }
	| { readonly kind: 'moved'; readonly count: number }
	| { readonly kind: 'dirty'; readonly count: number }
	| { readonly kind: 'default' };

/**
 * What the confirmation says: the commits and the uncommitted files that go
 * in, then what the user may not expect: the target moved on since the agent
 * started, their checkout has work of its own, the target is the default
 * branch. Nothing that is zero is mentioned.
 */
export function takeNotes(facts: TakeFacts): TakeNote[] {
	const notes: TakeNote[] = [];
	if (facts.commits !== 0) {
		notes.push({ kind: 'commits', count: facts.commits });
	}
	if (facts.uncommitted > 0) {
		notes.push({ kind: 'uncommitted', count: facts.uncommitted });
	}
	if (facts.behind) {
		notes.push({ kind: 'moved', count: facts.behind });
	}
	if (facts.dirty > 0) {
		notes.push({ kind: 'dirty', count: facts.dirty });
	}
	if (intoDefault(facts)) {
		notes.push({ kind: 'default' });
	}
	return notes;
}

/** Whether the merge goes straight into the repository's default branch. */
export function intoDefault(facts: Pick<TakeFacts, 'into' | 'defaultBranch'>): boolean {
	return !!facts.defaultBranch && facts.into === facts.defaultBranch;
}

/**
 * Whether an agent's copy holds nothing its target lacks: no commit of its
 * branch that the target does not have, and no uncommitted file. Only such a
 * copy is removed with its branch when its work is taken; a count git could
 * not give is work that may be there.
 */
export function copySpent(status: { readonly commits: number | undefined; readonly uncommitted: number } | undefined): boolean {
	return !!status && status.commits === 0 && status.uncommitted === 0;
}

/**
 * Whether a merge request merged in GitLab took everything an agent's copy
 * holds: the commit GitLab merged is the branch's tip here, and nothing is
 * uncommitted. The local target need not have the merge yet, and a squash
 * merge leaves no commit of the branch in it, so this goes by the merged
 * commit, not by what the target contains.
 */
export function mergedElsewhere(merged: string | undefined, tip: string | undefined, uncommitted: number): boolean {
	return !!merged && merged === tip && uncommitted === 0;
}

/**
 * Whether the agent's work, or part of it, is in `repository` already as the
 * user's own uncommitted changes (Take Changes after a preview). Its branch
 * holds the same work as commits, so a merge would bring it in twice.
 */
export function takenIn(tried: AgentTried | undefined, repository: string): boolean {
	const here = tried?.repos.filter(repo => path.resolve(repo.repository) === path.resolve(repository)) ?? [];
	return here.length > 0 && (tried?.state === 'kept' || here.some(repo => repo.kept !== undefined));
}

/**
 * Whether the copy in `folder` is still on the commit GitLab merged (`sha`) with nothing uncommitted: asked
 * again each time the copy is about to go, since an answer to a notice can come hours after the check that showed it.
 */
export function mergedCopyUntouched(folder: string, sha: string | undefined): Promise<boolean> {
	return sha
		? Promise.all([git(folder, ['rev-parse', 'HEAD']), uncommittedCount(folder)]).then(([tip, changes]) => mergedElsewhere(sha, tip.trim(), changes), () => false)
		: Promise.resolve(false);
}
