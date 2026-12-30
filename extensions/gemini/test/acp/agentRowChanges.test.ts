/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { changedRows } from '../../src/acp/agentRowChanges';
import { AgentsModel } from '../../src/acp/agents';

describe('the rows a change to the agents touches', () => {
	function model() {
		let now = 1_000;
		const agents = new AgentsModel(undefined, () => now++);
		const workspace = agents.addWorkspace('/work/shop');
		const ids = Array.from({ length: 100 }, (_, i) => agents.addAgent(workspace.id, `Agent ${i}`).id);
		return { agents, workspace, ids };
	}
	const drawn = (agents: AgentsModel) => ({ workspaces: agents.workspaces, agents: agents.agents });

	it('is the one busy agent whose line counts changed, among a hundred', () => {
		const { agents, ids } = model();
		const before = drawn(agents);
		agents.setChanges(ids[40], { files: 2, added: 30, removed: 4 });
		agents.setSessionId(ids[40], 'session-1');
		expect({ working: changedRows(before, drawn(agents), id => id === ids[40]), stopped: changedRows(before, drawn(agents), () => false) }).toEqual({ working: [ids[40]], stopped: undefined });
	});

	it('is the whole list when a row\'s words or its place change, or an agent or a workspace comes or goes', () => {
		const changes: ((agents: AgentsModel, ids: readonly string[], workspace: string) => void)[] = [
			(agents, ids) => agents.rename(ids[3], 'Renamed'),
			// A prompt moves the agent to the top.
			(agents, ids) => agents.recordPrompt(ids[3], 'Fix the cart'),
			(agents, ids) => agents.archive(ids[3]),
			(agents, ids) => agents.removeAgent(ids[3]),
			(agents, _ids, workspace) => agents.addAgent(workspace, 'One more'),
			agents => agents.addWorkspace('/work/other'),
			// Nothing changed that the records show.
			() => undefined,
		];
		expect(changes.map(change => {
			const { agents, ids, workspace } = model();
			const before = drawn(agents);
			change(agents, ids, workspace.id);
			return changedRows(before, drawn(agents), () => true);
		})).toEqual(changes.map(() => undefined));
	});
});
