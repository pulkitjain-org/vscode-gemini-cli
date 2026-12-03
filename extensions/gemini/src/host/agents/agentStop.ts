/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Ending an agent's session in this window: what a closed tab, an archive, a
// removal and a record another window removed all do. It is here, in the
// extension's own bundle, because every closed tab runs it; removing an agent
// (agentRemoval.ts) loads with the first removal.

import * as vscode from 'vscode';
import type { TranscriptStore } from '../../acp/transcriptStore';
import type { AgentNotifier } from '../agentNotifier';
import type { CommitSettler } from '../commitSettler';
import type { Projects } from '../projects';
import type { ReviewController } from '../reviewController';
import type { LiveAgent } from './agentStart';
import type { AgentTabs } from './agentTabs';

export interface AgentStopHost {
	/** The agents running in this window; a stopped agent leaves. */
	readonly live: Map<string, LiveAgent>;
	readonly projects: Pick<Projects, 'detach'>;
	readonly notifier: Pick<AgentNotifier, 'clear'>;
	readonly transcripts: Pick<TranscriptStore, 'save'>;
	/** The agents' tabs: a stopped agent's leaves the Changes view. */
	readonly tabs: Pick<AgentTabs, 'unfocus'>;
	readonly review: Pick<ReviewController, 'refresh'>;
	readonly settler: Pick<CommitSettler, 'update'>;
}

/** Ends the agent's session in this window and closes its tab; with `save`, keeps its conversation for later. */
export function stopAgent(host: AgentStopHost, id: string, save: boolean): void {
	const live = host.live.get(id);
	if (!live) {
		return;
	}
	host.live.delete(id);
	host.projects.detach(id);
	host.notifier.clear(id);
	// Saved already unless a save is pending or a turn runs.
	if (save && (live.saveTimer !== undefined || live.activity.busy)) {
		void host.transcripts.save(id, { items: live.controller.conversation, changes: live.changes.files });
	}
	clearTimeout(live.saveTimer);
	host.tabs.unfocus(id);
	live.panel?.dispose();
	void live.session.cancel();
	vscode.Disposable.from(...live.disposables).dispose();
	live.controller.dispose();
	live.changes.dispose();
	live.session.dispose();
	host.review.refresh();
	host.settler.update();
}
