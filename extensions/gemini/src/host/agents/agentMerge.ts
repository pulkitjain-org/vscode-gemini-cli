/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Taking an agent's work by a merge (src/acp/take.ts): commits an
// agent's work on its own branch and merges the branch into what its
// workspace has checked out, after one question that names both branches and
// what the merge meets there, one repository at a time for a
// thread in several, never while the agent works and never twice at once. A
// fork whose parent works on a branch of its own asks which to merge into:
// the parent's branch, in the parent's folder, or what the workspace has.

import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AgentChanges } from '../../acp/agentChanges';
import type { AgentRecord, AgentsModel } from '../../acp/agents';
import { errorMessage } from '../../acp/errors';
import { samePath } from '../../acp/fsUtil';
import { mergeWouldOverwrite } from '../../acp/gitHead';
import { copySpent, intoDefault, takenIn, takeNotes, type TakeNote } from '../../acp/take';
import { AgentWorktree, commitAll, continueFrom, currentBranch, type inRepository, mergeBranch, mergeRefusal, mergeTargetStatus, repositoryRoot, worktreeStatus } from '../../acp/worktrees';
import type { ChatActivity } from '../chatController';
import { tildify } from '../displayText';
import { awaitCommitMessage, defaultBranch } from '../gitActions';
import { showError } from '../errorNotice';

/** What Merge Back needs of an agent running in this window. */
interface MergingAgent {
	readonly activity: ChatActivity;
	readonly changes: Pick<AgentChanges, 'clear'>;
}

export class AgentMerge {

	/** Agents being merged back, so a second Merge waits for the first. */
	private readonly merging = new Set<string>();

	constructor(
		private readonly model: AgentsModel,
		/** The agents running in this window. */
		private readonly live: ReadonlyMap<string, MergingAgent>,
		/** Removes the agent, its folder and, with `deleteBranch`, its branch. */
		private readonly removeAgent: (id: string, deleteBranch: boolean) => Promise<void>,
		/** The extension bundle's repository lock: this class loads from dist/agentWork.js, which has its own copy of the module. */
		private readonly lock: typeof inRepository,
		/** Writes a commit message for a folder's uncommitted work; undefined when it can't. */
		private readonly writeMessage?: (folder: string) => Promise<string | undefined>,
		/** Takes an agent's tried work back out of the user's checkout (`AgentTries.takeBack`); resolves whether it did. Without it, a merge over tried work is refused. */
		private readonly takeBack?: (id: string) => Promise<boolean>,
		/** The last result of the repository's checks on the agent's work, as Verify words it, for the question before a merge. */
		private readonly checks?: (id: string) => string | undefined,
		/** Take finishes a plain agent: removes its copy and branch and archives it, with its chat kept (`AgentRemoval.finishAgent`). */
		private readonly finish?: (id: string) => Promise<void>,
		/** Opens an agent's chat: where a merge that stopped on conflicts in that agent's copy is finished. */
		private readonly open?: (id: string) => void,
		/** Remove Agent as the list offers it, which names what the copy holds and asks: for a notice answered after the copy changed. */
		private readonly askRemove?: (id: string) => Promise<void>,
	) { }

	/** Agents whose merge the user chose to carry on from: their copy stays. Set while the question is answered, read once the merge is made. */
	private readonly keepAfterMerge = new Set<string>();

	/** Whether agent `id` is being merged back now. */
	isMerging(id: string): boolean {
		return this.merging.has(id);
	}

