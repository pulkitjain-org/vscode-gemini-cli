/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Agents pane's commands: the pane's title and row menus, the Command
// Palette and the keys. Each one calls the pane, or the module behind it.

import * as vscode from 'vscode';
import type { EditedFile } from '../../acp/agentChanges';
import type { AgentsView } from '../agentsView';
import type { SearchTarget } from '../universalSearch';
import type { ChangesView } from '../changesView';
import type { Projects } from '../projects';
import type { AgentFeatures } from './agentFeatures';
import type { AgentProjects } from './agentProjects';
import type { AgentRemoval } from './agentRemoval';
import type { AgentSideLinks } from './agentSideLinks';
import type { AgentStarts } from './agentStarts';
import type { AgentTabs } from './agentTabs';
import type { AgentTree, AgentTreeNode } from './agentTree';

/** What the commands act on: the Agents pane, and the modules behind some of them. */
export interface AgentCommandsHost {
	/** The pane's own surface. */
	readonly view: Pick<AgentsView, 'chooseTry' | 'tryAction' | 'resumeRun' | 'pickReview' | 'reviewChanges' | 'open' | 'search' | 'activeAgentId' | 'openChanges' | 'summaries' | 'openAsMarkdown' | 'stopTurn' | 'moveToBranch'>;
	readonly starts: Pick<AgentStarts, 'newAgent' | 'addWorkspace'>;
	readonly tree: Pick<AgentTree, 'view'>;
	readonly changesView: Pick<ChangesView, 'openFile'>;
	readonly projectAgents: Pick<AgentProjects, 'newProject'>;
	readonly projects: Pick<Projects, 'openNewThread' | 'openSettingsOf'>;
	/** Try in Workspace and the rest, from dist/agentWork.js once first needed. */
	readonly features: Pick<AgentFeatures, 'tries'>;
	/** The agents' tabs: Fork, Rename, Keep in Own Tab and the chat in front. */
	readonly tabs: Pick<AgentTabs, 'fork' | 'rename' | 'focusChat' | 'chatInFront' | 'keepTab'>;
	readonly sideLinks: Pick<AgentSideLinks, 'openTerminal'>;
	readonly removal: Pick<AgentRemoval, 'removeAgent' | 'removeWorkspace'>;
}

