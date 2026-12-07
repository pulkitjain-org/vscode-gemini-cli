/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Whose copy of the repository a file is in: what marks editor tabs,
// terminals and the Files page of an agent's copy, so the user sees at a
// glance that a file is not the one in their own folder. Also when the user is
// told so (their first hand edit in a copy), and when a new agent is offered
// a copy of its own (another is at work in the folder).

import * as path from 'node:path';
import type { AgentRecord } from './agents';
import { isReviewCheckout } from './worktrees';

/** The agent a copy belongs to, and the branch the copy has checked out. */
export interface CopyOwner {
	readonly id: string;
	readonly title: string;
	readonly branch: string;
}

type CopyAgent = Pick<AgentRecord, 'id' | 'title' | 'worktree' | 'repos'>;

/** The agent whose copy holds `file`, with the branch of that copy; for a thread in several repositories, the branch of the repository the file is in. */
export function copyOwner(file: string, agents: readonly CopyAgent[]): CopyOwner | undefined {
	for (const agent of agents) {
		const repo = agent.repos?.find(each => inside(each.folder, file));
		const branch = repo?.branch ?? (agent.worktree && inside(agent.worktree.folder, file) ? agent.worktree.branch : undefined);
		if (branch) {
			return { id: agent.id, title: agent.title, branch };
		}
	}
	return undefined;
}

/** What the marks of every copy are drawn from: they are drawn again only when this changes. */
export function copiesKey(agents: readonly CopyAgent[]): string {
	return agents.filter(agent => agent.worktree).map(agent => [agent.title, agent.worktree!.folder, agent.worktree!.branch, ...(agent.repos ?? []).map(repo => repo.branch)].join('\n')).join('\n\n');
}

/**
 * The copy a hand edit to `file` is in, the first time a file of that agent's
 * copy is edited: `told` holds the agents the user has been told of.
 */
export function firstHandEdit(file: string, agents: readonly CopyAgent[], told: Set<string>): CopyOwner | undefined {
	const owner = copyOwner(file, agents);
	if (!owner || told.has(owner.id)) {
		return undefined;
	}
	told.add(owner.id);
	return owner;
}

/**
 * The title of an agent at work in `folder` itself, not in a copy: a second
 * agent started there would write the same files, so it is offered a copy.
 * `folderOf` gives an agent's workspace folder, `busy` whether its turn is running.
 */
export function workingIn(folder: string, agents: readonly Pick<AgentRecord, 'id' | 'title' | 'workspaceId' | 'worktree' | 'archivedAt'>[], folderOf: (workspaceId: string) => string | undefined, busy: (id: string) => boolean): string | undefined {
	return agents.find(agent => !agent.worktree && !agent.archivedAt && folderOf(agent.workspaceId) === folder && busy(agent.id))?.title;
}

/**
 * Whether a plain agent's copy holds work nobody took and has sat unused for
 * `days`: Home lists it, so it is taken, kept or removed and never just left.
 * Keep (`keptIdleAt`) starts the count again; `days` of 0 lists none.
 */
export function idleCopy(agent: Pick<AgentRecord, 'worktree' | 'changes' | 'resolved' | 'project' | 'updatedAt' | 'keptIdleAt'>, now: number, days: number, home?: string): boolean {
	if (!(days > 0) || !agent.worktree || isReviewCheckout(agent.worktree, home) || agent.project || agent.resolved || !agent.changes?.files) {
		return false;
	}
	return now - Math.max(agent.updatedAt, agent.keptIdleAt ?? 0) >= days * 86_400_000;
}

function inside(folder: string, file: string): boolean {
	const relative = path.relative(folder, file);
	return !relative.startsWith('..') && !path.isAbsolute(relative);
}