	/**
	 * Merges an agent's branch into the branch its workspace has checked out,
	 * committing its work first. A thread in several repositories merges one
	 * repository's worktree at a time: `repo`, or the one the user picks.
	 * Returns whether all of the agent's work is now merged.
	 */
	async mergeBack(id: string, repo?: string): Promise<boolean> {
		const record = this.model.agent(id);
		const workspace = record && this.model.workspace(record.workspaceId);
		if (!record || !workspace || !record.worktree) {
			return false;
		}
		if (record.repos?.length) {
			return this.mergeRepo(record, repo);
		}
		const worktree = record.worktree;
		const live = this.live.get(record.id);
		const stillWorking = () => {
			if (!live?.activity.busy) {
				return false;
			}
			void vscode.window.showInformationMessage(vscode.l10n.t("\"{0}\" is still working. Merge once it finishes.", record.title));
			return true;
		};
		if (stillWorking() || this.merging.has(record.id)) {
			return false;
		}
		this.merging.add(record.id);
		try {
			const checkedOut = await repositoryRoot(workspace.folder);
			if (!checkedOut) {
				throw new Error(vscode.l10n.t("{0} is no longer a Git repository.", workspace.folder));
			}
			const repository = await this.mergeTarget(record, checkedOut);
			if (!repository) {
				return false;
			}
			const merged = await this.mergeWorktree(record, repository, worktree, live, stillWorking);
			if (merged) {
				this.model.setResolved(record.id, 'merged');
				const into = await currentBranch(repository);
				if (this.finishes(record)) {
					await this.finishMerged(record, worktree, into);
				} else if (this.keepAfterMerge.delete(record.id) || !record.project) {
					// It carries on from the merged result, so what it does next is previewed and merged without the merged work again.
					const spent = copySpent(await worktreeStatus(worktree, into).catch(() => undefined));
					if (spent) {
						await this.lock([repository, worktree.folder], () => continueFrom(worktree, into)).catch(() => undefined);
					}
					void vscode.window.showInformationMessage(vscode.l10n.t("Merged {0} into {1}. The agent keeps its copy and branch, and carries on from {1}.", worktree.branch, into));
				} else {
					const done = vscode.l10n.t("Remove Agent and Branch");
					const keep = vscode.l10n.t("Keep Working");
					// The merge is done now, not when the notice is answered, which may be never.
					void Promise.resolve(vscode.window.showInformationMessage(vscode.l10n.t("Merged {0} into {1}.", worktree.branch, into), done, keep)).then(async choice => {
						// The notice may be answered hours later: what it offered is checked again against what the copy holds now.
						const now = this.model.agent(record.id);
						if (choice !== done || !now) {
							return;
						}
						const spent = !this.live.get(now.id)?.activity.busy && copySpent(await worktreeStatus(worktree, into).catch(() => undefined));
						await (spent || !this.askRemove ? this.removeAgent(now.id, true) : this.askRemove(now.id));
					});
				}
			}
			this.keepAfterMerge.delete(record.id);
			return merged;
		} finally {
			this.merging.delete(record.id);
		}
	}

	/**
	 * Where a fork's branch merges: what `checkedOut` (its workspace's
	 * repository) has, or its parent's branch in the parent's own folder, as
	 * the user picks when they differ. Undefined when dismissed, or when the
	 * parent is working (its folder must not change under its turn).
	 */
	private async mergeTarget(record: AgentRecord, checkedOut: string): Promise<string | undefined> {
		const parent = this.model.parentOf(record);
		const parentFolder = parent && this.model.folderOf(parent);
		const parentTop = parentFolder ? await repositoryRoot(parentFolder) : undefined;
		if (!parent || !parentTop || path.resolve(parentTop) === path.resolve(checkedOut)) {
			return checkedOut;
		}
		const [parentBranch, base] = await Promise.all([currentBranch(parentTop), currentBranch(checkedOut)]);
		const picked = await vscode.window.showQuickPick([
			{ label: vscode.l10n.t("Into {0}", parentBranch), description: vscode.l10n.t("the branch of \"{0}\", which it was forked from", parent.title), folder: parentTop },
			{ label: vscode.l10n.t("Into {0}", base), description: vscode.l10n.t("what {0} has checked out", path.basename(checkedOut)), folder: checkedOut },
		], { title: vscode.l10n.t("Merge \"{0}\"", record.title), placeHolder: vscode.l10n.t("Which branch to merge {0} into", record.worktree?.branch ?? '') });
		if (picked?.folder === parentTop && this.live.get(parent.id)?.activity.busy) {
			void vscode.window.showInformationMessage(vscode.l10n.t("\"{0}\" is working in that folder. Merge once it finishes.", parent.title));
			return undefined;
		}
		return picked?.folder;
	}

