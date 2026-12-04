/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Every way of starting an agent: New Agent (on its own branch or not), a
// task from Agent Home, the team flows, the browser's New Agent dialog and
// Review My Changes. Each adds the agent to the list and opens its tab.

import { newRun } from '../../acp/run';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Attachment } from '../../acp/attachments';
import type { AgentRecord, AgentsModel } from '../../acp/agents';
import { branchDefaults } from '../branchDefaults';
import { branchNameFrom, isValidBranchName } from '../../acp/branchNames';
import { AgentWorktree, repositoryRoot } from '../../acp/worktrees';
import type { AgentSession } from '../agentSession';
import type { ChatController } from '../chatController';
import { configSection } from '../configuration';
import { tildify } from '../displayText';
import { knownModelList, sessionModel, sessionModelList } from '../modelPreference';
import type { HomeMode } from '../panelProtocol';
import type { AgentTree, AgentTreeNode } from './agentTree';
import type { AgentWorktrees } from './agentWorktrees';
import type { FolderTrust } from '../folderTrust';
import { showError } from '../errorNotice';

/** What starting an agent needs of the Agents pane. */
export interface AgentStartsHost {
	/** Starts the agent's session in this window, so it opens in the mode set on it before its tab opens. */
	start(record: AgentRecord, folder: string): { readonly session: Pick<AgentSession, 'client' | 'ensureReady'>; readonly controller: Pick<ChatController, 'send' | 'addAttachments'> };
	/** Opens the agent's tab, starting its session if it has none. */
	open(id: string): Promise<void>;
	/** The model agent `id`'s first session starts on. */
	pickModel(id: string, model: string): void;
	/** Folder trust, asked the first time a folder is chosen for agents. */
	readonly trust: Pick<FolderTrust, 'ask'>;
	/** The modes a new agent may start in, in the CLI's words, less what policy turns off (`AgentsView.startModes`). */
	startModes(): HomeMode[];
	/** The title of an agent at work in `folder` itself, not in a copy of it. */
	workingIn(folder: string): string | undefined;
}

export class AgentStarts {

	constructor(
		private readonly model: AgentsModel,
		private readonly worktrees: AgentWorktrees,
		private readonly tree: Pick<AgentTree, 'workspaceNodes' | 'workspaces'>,
		/** The agents running in this window. */
		private readonly live: ReadonlyMap<string, { readonly session: Pick<AgentSession, 'client'> }>,
		private readonly host: AgentStartsHost,
	) { }

	/**
	 * Starts an agent in a workspace. With `ownBranch` (or the setting), it
	 * works on a new branch in its own worktree; unset falls back to the
	 * workspace folder outside a Git repository.
	 */
	async newAgent(node: AgentTreeNode | undefined, ownBranch?: boolean): Promise<string | undefined> {
		const folder = node?.kind === 'workspace' ? node.folder : node?.kind === 'agent' ? this.model.workspace(node.record.workspaceId)?.folder : await this.pickFolder();
		if (!folder) {
			return undefined;
		}
		const trusted = await this.host.trust.ask(folder);
		let worktree: AgentWorktree | undefined;
		let own = ownBranch ?? vscode.workspace.getConfiguration(configSection).get<boolean>('agents.ownBranch', false);
		if (!own) {
			const offered = await this.offerCopy(folder);
			if (offered === undefined) {
				return undefined;
			}
			own = offered;
		}
		if (own) {
			const repository = await repositoryRoot(folder);
			if (repository && !await this.trustedForCopy(folder, trusted)) {
				return undefined;
			}
			if (repository) {
				worktree = await this.worktrees.ask(repository, folder);
				if (!worktree) {
					return undefined;
				}
			} else if (ownBranch) {
				void showError(vscode.l10n.t("{0} is not in a Git repository, so the agent can't have its own branch.", path.basename(folder)));
				return undefined;
			}
		}
		const workspace = this.model.addWorkspace(folder);
		const agent = this.model.addAgent(workspace.id, vscode.l10n.t("New agent"), worktree);
		await this.host.open(agent.id);
		return agent.id;
	}

	/**
	 * An agent on its own branch needs its folder trusted: without it the
	 * Gemini CLI loads none of GeminiCode's tools in the copy. Asked once more,
	 * as a Trust... button asks, when the first question was declined;
	 * resolves whether the agent may start.
	 */
	private async trustedForCopy(folder: string, trusted: boolean): Promise<boolean> {
		if (trusted || await this.host.trust.ask(folder, { explicit: true })) {
			return true;
		}
		void vscode.window.showWarningMessage(vscode.l10n.t("Not started: {0} isn't trusted. An agent on its own branch needs its repository trusted, or the Gemini CLI loads none of GeminiCode's tools in its copy.", path.basename(folder) || folder));
		return false;
	}