/** Registers the pane's commands; the disposables go with the pane. */
export function registerAgentCommands(view: AgentCommandsHost): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('gemini.agents.newAgent', (node?: AgentTreeNode) => view.starts.newAgent(node)),
		vscode.commands.registerCommand('gemini.agents.newAgentOnBranch', (node?: AgentTreeNode) => view.starts.newAgent(node, true)),
		// The row's menu lists both; Merge Back from there is remembered for the repository, as the chevron's choice is.
		vscode.commands.registerCommand('gemini.agents.mergeBack', (node?: AgentTreeNode) => node?.kind === 'agent' && view.view.chooseTry(node.record.id, 'merge')),
		vscode.commands.registerCommand('gemini.agents.tryInWorkspace', (node?: AgentTreeNode) => node?.kind === 'agent' && view.view.chooseTry(node.record.id, 'try')),
		vscode.commands.registerCommand('gemini.agents.takeBack', (node?: AgentTreeNode) => node?.kind === 'agent' && view.view.tryAction(node.record.id, 'takeBack')),
		// The status bar item of a try: Keep Changes, Take Back and the rest.
		vscode.commands.registerCommand('_gemini.tries.menu', (id?: unknown) => view.features.tries.showMenu(typeof id === 'string' ? id : undefined)),
		vscode.commands.registerCommand('gemini.agents.fork', (node?: AgentTreeNode) => view.tabs.fork(node)),
		// From a row's More menu with the agent, or from the agent tab's title bar: the agent in front.
		vscode.commands.registerCommand('gemini.agents.moveToBranch', (node?: AgentTreeNode) => view.view.moveToBranch(node?.kind === 'agent' ? node.record.id : view.view.activeAgentId())),
		vscode.commands.registerCommand('gemini.reviewChanges', (source?: { readonly rootUri?: vscode.Uri }) => view.view.reviewChanges(source)),
		vscode.commands.registerCommand('gemini.review', () => view.view.pickReview()),
		vscode.commands.registerCommand('gemini.agents.addWorkspace', () => view.starts.addWorkspace()),
		// From a row's click or menu with the agent; from the keyboard (Cmd+Down on a Mac, where Return renames as in Finder) the selected agent.
		vscode.commands.registerCommand('gemini.agents.open', (target?: string | AgentTreeNode) => {
			const selected = view.tree.view.selection[0];
			const id = typeof target === 'string' ? target : target?.kind === 'agent' ? target.record.id : selected?.kind === 'agent' ? selected.record.id : undefined;
			return id && view.view.open(id);
		}),
		// The search popup (the workbench's geminiSearch.ts): its rows for what is typed, and opening the one chosen. Neither is in the palette.
		vscode.commands.registerCommand('_gemini.search', (query?: unknown) => typeof query === 'string' ? view.view.search.search(query) : undefined),
		vscode.commands.registerCommand('_gemini.searchOpen', (target?: unknown) => view.view.search.open(target as SearchTarget | undefined)),
		// From the shared tab's title bar (the agent in front) or a row's menu: the agent gets a tab of its own.
		vscode.commands.registerCommand('gemini.agents.keepTab', (node?: AgentTreeNode) => view.tabs.keepTab(node?.kind === 'agent' ? node.record.id : view.view.activeAgentId())),
		vscode.commands.registerCommand('gemini.agents.openTerminal', (node?: AgentTreeNode) => view.sideLinks.openTerminal(node?.kind === 'agent' ? node.record.id : view.view.activeAgentId())),
		// From the pane's row, or from the Changes view's file rows with the file.
		vscode.commands.registerCommand('gemini.agents.openChanges', (target?: AgentTreeNode | EditedFile) => {
			if (!target) {
				return undefined;
			}
			if (typeof (target as EditedFile).path === 'string') {
				return view.changesView.openFile(target as EditedFile);
			}
			const node = target as AgentTreeNode;
			return node.kind === 'agent' && view.view.openChanges(node.record.id);
		}),
		vscode.commands.registerCommand('gemini.agents.rename', (node?: AgentTreeNode) => view.tabs.rename(node)),
		// From the pane's row; from the palette, the agent in front, else the first one not stopped.
		vscode.commands.registerCommand('gemini.agents.openAsMarkdown', (node?: AgentTreeNode) => {
			const id = node?.kind === 'agent' ? node.record.id : view.view.activeAgentId() ?? view.view.summaries().find(each => each.state !== 'stopped')?.id;
			return id ? view.view.openAsMarkdown(id) : vscode.window.showInformationMessage(vscode.l10n.t("Open an agent first."));
		}),
		// From the palette or a key: the agent in front.
		vscode.commands.registerCommand('gemini.agents.stop', (node?: AgentTreeNode) => {
			const id = node?.kind === 'agent' ? node.record.id : view.view.activeAgentId();
			return id && view.view.stopTurn(id);
		}),
		vscode.commands.registerCommand('gemini.agents.focusChat', () => view.tabs.focusChat()),
		vscode.commands.registerCommand('gemini.agents.cycleMode', () => view.tabs.chatInFront()?.cycleMode()),
		vscode.commands.registerCommand('gemini.agents.toggleYolo', () => view.tabs.chatInFront()?.toggleYolo()),
		vscode.commands.registerCommand('gemini.agents.sideQuestion', () => view.tabs.chatInFront()?.openSide()),
		vscode.commands.registerCommand('gemini.agents.switchModel', () => view.tabs.chatInFront()?.pickModel()),
		// Home's Resume on a Run that was cut off; not in the palette.
		vscode.commands.registerCommand('gemini.agents.resumeRun', (id?: unknown) => typeof id === 'string' ? view.view.resumeRun(id) : undefined),
		vscode.commands.registerCommand('gemini.agents.remove', (node?: AgentTreeNode) => view.removal.removeAgent(node)),
		// A project's row: the same command, which removes the project with its threads.
		vscode.commands.registerCommand('gemini.projects.remove', (node?: AgentTreeNode) => view.removal.removeAgent(node)),
		vscode.commands.registerCommand('gemini.agents.removeWorkspace', (node?: AgentTreeNode) => view.removal.removeWorkspace(node)),
		vscode.commands.registerCommand('gemini.projects.new', (node?: AgentTreeNode) => view.projectAgents.newProject(node)),
		vscode.commands.registerCommand('gemini.projects.newThread', (node?: AgentTreeNode) => node?.kind === 'agent' && view.projects.openNewThread(node.record.id)),
		vscode.commands.registerCommand('gemini.projects.settings', (node?: AgentTreeNode) => node?.kind === 'agent' && view.projects.openSettingsOf(node.record.id)),
	];
}