	/** Merges one repository of a thread in several; returns whether every repository's work is now merged. */
	private async mergeRepo(record: AgentRecord, key: string | undefined): Promise<boolean> {
		const live = this.live.get(record.id);
		const stillWorking = () => {
			if (!live?.activity.busy) {
				return false;
			}
			void vscode.window.showInformationMessage(vscode.l10n.t("\"{0}\" is still working. Merge once it finishes.", record.title));
			return true;
		};
		if (stillWorking() || this.merging.has(record.id)) {
			return false;
		}
		const open = (record.repos ?? []).filter(repo => !repo.merged);
		let target = open.find(repo => repo.key === key);
		if (!target && !key) {
			if (open.length === 1) {
				target = open[0];
			} else {
				const picked = await vscode.window.showQuickPick(open.map(repo => ({ label: repo.key, description: tildify(repo.repository), repo })), { title: vscode.l10n.t("Merge"), placeHolder: vscode.l10n.t("Which repository's work to merge") });
				target = picked?.repo;
			}
		}
		if (!target) {
			return false;
		}
		this.merging.add(record.id);
		try {
			if (!await this.mergeWorktree(record, target.repository, target, live, stillWorking)) {
				return false;
			}
			const repos = (this.model.agent(record.id)?.repos ?? []).map(repo => repo.key === target.key ? { ...repo, merged: true } : repo);
			this.model.setRepos(record.id, repos);
			// Resolved once no repository has work left to merge.
			const left = await Promise.all(repos.filter(repo => !repo.merged).map(async repo => {
				const status = await worktreeStatus(repo, await currentBranch(repo.repository)).catch(() => undefined);
				return !!status && (status.commits !== 0 || status.uncommitted > 0);
			}));
			const into = await currentBranch(target.repository).catch(() => '');
			void vscode.window.showInformationMessage(vscode.l10n.t("Merged {0} into {1} in {2}.", target.branch, into, target.key));
			return !left.some(Boolean);
		} finally {
			this.merging.delete(record.id);
		}
	}

	/**
	 * Whether `repository` is free of the agent's tried work: it is, or the
	 * user chose Take Back and Merge and it was taken back. Without a way to
	 * take it back, the merge is refused with the reason.
	 */
	private async untried(record: AgentRecord, repository: string): Promise<boolean> {
		const tried = this.model.agent(record.id)?.tried;
		if (tried?.state !== 'trying' || !tried.repos.some(repo => samePath(repo.repository, repository))) {
			return true;
		}
		if (!this.takeBack) {
			void vscode.window.showWarningMessage(vscode.l10n.t("You're previewing the changes from \"{0}\" in {1}. Stop the preview or take them first, then merge.", record.title, path.basename(repository)));
			return false;
		}
		const back = vscode.l10n.t("Stop Preview and Merge");
		const choice = await vscode.window.showWarningMessage(vscode.l10n.t("You're previewing the changes from \"{0}\" in {1}.", record.title, path.basename(repository)), { modal: true, detail: vscode.l10n.t("The merge brings the same work in as commits, so the preview is taken out of your checkout first. Edits you made in its files stay as yours.") }, back);
		return choice === back && await this.takeBack(record.id);
	}

	/** Whether a merge of `record`'s work ends with its copy and branch removed: a plain agent, or a fork, whose user did not choose to carry on. A project's threads are cleaned up from their project. */
	private finishes(record: AgentRecord): boolean {
		return !!this.finish && !record.project && !record.repos?.length && !this.keepAfterMerge.has(record.id);
	}

	/** After a merge: removes the agent's copy and branch and archives it, unless the copy holds something the merge did not take. */
	private async finishMerged(record: AgentRecord, worktree: AgentWorktree, into: string): Promise<void> {
		// A turn or a hand edit since the question may have left something in the copy: then nothing is removed.
		const status = await worktreeStatus(worktree, into).catch(() => undefined);
		if (!copySpent(status)) {
			void vscode.window.showInformationMessage(vscode.l10n.t("Merged {0} into {1}. The agent's copy holds changes made since, so it and its branch stay.", worktree.branch, into));
			return;
		}
		await this.finish?.(record.id);
		void vscode.window.showInformationMessage(vscode.l10n.t("Merged {0} into {1}. The agent's copy and its branch were removed, and \"{2}\" is under Archived with its chat.", worktree.branch, into, record.title));
	}

	/** The agent whose own copy `repository` is, when `record` is a fork merging into the branch of the agent it came from; undefined for the user's folder. */
	private async copyOwner(record: AgentRecord, repository: string): Promise<AgentRecord | undefined> {
		const parent = this.model.parentOf(record);
		const folder = parent?.worktree && this.model.folderOf(parent);
		const top = folder ? await repositoryRoot(folder) : undefined;
		return parent && top && samePath(top, repository) ? parent : undefined;
	}