	/**
	 * Whether an agent about to start in `folder` gets a copy of its own
	 * instead: asked only while another agent is at work in that folder, since
	 * the two would write the same files. Undefined when the user backs out.
	 */
	private async offerCopy(folder: string): Promise<boolean | undefined> {
		const other = this.host.workingIn(folder);
		if (!other || !await repositoryRoot(folder)) {
			return false;
		}
		const own = vscode.l10n.t("Give It Its Own Copy");
		const same = vscode.l10n.t("Start in the Same Folder");
		const pick = await vscode.window.showInformationMessage(vscode.l10n.t("\"{0}\" is working in {1}", other, path.basename(folder)), {
			modal: true,
			detail: vscode.l10n.t("Two agents in one folder can overwrite each other's edits. In its own copy the new agent works on a branch of its own, and you take its work when it is done."),
		}, own, same);
		return pick === own ? true : pick === same ? false : undefined;
	}

	/** Starts an agent in `folder` (on its own branch, named after the prompt, with `ownBranch`) and sends it `text`. */
	/** Returns whether the agent started; when not, the user has been told why. */
	async startWithPrompt(folder: string, text: string, ownBranch: boolean, mode: string, attachments: readonly Attachment[]): Promise<boolean> {
		// Asked before the agent process reads the trust file; after Not Now the agent works in Default or Plan mode.
		const trusted = await this.host.trust.ask(folder);
		let worktree: AgentWorktree | undefined;
		if (!ownBranch) {
			const offered = await this.offerCopy(folder);
			if (offered === undefined) {
				return false;
			}
			ownBranch = offered;
		}
		if (ownBranch) {
			if (!await this.trustedForCopy(folder, trusted)) {
				return false;
			}
			worktree = await this.worktrees.makeFree(folder, branchNameFrom(text));
			if (!worktree) {
				return false;
			}
		}
		const workspace = this.model.addWorkspace(folder);
		const agent = this.model.addAgent(workspace.id, vscode.l10n.t("New agent"), worktree);
		// Started here, so its session opens in the mode picked.
		const live = this.host.start(agent, worktree?.cwd ?? folder);
		// Default too, picked over `gemini.agents.defaultMode`. The CLI refuses Auto Edit in a folder it doesn't trust.
		live.session.client.setModeOnNextSession(trusted || mode === 'plan' ? mode : 'default');
		await this.host.open(agent.id);
		// Not awaited: send resolves when the whole turn ends, and the agent has started now.
		void live.controller.send(text, attachments);
		return true;
	}

	/**
	 * Starts an agent for the team flows (src/host/teamFlows.ts), named
	 * `title`: in `worktree` when given (a review or a release merge), else on
	 * a new branch `branch` from `folder`, else in `folder` itself. Sends
	 * `text` unless it is empty. Resolves with its id; undefined when its
	 * branch could not be made (the user has been told).
	 */
	async startTeamAgent(options: { readonly folder: string; readonly title: string; readonly text: string; readonly branch?: string; readonly worktree?: AgentWorktree; readonly mode?: string; readonly testFirst?: string; readonly run?: string }): Promise<string | undefined> {
		let worktree = options.worktree;
		// A checkout made for the flow (a review, a release merge) is GeminiCode's own, never trusted for the repository: no question.
		const trusted = !!worktree || await this.host.trust.ask(options.folder);
		if (!worktree && options.branch) {
			if (!await this.trustedForCopy(options.folder, trusted)) {
				return undefined;
			}
			worktree = await this.worktrees.makeFree(options.folder, options.branch);
			if (!worktree) {
				return undefined;
			}
		}
		const workspace = this.model.addWorkspace(options.folder);
		const agent = this.model.addAgent(workspace.id, options.title, worktree);
		// Named by the flow, so the first prompt doesn't rename it.
		this.model.rename(agent.id, options.title);
		if (options.testFirst) {
			// Test First on ticket `testFirst`: its Verify row asks for the tests' approval from the first turn's end.
			this.model.setTestFirst(agent.id, { key: options.testFirst, stage: 'tests' });
			// Its first session is the tests' step: it lists the tools that read the ticket, and no other.
			this.model.setPhase(agent.id, 'tests');
		}
		if (options.run) {
			// A Run on ticket `run`: after its gates, the checks, a second reader and the fix rounds follow by themselves (run.ts).
			this.model.setRun(agent.id, newRun(options.run, !!options.testFirst));
		}
		const live = this.host.start(agent, worktree?.cwd ?? options.folder);
		if (options.mode) {
			live.session.client.setModeOnNextSession(options.mode);
		}
		await this.host.open(agent.id);
		if (options.text.trim()) {
			void live.controller.send(options.text);
		}
		return agent.id;
	}

