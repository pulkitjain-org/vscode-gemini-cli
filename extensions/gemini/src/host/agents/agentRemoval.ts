/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Taking agents out of this window: Remove and its dialogs (forks,
// unreviewed changes, an agent's own branch), Remove's Archive, removing a
// workspace from the list, and the removal the team flows, Merge Back and
// Clean Up share (`removeAgentAndWorktree`). Loaded from dist/agentWork.js
// the first time an agent is removed; ending an agent's session, which every
// closed tab does, is agentStop.ts in the extension's own bundle.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AgentRecord, AgentsModel } from '../../acp/agents';
import { errorMessage } from '../../acp/errors';
import type { CheckpointStore } from '../../acp/checkpointStore';
import type { TranscriptStore } from '../../acp/transcriptStore';
import { forgetContainment } from '../../acp/containmentExclude';
import { samePath } from '../../acp/fsUtil';
import { AgentWorktree, commitAll, coordinatorHome, forgetApprovedTests, pathExists, removeThreadFolder, removeWorktree, repositoryRoot, threadsHome, uncommittedCount, worktreeStatus } from '../../acp/worktrees';
import type { AgentTerminals } from '../agentTerminals';
import { tildify } from '../displayText';
import type { Projects } from '../projects';
import type { AgentsView } from '../agentsView';
import { keepBranchLabel, removalDetail } from './removalWords';
import type { AgentFeatures } from './agentFeatures';
import type { AgentTree, AgentTreeNode } from './agentTree';
import type { LiveAgent } from './agentStart';
import type { AgentWorktrees } from './agentWorktrees';

/** How long a removed agent's running turn gets to end, and its command with it, before its folder is removed anyway. */
const turnEndMs = 3_000;

/** What removing and archiving agents reach into the Agents pane for. */
export interface AgentRemovalHost {
	readonly model: AgentsModel;
	/** The agents running in this window. */
	readonly live: ReadonlyMap<string, LiveAgent>;
	/** Ends the agent's session in this window and closes its tab; with `save`, keeps its conversation for later (agentStop.ts). */
	stop(id: string, save: boolean): void;
	readonly tree: Pick<AgentTree, 'view'>;
	readonly projects: Pick<Projects, 'threadRemoved'>;
	readonly transcripts: Pick<TranscriptStore, 'load' | 'save' | 'delete'>;
	readonly checkpointFiles: Pick<CheckpointStore, 'delete'>;
	readonly terminals: Pick<AgentTerminals, 'closeAgent'>;
	/** The pane's own surface: what activate sets on it (the browser, the team tools, the index), read when an agent goes. */
	readonly view: Pick<AgentsView, 'browser' | 'teamTools' | 'index' | 'endReadingFor'>;
	/** The agents' Files pages, once loaded, and Try in Workspace, loaded once first needed. */
	readonly features: Pick<AgentFeatures, 'loadedAgentFiles' | 'loadedSideChats' | 'forgetSideChats' | 'tries'>;
	readonly worktrees: Pick<AgentWorktrees, 'stopSetups'>;
	/** Keeps `folder`, which could not be removed, to try again at the next start (worktreeCleanup.ts). */
	rememberLeftover(folder: string): void;
	/** Forgets a removed folder's commands and skills, with their watchers (teamCommands.ts, whose store is the extension bundle's). */
	forgetFolder(cwd: string): void;
}

export class AgentRemoval {

	constructor(private readonly host: AgentRemovalHost) { }

	/**
	 * Forgets everything kept for agent `id` besides its record and its copy: its conversation and undo
	 * history, its pages and terminals, what the team tools and the index hold for it, and the second
	 * reader of its changes with the review that reader saved. Every way an agent goes ends here, so
	 * none leaves a part behind.
	 */
	private forgetAgent(id: string): void {
		const host = this.host;
		void host.transcripts.delete(id);
		void host.checkpointFiles.delete(id);
		host.view.browser?.closeAgent(id);
		host.features.loadedAgentFiles?.close(id);
		host.features.forgetSideChats(id);
		host.terminals.closeAgent(id);
		host.view.teamTools?.forgetAgent(id);
		host.view.index?.forgetAgent(id);
		void host.view.endReadingFor?.(id).catch(() => undefined);
	}

	/**
	 * What the copies of `record` hold that is not in what they were made from, for the question before
	 * a removal: the words for it (empty when there is nothing), and how many files are not committed.
	 */
	async copyWork(record: AgentRecord): Promise<{ readonly text: string; readonly uncommitted: number }> {
		const parts: { readonly key?: string; readonly worktree: AgentWorktree }[] = record.repos?.length ? record.repos.map(repo => ({ key: repo.key, worktree: repo })) : record.worktree ? [{ worktree: record.worktree }] : [];
		const statuses = await Promise.all(parts.map(part => worktreeStatus(part.worktree, part.worktree.base).catch(() => undefined)));
		const text = parts.map((part, i) => {
			const status = statuses[i];
			// A count git couldn't give (its base branch gone, say) is named as such, never as no work.
			const words = [
				status?.commits === 1 ? vscode.l10n.t("1 commit not in {0}", part.worktree.base) : status?.commits ? vscode.l10n.t("{0} commits not in {1}", status.commits, part.worktree.base)
					: !status || status.commits === undefined ? vscode.l10n.t("commits that could not be counted against {0}", part.worktree.base) : undefined,
				status?.uncommitted === 1 ? vscode.l10n.t("1 uncommitted changed file") : status?.uncommitted ? vscode.l10n.t("{0} uncommitted changed files", status.uncommitted) : undefined,
			].filter(Boolean).join(', ');
			return words && part.key ? `${part.key}: ${words}` : words;
		}).filter(Boolean).join('; ');
		return { text, uncommitted: statuses.reduce((sum, status) => sum + (status?.uncommitted ?? 0), 0) };
	}

	/**
	 * Commits what is not committed in each of `record`'s copies onto its branch, so that a branch
	 * kept when the copy is removed holds all of the agent's work. Rejects when a commit fails:
	 * the copy is then left as it is.
	 */
	private async commitCopies(record: AgentRecord): Promise<void> {
		const folders = record.repos?.length ? record.repos.filter(repo => !repo.merged).map(repo => repo.folder) : record.worktree ? [record.worktree.folder] : [];
		for (const folder of folders) {
			if (await pathExists(folder) && await uncommittedCount(folder)) {
				await commitAll(folder, vscode.l10n.t("Work in progress: {0}", record.title));
			}
		}
	}

	/** Removes the agent, its worktree folder and, with `deleteBranch`, its branch; a branch that stays first gets what was not committed. */
	async removeAgentAndWorktree(id: string, deleteBranch: boolean): Promise<void> {
		const host = this.host;
		// Its work tried in the user's checkout stays theirs or is taken back first, as they say.
		if (host.model.agent(id)?.tried?.state === 'trying' && !await host.features.tries.beforeRemove(id)) {
			return;
		}
		// What Discard Changes saved of its folder goes with it.
		if (host.model.agent(id)?.worktree) {
			await host.features.tries.forget(id);
		}
		const record = host.model.agent(id);
		const workspace = record && host.model.workspace(record.workspaceId);
		if (record?.worktree) {
			// Nothing may still write in its folder, or git removes only part of it: its setup script ends, then its turn and the command that runs.
			await host.worktrees.stopSetups(record.worktree.folder);
			const live = host.live.get(id);
			if (live?.activity.busy) {
				await Promise.race([
					new Promise<void>(resolve => {
						const listener = live.controller.onDidChangeActivity(activity => {
							if (!activity.busy) {
								listener.dispose();
								resolve();
							}
						});
						void live.session.cancel();
					}),
					new Promise(resolve => setTimeout(resolve, turnEndMs)),
				]);
			}
		}
		if (record?.worktree && !deleteBranch) {
			// The branch stays to hold the work: so it holds all of it, the files not yet committed included.
			try {
				await this.commitCopies(record);
			} catch (err) {
				void vscode.window.showErrorMessage(vscode.l10n.t("\"{0}\" was not removed: its uncommitted files could not be committed to its branch, and removing its folder would lose them. {1}", record.title, errorMessage(err)));
				return;
			}
		}
		this.host.stop(id, false);
		if (record) {
			this.forkGone(record);
			host.projects.threadRemoved(record);
		}
		host.model.removeAgent(id);
		this.forgetAgent(id);
		if (record) {
			await this.removeCopy(record, workspace?.folder, deleteBranch, (folder, err) => vscode.l10n.t("The agent was removed, but its folder {0} could not be: {1} GeminiCode tries again when it next starts.", tildify(folder), errorMessage(err)));
		}
	}

	/**
	 * Take finishes a plain agent on its own branch: its copy and its branch
	 * are removed and the agent is archived, with its chat kept, in one step.
	 * Opening it later starts a new copy (`AgentWorktrees.rebuildCopy`).
	 * Callers make sure the copy holds nothing its target lacks (`copySpent`).
	 */
	async finishAgent(id: string): Promise<void> {
		const host = this.host;
		const record = host.model.agent(id);
		if (!record?.worktree || record.project || record.repos?.length) {
			return;
		}
		// What Discard Changes saved of its copy goes with it.
		await host.features.tries.forget(id);
		await host.worktrees.stopSetups(record.worktree.folder);
		// Its session ends with the chat saved, and its side pages close: nothing may still write in the copy.
		this.archiveAgent(id);
		host.view.browser?.closeAgent(id);
		host.features.loadedAgentFiles?.close(id);
		host.features.loadedSideChats?.close(id);
		host.terminals.closeAgent(id);
		// The second reader of its changes read a copy that is going: it goes too, with the review it saved.
		void host.view.endReadingFor?.(id).catch(() => undefined);
		await this.removeCopy(record, host.model.workspace(record.workspaceId)?.folder, true, (folder, err) => vscode.l10n.t("The agent's work is taken, but its copy {0} could not be removed: {1} GeminiCode tries again when it next starts.", tildify(folder), errorMessage(err)));
	}

	/** Removes an agent's worktree folder and, with `deleteBranch`, its branch, with what was kept for the folder; `workspaceFolder` is its workspace's, and `failed` words what the user is told when the folder could not go. */
	private async removeCopy(record: AgentRecord, workspaceFolder: string | undefined, deleteBranch: boolean, failed: (folder: string, err: unknown) => string): Promise<void> {
		const host = this.host;
		const folder = record.worktree?.folder;
		const repository = workspaceFolder && (await repositoryRoot(workspaceFolder) ?? workspaceFolder);
		if (folder && (record.repos?.length || repository)) {
			await (record.repos?.length ? removeThreadFolder(record.repos, folder, deleteBranch) : removeWorktree(repository!, record.worktree!, deleteBranch)).catch(err => {
				// Remembered, so the next start tries again and Clean Up lists it.
				host.rememberLeftover(folder);
				void vscode.window.showWarningMessage(failed(folder, err));
			});
		}
		const places = record.repos?.length ? record.repos : repository && record.worktree ? [{ repository, branch: record.worktree.branch }] : [];
		// The agent is gone and its branch stays: the tests approved for it were the agent's. And the last contained copy takes its line of info/exclude along.
		// Per repository: another repository's contained agent keeps nothing in this one's file.
		const contained = await Promise.all(host.model.agents.filter(other => other.id !== record.id && other.contained).map(async other => {
			const folder = host.model.workspace(other.workspaceId)?.folder;
			return folder && (await repositoryRoot(folder) ?? folder);
		}));
		await Promise.all(places.map(async place => {
			if (!deleteBranch) {
				await forgetApprovedTests(place.repository, place.branch);
			}
			if (!contained.some(folder => folder && samePath(folder, place.repository))) {
				await forgetContainment(place.repository).catch(() => undefined);
			}
		}));
		if (record.worktree) {
			// The worktree is gone: its index with it, and the watchers on its commands and skills.
			host.forgetFolder(record.worktree.cwd);
			host.forgetFolder(record.worktree.folder);
			void host.view.index?.remove(record.worktree.cwd).catch(() => undefined);
		}
	}

	/** The fork's card in its parent's chat says it was removed. */
	private forkGone(record: AgentRecord): void {
		const parent = this.host.model.parentOf(record);
		if (parent) {
			this.host.live.get(parent.id)?.controller.forkRemoved(record.id);
		}
	}

	async removeAgent(node: AgentTreeNode | undefined): Promise<void> {
		const host = this.host;
		node ??= host.tree.view.selection[0];
		if (node?.kind !== 'agent') {
			return;
		}
		if (node.record.project?.role === 'coordinator') {
			await this.removeProject(node.record);
			return;
		}
		// Its forks go too, or stay as agents of their own, as the user says.
		const forks = host.model.forksOf(node.record.id);
		if (forks.length) {
			const keep = vscode.l10n.t("Keep the Forks");
			const removeToo = vscode.l10n.t("Remove the Forks Too");
			const choice = await vscode.window.showWarningMessage(
				forks.length === 1 ? vscode.l10n.t("\"{0}\" has a fork, \"{1}\". Remove it too?", node.record.title, forks[0].title) : vscode.l10n.t("\"{0}\" has {1} forks. Remove them too?", node.record.title, forks.length),
				{ modal: true, detail: vscode.l10n.t("Kept forks stay as agents of their own, with their branches and conversations. Each fork removed asks about its own branch.") },
				keep, removeToo);
			if (!choice) {
				return;
			}
			if (choice === removeToo) {
				for (const fork of forks) {
					const folder = host.model.folderOf(fork);
					if (folder) {
						await this.removeAgent({ kind: 'agent', record: fork, folder });
					}
				}
			}
		}
		const remove = vscode.l10n.t("Remove");
		const worktree = host.model.agent(node.record.id)?.worktree;
		if (worktree) {
			await this.removeWorktreeAgent(node.record, worktree);
			return;
		}
		// Its change list goes with it, so name what still waits for Keep or Undo.
		const unreviewed = (host.live.get(node.record.id)?.changes.files ?? (await host.transcripts.load(node.record.id)).changes).map(file => path.basename(file.path));
		const names = unreviewed.length > 5 ? `${unreviewed.slice(0, 5).join(', ')}, …` : unreviewed.join(', ');
		const detail = unreviewed.length === 1 ? vscode.l10n.t("1 file still has changes to review: {0}.", names)
			: unreviewed.length ? vscode.l10n.t("{0} files still have changes to review: {1}.", unreviewed.length, names) : undefined;
		const archive = vscode.l10n.t("Archive");
		const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Remove the agent \"{0}\"? This deletes its conversation and undo history.", node.record.title), { modal: true, detail }, archive, remove);
		if (answer === archive) {
			this.archiveAgent(node.record.id);
		} else if (answer === remove) {
			this.host.stop(node.record.id, false);
			this.forkGone(node.record);
			host.projects.threadRemoved(node.record);
			host.model.removeAgent(node.record.id);
			this.forgetAgent(node.record.id);
		}
	}

	/**
	 * Removes a project: each of its threads with its folder (and, if the user
	 * says, its branch), then the project chat and the project's own folder,
	 * with its settings and memory. Archive puts all of them aside instead.
	 */
	private async removeProject(record: AgentRecord): Promise<void> {
		const host = this.host;
		const threads = host.model.threadsOf(record.id);
		const archive = vscode.l10n.t("Archive");
		// What each thread's copy holds, by thread: the same counts the question for one agent gives.
		const works = await Promise.all(threads.map(async thread => ({ thread, work: await this.copyWork(thread) })));
		const uncommitted = works.reduce((sum, each) => sum + each.work.uncommitted, 0);
		const held = works.filter(each => each.work.text).map(each => vscode.l10n.t("\"{0}\": {1}", each.thread.title, each.work.text));
		const keepBranches = uncommitted ? vscode.l10n.t("Commit and Keep Branches") : vscode.l10n.t("Remove, Keep Branches");
		const deleteBranches = vscode.l10n.t("Remove and Delete Branches");
		const remove = vscode.l10n.t("Remove");
		const message = threads.length === 0 ? vscode.l10n.t("Remove the project \"{0}\"?", record.title)
			: threads.length === 1 ? vscode.l10n.t("Remove the project \"{0}\" and its thread?", record.title)
				: vscode.l10n.t("Remove the project \"{0}\" and its {1} threads?", record.title, threads.length);
		const detail = threads.length
			? [
				vscode.l10n.t("This deletes the project chat, its settings and memory, and each thread's chat and folder. Its threads' branches stay in your repositories unless you delete them too."),
				...held.length ? [vscode.l10n.t("Work on the threads' branches that is nowhere else:\n{0}", held.join('\n'))] : [],
				...uncommitted ? [vscode.l10n.t("Deleting the branches loses it. Keeping them commits the uncommitted files to each branch first.")] : held.length ? [vscode.l10n.t("Deleting the branches loses it.")] : [],
			].join('\n\n')
			: vscode.l10n.t("This deletes the project chat, its settings and memory.");
		const answer = await vscode.window.showWarningMessage(message, { modal: true, detail }, archive, ...threads.length ? [deleteBranches, keepBranches] : [remove]);
		if (!answer) {
			return;
		}
		if (answer === archive) {
			for (const thread of threads) {
				this.archiveAgent(thread.id);
			}
			this.archiveAgent(record.id);
			return;
		}
		for (const thread of threads) {
			await this.removeAgentAndWorktree(thread.id, answer === deleteBranches);
			if (host.model.agent(thread.id)) {
				// A thread whose tried work the user chose to keep trying stays, or one whose files could not be committed, and so does its project.
				return;
			}
		}
		this.host.stop(record.id, false);
		host.model.removeAgent(record.id);
		this.forgetAgent(record.id);
		for (const folder of [coordinatorHome(record.id), threadsHome(record.id)]) {
			await fs.rm(folder, { recursive: true, force: true }).catch(err =>
				vscode.window.showWarningMessage(vscode.l10n.t("The project was removed, but its folder {0} could not be: {1}", tildify(folder), errorMessage(err))));
		}
	}

	/**
	 * Remove's Archive: the agent leaves the pane's list and Home for its
	 * workspace's Archived row, keeping its chat, undo history and branch.
	 * Its session ends, with the chat saved; opening it brings it back.
	 */
	archiveAgent(id: string): void {
		this.host.stop(id, true);
		this.host.model.archive(id);
	}

	private async removeWorktreeAgent(record: AgentRecord, worktree: AgentWorktree): Promise<void> {
		const work = await this.copyWork(record);
		const detail = removalDetail(worktree.branch, work);
		const deleteBranch = vscode.l10n.t("Remove and Delete Branch");
		const keepBranch = keepBranchLabel(work.uncommitted);
		const archive = vscode.l10n.t("Archive");
		const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Remove the agent \"{0}\" and its folder?", record.title), { modal: true, detail }, archive, deleteBranch, keepBranch);
		if (answer === archive) {
			this.archiveAgent(record.id);
		} else if (answer) {
			await this.removeAgentAndWorktree(record.id, answer === deleteBranch);
		}
	}

	async removeWorkspace(node: AgentTreeNode | undefined): Promise<void> {
		const host = this.host;
		if (node?.kind !== 'workspace' || !node.record) {
			return;
		}
		const remove = vscode.l10n.t("Remove");
		const count = host.model.agentsIn(node.record.id).length;
		const message = count
			? vscode.l10n.t("Remove {0} and its {1} agents from the list? The folder itself is not changed.", path.basename(node.folder), count)
			: vscode.l10n.t("Remove {0} from the list? The folder itself is not changed.", path.basename(node.folder));
		const copies = host.model.agentsIn(node.record.id).filter(a => a.worktree);
		const detail = copies.length ? vscode.l10n.t("Agents with a copy of their own: a copy that holds no work is removed with its branch. One that holds work has its uncommitted files committed to its branch, which stays in your repository, and its folder removed.") : undefined;
		if (await vscode.window.showWarningMessage(message, { modal: true, detail }, remove) !== remove) {
			return;
		}
		// Their copies first, while the list still says whose they are: a record dropped with its folder left is a copy nothing owns.
		for (const agent of copies) {
			const work = await this.copyWork(agent);
			await this.removeAgentAndWorktree(agent.id, !work.text);
		}
		const left = host.model.agentsIn(node.record.id).filter(a => a.worktree);
		if (left.length) {
			// A commit that failed, or a preview the user chose to keep open: said by that step. The folder stays listed with what could not go.
			return;
		}
		for (const agent of host.model.removeWorkspace(node.record.id)) {
			this.host.stop(agent.id, false);
			this.forgetAgent(agent.id);
		}
	}
}
