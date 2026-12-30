/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Which rows of the Agents pane a change to the list of agents touches. Most
// changes during a turn are to one agent's record and to nothing its row or
// its place in the list shows, such as its line counts while it works. Those
// redraw that one row; drawing the whole list for them asks every row again,
// with its branch read from disk.

import type { AgentRecord, WorkspaceRecord } from './agents';

/** The list as the pane last drew it. */
export interface DrawnAgents {
	readonly workspaces: readonly WorkspaceRecord[];
	readonly agents: readonly AgentRecord[];
}

/** What neither a row nor its place in the list is made from. */
const unlisted: ReadonlySet<string> = new Set(['sessionId', 'teamTools', 'checks', 'phase', 'testFirst', 'acceptedTests', 'discarded', 'keptIdleAt']);

/**
 * The agents whose rows alone changed from `before` to `after`; undefined
 * when the list has to be drawn whole: an agent or a workspace came or went,
 * or a record changed in something its row or its place shows (its title,
 * when it was last used, its project...). The record's line counts are not
 * shown for an agent that is `live`, whose row takes them from its chat.
 */
export function changedRows(before: DrawnAgents, after: DrawnAgents, live: (id: string) => boolean): string[] | undefined {
	if (before.workspaces !== after.workspaces || before.agents.length !== after.agents.length) {
		return undefined;
	}
	const rows: string[] = [];
	for (const [i, now] of after.agents.entries()) {
		const was = before.agents[i];
		if (was === now) {
			continue;
		}
		if (was.id !== now.id) {
			return undefined;
		}
		const a: Record<string, unknown> = { ...was };
		const b: Record<string, unknown> = { ...now };
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
			if (a[key] !== b[key] && !unlisted.has(key) && !(key === 'changes' && live(now.id))) {
				return undefined;
			}
		}
		rows.push(now.id);
	}
	// A change that left every record as it was is to something else the list is made from.
	return rows.length ? rows : undefined;
}