	/** One line of the question before a merge (`takeNotes`); `owner` names the agent whose copy the merge goes into, when it is not the user's folder. */
	private noteLine(note: TakeNote, record: AgentRecord, into: string, owner?: string): string {
		switch (note.kind) {
			case 'commits':
				return note.count === 1 ? vscode.l10n.t("1 commit") : note.count ? vscode.l10n.t("{0} commits", note.count) : vscode.l10n.t("commits that could not be counted against {0}", into);
			case 'uncommitted':
				return note.count === 1 ? vscode.l10n.t("1 changed file not committed yet; it is committed first, with a message written from the change (or \"{0}\")", record.title)
					: vscode.l10n.t("{0} changed files not committed yet; they are committed first, with a message written from the changes (or \"{1}\")", note.count, record.title);
			case 'moved':
				return note.count === 1 ? vscode.l10n.t("{0} has 1 commit made since the agent started; the merge joins it with the agent's work.", into)
					: vscode.l10n.t("{0} has {1} commits made since the agent started; the merge joins them with the agent's work.", into, note.count);
			case 'dirty':
				if (owner) {
					return vscode.l10n.t("The copy of \"{0}\" has other uncommitted changes, which the merge leaves alone.", owner);
				}
				return note.count === 1 ? vscode.l10n.t("Your folder has 1 file with uncommitted changes of your own. The merge leaves it alone, and stops if it would overwrite it.")
					: vscode.l10n.t("Your folder has {0} files with uncommitted changes of your own. The merge leaves them alone, and stops if it would overwrite one.", note.count);
			case 'default':
				return vscode.l10n.t("{0} is this repository's default branch.", into);
		}
	}

