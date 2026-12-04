/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the Agents pane lists under a workspace: its projects, its own agents
// and the agents the user archived. Threads go under their project and forks
// under the agent they were forked from, so neither is listed here. A project
// in several repositories belongs to no one workspace: it is listed in a
// section of its own (`sharedProjects`), not under the workspace it was made in.

import { AgentRecord, AgentsModel, isArchived } from './agents';

export interface WorkspaceRows {
	/** The workspace's projects (coordinators), newest first; none while Projects are off. */
	readonly projects: readonly AgentRecord[];
	/** Its own agents, most recently used first. */
	readonly agents: readonly AgentRecord[];
	/** Its agents the user archived, most recently archived first, unless they run in this window. */
	readonly archived: readonly AgentRecord[];
}

export interface WorkspaceRowOptions {
	/** Whether Projects are on: off, a coordinator and its threads are plain agents. */
	readonly projects: boolean;
	/** Whether agent `id` runs in this window: an archived one that does stays in the list. */
	readonly live: (id: string) => boolean;
	readonly now: number;
	/** Whether the project of coordinator `id` works in several repositories, so no workspace lists it. */
	readonly shared?: (id: string) => boolean;
}

/** The rows under workspace `workspaceId`, grouped as the pane shows them. */
export function workspaceRows(model: AgentsModel, workspaceId: string, options: WorkspaceRowOptions): WorkspaceRows {
	const { projects, live, now, shared } = options;
	const all = model.agentsIn(workspaceId);
	const coordinators = projects ? [...all].filter(record => record.project?.role === 'coordinator' && !shared?.(record.id)).sort((a, b) => b.createdAt - a.createdAt) : [];
	const own = all.filter(record => {
		if (record.project?.role === 'thread') {
			return !projects || !model.coordinatorOf(record);
		}
		if (record.project?.role === 'coordinator' && projects) {
			return false;
		}
		// A reader is listed under the agent it reads, a thread included.
		if (record.readerOf && model.agent(record.readerOf)) {
			return false;
		}
		const parent = model.listedUnder(record);
		return !parent || !!parent.project;
	});
	const archivedOf = (record: AgentRecord) => record.archivedAt !== undefined && isArchived(record, now) && !live(record.id);
	return {
		projects: coordinators,
		agents: own.filter(record => !archivedOf(record)),
		archived: own.filter(archivedOf).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)),
	};
}

/** Every workspace's coordinators: the projects, while Projects are on. */
export function coordinators(model: AgentsModel): AgentRecord[] {
	return model.workspaces.flatMap(workspace => model.agentsIn(workspace.id)).filter(record => record.project?.role === 'coordinator');
}

/**
 * The projects that work in several repositories, newest first, from every
 * workspace: the pane lists them in a section of their own. None while
 * Projects are off, when a coordinator is a plain agent of its workspace.
 */
export function sharedProjects(model: AgentsModel, options: Pick<WorkspaceRowOptions, 'projects' | 'shared'>): AgentRecord[] {
	const { projects, shared } = options;
	return projects && shared ? coordinators(model).filter(record => shared(record.id)).sort((a, b) => b.createdAt - a.createdAt) : [];
}