	/**
	 * The browser's New Agent: one popup (`_gemini.newAgentDialog`, drawn by
	 * GeminiCode's workbench) asks where the agent works, on its own branch or
	 * not, its model and mode, and optionally what it should do. Then the agent
	 * starts with its tab open. `page` names the branch by default. Resolves
	 * with the agent and its task, or undefined when the user cancels.
	 */
	async newAgentFor(page: string): Promise<{ readonly id: string; readonly title: string; readonly task?: string } | undefined> {
		// The models the agent offers come with a session; any running agent's list will do, else the last list any session sent.
		const offered = [...this.live.values()].find(live => live.session.client.settings.model?.available.length)?.session.client.settings.model?.available;
		const models = offered ? sessionModelList(offered) : knownModelList();
		const places = await this.tree.workspaces();
		const choice = await vscode.commands.executeCommand<{ folder: string; ownBranch: boolean; branch?: string; model?: string; mode: string; task?: string } | undefined>('_gemini.newAgentDialog', {
			page,
			folders: places.map(place => ({ folder: place.folder, label: path.basename(place.folder) || place.folder, description: tildify(place.folder), git: place.git })),
			models: models.map(model => ({ id: model.id, name: model.name })),
			...(models.length ? { defaultModel: sessionModel(models) } : {}),
			modes: this.host.startModes(),
			branchPlaceholder: branchNameFrom(page, branchDefaults().prefix),
		});
		if (!choice || typeof choice.folder !== 'string' || !path.isAbsolute(choice.folder)) {
			return undefined;
		}
		const { folder, ownBranch } = choice;
		const trusted = await this.host.trust.ask(folder);
		// On a branch, the workspace's branch defaults fill what the dialog left as it was: the model, and Plan first.
		const defaults = ownBranch ? branchDefaults(folder) : undefined;
		const model = choice.model && models.length && choice.model === sessionModel(models) && defaults?.model && models.some(each => each.id === defaults.model) ? defaults.model : choice.model;
		const picked = typeof choice.mode === 'string' && (trusted || choice.mode === 'plan') ? choice.mode : 'default';
		const mode = defaults?.planFirst && picked === (this.host.startModes()[0]?.id ?? 'default') ? 'plan' : picked;
		let worktree: AgentWorktree | undefined;
		if (ownBranch) {
			if (!await this.trustedForCopy(folder, trusted)) {
				return undefined;
			}
			worktree = await this.worktrees.makeFree(folder, choice.branch && isValidBranchName(choice.branch) ? choice.branch : branchNameFrom(page, defaults!.prefix));
			if (!worktree) {
				return undefined;
			}
		}
		const workspace = this.model.addWorkspace(folder);
		const agent = this.model.addAgent(workspace.id, vscode.l10n.t("New agent"), worktree);
		if (model) {
			this.host.pickModel(agent.id, model);
		}
		const live = this.host.start(agent, worktree?.cwd ?? folder);
		// Default too, picked over `gemini.agents.defaultMode`.
		live.session.client.setModeOnNextSession(mode);
		await this.host.open(agent.id);
		return { id: agent.id, title: agent.title, ...(choice.task ? { task: choice.task } : {}) };
	}

	/**
	 * Starts a second reader in `folder`: an agent in Plan mode, so it reads
	 * but does not edit, in a session of its own. Resolves with its id and
	 * whether Plan mode took (an older CLI, or a policy, may not have it):
	 * the caller sends nothing to a reader that could change files.
	 */
	async startReader(folder: string, title: string, of?: { readonly agent?: string; readonly quiet?: boolean }): Promise<{ readonly id: string; readonly plan: boolean }> {
		await this.host.trust.ask(folder);
		const workspace = this.model.addWorkspace(folder);
		const agent = this.model.addAgent(workspace.id, title);
		// Named by the review, so the first prompt doesn't rename it.
		this.model.rename(agent.id, title);
		if (of?.agent) {
			// It reads that agent's changes: its row goes under that agent's, as a fork's does.
			this.model.setReaderOf(agent.id, of.agent);
		}
		// Started here, so it opens its session in Plan mode.
		const live = this.host.start(agent, folder);
		live.session.client.setModeOnNextSession('plan');
		// A Run's reader reads in the background: its chat opens when the user picks its row.
		if (!of?.quiet) {
			await this.host.open(agent.id);
		}
		try {
			await live.session.ensureReady();
		} catch {
			// Sending shows why the agent could not start.
		}
		const client = live.session.client;
		return { id: agent.id, plan: client.state.kind !== 'ready' || client.settings.mode?.currentId === 'plan' };
	}