	/** Asks, commits the worktree's work and merges its branch into `repository`'s; returns whether it merged. Reports failures itself. */
	private async mergeWorktree(record: AgentRecord, repository: string, worktree: AgentWorktree, live: MergingAgent | undefined, stillWorking: () => boolean): Promise<boolean> {
		try {
			const refusal = await mergeRefusal(repository);
			if (refusal) {
				void vscode.window.showWarningMessage(refusal === 'detached'
					? vscode.l10n.t("{0} has no branch checked out, so {1} cannot be merged into it. Check out a branch first.", path.basename(repository), worktree.branch)
					: vscode.l10n.t("{0} is in the middle of a {1}. Finish or abort it before merging {2}.", path.basename(repository), refusal, worktree.branch));
				return false;
			}
			// Work is taken once: what the user took as their own uncommitted changes is on the branch as commits too.
			if (takenIn(this.model.agent(record.id)?.tried, repository)) {
				const scm = vscode.l10n.t("Open Source Control");
				void Promise.resolve(vscode.window.showInformationMessage(
					vscode.l10n.t("You already took changes from \"{0}\" into {1}, as your own uncommitted changes.", record.title, path.basename(repository)),
					{ modal: true, detail: vscode.l10n.t("Merging {0} would bring the same work in a second time, as commits. Commit what you took in Source Control. For work the agent did since, use Preview in Workspace, then Take Changes.", worktree.branch) },
					scm)).then(choice => choice === scm && vscode.commands.executeCommand('workbench.view.scm'));
				return false;
			}
			// Its work tried in this checkout would be in the merge's way ("local changes would be overwritten"): taken back first, or the merge waits.
			if (!await this.untried(record, repository)) {
				return false;
			}
			const into = await currentBranch(repository);
			const [status, target, mainBranch, overwrite, owner] = await Promise.all([
				worktreeStatus(worktree, into), mergeTargetStatus(repository, worktree.branch, into), defaultBranch(repository).catch(() => undefined),
				mergeWouldOverwrite(repository, worktree.branch, worktree.folder).catch(() => []), this.copyOwner(record, repository),
			]);
			if (!status.uncommitted && status.commits === 0) {
				void vscode.window.showInformationMessage(vscode.l10n.t("{0} has nothing to merge into {1}.", worktree.branch, into));
				return false;
			}
			// Git would refuse with "local changes would be overwritten". In the user's own folder that work is theirs to commit or put aside; said before the merge, in plain words.
			if (overwrite.length && !owner) {
				const scm = vscode.l10n.t("Open Source Control");
				const message = vscode.l10n.t("{0} can't take {1} yet: the merge would overwrite your uncommitted changes to {2}.", into, worktree.branch, fileNames(overwrite));
				void Promise.resolve(vscode.window.showWarningMessage(message, { modal: true, detail: vscode.l10n.t("Commit them or put them aside, then merge. Preview in Workspace works meanwhile.") }, scm))
					.then(choice => choice === scm && vscode.commands.executeCommand('workbench.view.scm'));
				return false;
			}
			// In the copy of the agent a fork came from, those files are that agent's own uncommitted work, which the fork started from: committed there first, as the fork's own is, so the two meet as commits.
			const ownerWritten = overwrite.length && owner ? this.writeMessage?.(repository).catch(() => undefined) : undefined;
			// Written from the uncommitted work while the user reads the question.
			const written = status.uncommitted ? this.writeMessage?.(worktree.folder).catch(() => undefined) : undefined;
			const facts = { into, defaultBranch: mainBranch, commits: status.commits, uncommitted: status.uncommitted, behind: target.behind, dirty: target.dirty };
			const first = overwrite.length && owner
				? vscode.l10n.t("\"{0}\" has uncommitted changes to {1}, which the merge would overwrite. They are committed on {2} first.", owner.title, fileNames(overwrite), into)
				: undefined;
			// What is committed first is no longer left alone.
			const notes = takeNotes(first ? { ...facts, dirty: 0 } : facts);
			const detail = [...notes.map(note => this.noteLine(note, record, into, owner?.title)), first, this.checks?.(record.id)].filter(Boolean).join('\n');
			const merge = vscode.l10n.t("Merge into {0}", into);
			// Taking finishes a plain agent: its copy and branch go with the merge, unless the user carries on with it.
			const finishing = !!this.finish && !record.project && !record.repos?.length;
			const carryOn = vscode.l10n.t("Merge and Keep the Agent");
			const ending = finishing ? vscode.l10n.t("Then the agent's copy and its branch {0} are removed, and the agent is archived with its chat. Opening it later starts a new copy.", worktree.branch) : undefined;
			const ask = intoDefault(facts) ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
			const answer = await ask(vscode.l10n.t("Merge {0} into {1}?", worktree.branch, into), { modal: true, detail: [detail, ending].filter(Boolean).join('\n') }, merge, ...finishing ? [carryOn] : []);
			if (answer !== merge && answer !== carryOn) {
				return false;
			}
			if (answer === carryOn) {
				this.keepAfterMerge.add(record.id);
			}
			// A turn may have started while the question was open; its edits are not done yet.
			if (stillWorking()) {
				return false;
			}
			// The commit and the merge take a turn of the repository's git lock, as worktree adds and pushes do.
			const result = await this.lock(repository, async () => {
				if (first && owner) {
					await commitAll(repository, await awaitCommitMessage(ownerWritten, owner.title));
				}
				if (status.uncommitted) {
					await commitAll(worktree.folder, await awaitCommitMessage(written, record.title));
					// A thread in several repositories keeps the others' changes.
					live?.changes.clear(record.repos?.length ? worktree.folder : undefined);
				}
				return mergeBranch(repository, worktree.branch);
			});
			if (result.kind === 'conflicts' && owner) {
				// The merge stopped in another agent's copy, which Source Control does not show: that agent finishes it.
				const openAgent = vscode.l10n.t("Open the Agent");
				const message = vscode.l10n.t("The merge into {0} stopped on conflicts in {1}. It is left in the copy of \"{2}\": open it and ask it to finish the merge.", into, fileNames(result.files), owner.title);
				if (await vscode.window.showWarningMessage(message, openAgent) === openAgent) {
					this.open?.(owner.id);
				}
				return false;
			}
			if (result.kind === 'conflicts') {
				const open = vscode.l10n.t("Open Source Control");
				const message = result.files.length === 1
					? vscode.l10n.t("{0} conflicts with {1}. Finish the merge in Source Control.", result.files[0], into)
					: vscode.l10n.t("{0} files conflict with {1}. Finish the merge in Source Control.", result.files.length, into);
				if (await vscode.window.showWarningMessage(message, open) === open) {
					await vscode.commands.executeCommand('workbench.view.scm');
				}
				return false;
			}
			return true;
		} catch (err) {
			if (/Author identity unknown|Please tell me who you are/.test(errorMessage(err))) {
				void showError(vscode.l10n.t("Could not merge {0}: Git doesn't know your name and email yet. Set them with git config --global user.name and user.email, then try again.", worktree.branch));
				return false;
			}
			void showError(vscode.l10n.t("Could not merge {0}: {1}", worktree.branch, errorMessage(err)));
			return false;
		}
	}
}

/** Up to three files by name, then how many more, for a message. */
function fileNames(files: readonly string[]): string {
	const shown = files.slice(0, 3).map(file => path.basename(file)).join(', ');
	return files.length > 3 ? vscode.l10n.t("{0} and {1} more", shown, files.length - 3) : shown;
}
