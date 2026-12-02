/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Whose copy of the repository a file is in: what marks editor tabs,
// terminals and the Files page of an agent's copy, so the user sees at a
// glance that a file is not the one in their own folder.

import * as path from 'node:path';
import type { AgentRecord } from './agents';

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

function inside(folder: string, file: string): boolean {
	const relative = path.relative(folder, file);
	return !relative.startsWith('..') && !path.isAbsolute(relative);
}