	/** The folder "Review My Changes" reads: the source control view's repository, else the active editor's or the only open folder. */
	async reviewChangesFolder(source?: { readonly rootUri?: vscode.Uri }): Promise<string | undefined> {
		const folder = source?.rootUri?.fsPath ?? await reviewFolder();
		if (!folder) {
			return undefined;
		}
		const repository = await repositoryRoot(folder);
		if (!repository) {
			void showError(vscode.l10n.t("{0} is not in a Git repository, so there are no changes to review.", path.basename(folder)));
			return undefined;
		}
		return repository;
	}

	/** Add Workspace: a folder the user picks, with a new agent in it. */
	async addWorkspace(): Promise<void> {
		const folder = await chooseFolder();
		if (folder) {
			await this.host.trust.ask(folder);
			const workspace = this.model.addWorkspace(folder);
			await this.host.open(this.model.addAgent(workspace.id, vscode.l10n.t("New agent")).id);
		}
	}

	private async pickFolder(): Promise<string | undefined> {
		const workspaces = this.tree.workspaceNodes();
		if (workspaces.length === 1) {
			return workspaces[0].folder;
		}
		const addWorkspace = vscode.l10n.t("Add Workspace...");
		// The CLI's own worktrees (`gemini --worktree <name>`, under .gemini/worktrees/), so a terminal's work can be picked up here.
		const cliWorktrees = (await Promise.all(workspaces.map(w => cliWorktreesOf(w.folder)))).flat();
		const picks: (vscode.QuickPickItem & { folder?: string })[] = [
			...workspaces.map(w => ({ label: path.basename(w.folder), description: tildify(w.folder), folder: w.folder })),
			...cliWorktrees.length ? [{ label: vscode.l10n.t("Gemini CLI worktrees"), kind: vscode.QuickPickItemKind.Separator }, ...cliWorktrees.map(folder => ({ label: path.basename(folder), description: vscode.l10n.t("gemini --worktree, in {0}", tildify(path.dirname(path.dirname(path.dirname(folder))))), folder }))] : [],
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			{ label: `$(new-folder) ${addWorkspace}` },
		];
		const pick = await vscode.window.showQuickPick(picks, { title: vscode.l10n.t("New Agent"), placeHolder: vscode.l10n.t("Which workspace should the agent work in?") });
		if (!pick) {
			return undefined;
		}
		return pick.folder ?? chooseFolder();
	}
}

/** A folder the user picks to add as a workspace, or with `open`, as Home's Open Folder... asks; undefined when dismissed. */
export async function chooseFolder(open = false): Promise<string | undefined> {
	const [uri] = await vscode.window.showOpenDialog({
		canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
		openLabel: open ? vscode.l10n.t("Open") : vscode.l10n.t("Add Workspace"),
		title: open ? vscode.l10n.t("Open a Folder for Agents") : vscode.l10n.t("Add a workspace for agents"),
	}) ?? [];
	return uri?.scheme === 'file' ? uri.fsPath : undefined;
}

/** The folder of the active editor, else the only open folder, else the one the user picks. */
async function reviewFolder(): Promise<string | undefined> {
	const active = vscode.window.activeTextEditor && vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri);
	const folders = vscode.workspace.workspaceFolders ?? [];
	if (active || folders.length <= 1) {
		return (active ?? folders[0])?.uri.fsPath;
	}
	return (await vscode.window.showWorkspaceFolderPick({ placeHolder: vscode.l10n.t("Review the changes in which folder?") }))?.uri.fsPath;
}

/** The folders under `<repository>/.gemini/worktrees/`, where `gemini --worktree` keeps its branches; none outside a repository. */
async function cliWorktreesOf(folder: string): Promise<string[]> {
	const repository = await repositoryRoot(folder);
	if (!repository) {
		return [];
	}
	const home = path.join(repository, '.gemini', 'worktrees');
	try {
		const entries = await fs.readdir(home, { withFileTypes: true });
		return entries.filter(entry => entry.isDirectory()).map(entry => path.join(home, entry.name));
	} catch {
		return [];
	}
}
