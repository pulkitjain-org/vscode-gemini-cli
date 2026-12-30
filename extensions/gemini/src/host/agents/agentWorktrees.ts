/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Agents' own branches: making a worktree (asking for its branch, or naming
// it free), running the repository's setup script in it, adding worktrees one
// at a time per repository (the one git lock, `inRepository`), and putting
// back folders Clean Up removed. A repository's own setup script runs only
// once the user allowed its content (`setupCommandFor`).

import * as path from 'node:path';
import * as vscode from 'vscode';
import { forgetSetup, rememberSetup } from '../../acp/setupLeftovers';
import { AgentRecord, AgentsModel } from '../../acp/agents';
import { isAgentBranchName, isValidBranchName } from '../../acp/branchNames';
import { errorMessage } from '../../acp/errors';
import { samePath } from '../../acp/fsUtil';
import { rememberSetupScript, scriptPreview, setupScriptConsent } from '../../acp/setupConsent';
import { AgentWorktree, branchExists, createWorktree, createWorktreeFrom, currentBranch, folderInRepository, freeBranchName, inRepository, mainRepository, pathExists, rebuildWorktree, repositoryRoot, restoreWorktree, runWorktreeSetup, setupScriptFile, TurnQueue, worktreeSetup } from '../../acp/worktrees';
import { configSection } from '../configuration';
import { showError } from '../errorNotice';

/** The hashes of the repository setup scripts the user chose to run without asking again; this machine's only. */
const allowedScriptsKey = 'gemini.setupScripts.allowed';

/** The consent dialogs open now, by script hash, so threads started together ask once. */
const askingConsent = new Map<string, Promise<boolean>>();

/** What the setup is for, which the dialog says. */
export type SetupPurpose = 'agent' | 'checks';

/**
 * The setup command for a new worktree of `repository`: the
 * `gemini.agents.worktreeSetup` command as set, or the repository's
 * `.gemini/worktree-setup.sh` once the user allowed its content (asked the
 * first time, and again whenever it changes). None in an untrusted
 * workspace, or when the user chose Don't Run.
 */
export async function setupCommandFor(repository: string, state: vscode.Memento | undefined, purpose: SetupPurpose = 'agent'): Promise<string | undefined> {
	if (!vscode.workspace.isTrusted) {
		return undefined;
	}
	const setup = await worktreeSetup(repository, vscode.workspace.getConfiguration(configSection).get<string>('agents.worktreeSetup'));
	if (!setup?.script) {
		return setup?.command;
	}
	const allowed = state?.get<string[]>(allowedScriptsKey) ?? [];
	const consent = setupScriptConsent(setup.script.content, allowed);
	if (!consent.needed) {
		return setup.command;
	}
	let asking = askingConsent.get(consent.hash);
	if (!asking) {
		asking = askSetupConsent(repository, setup.script.content, purpose).then(async answer => {
			if (answer === 'remember') {
				await state?.update(allowedScriptsKey, rememberSetupScript(state.get<string[]>(allowedScriptsKey) ?? [], consent.hash));
			}
			return answer !== 'no';
		}).finally(() => askingConsent.delete(consent.hash));
		askingConsent.set(consent.hash, asking);
	}
	return await asking ? setup.command : undefined;
}

/** The dialog before a repository's setup script runs, with the script in it. */
async function askSetupConsent(repository: string, content: string, purpose: SetupPurpose): Promise<'no' | 'once' | 'remember'> {
	const name = path.basename(repository);
	const script = setupScriptFile.split(path.sep).join('/');
	const preview = scriptPreview(content);
	const detail = [
		purpose === 'checks'
			? vscode.l10n.t("Run Checks runs {0} from {1} in the branch's new checkout. It runs in your shell, with your permissions.", script, name)
			: vscode.l10n.t("New agents on their own branch run {0} from {1}. It runs in your shell, with your permissions.", script, name),
		preview.moreLines ? `${preview.text}
${vscode.l10n.t("({0} more lines)", preview.moreLines)}` : preview.text,
		vscode.l10n.t("GeminiCode asks again only if the script changes."),
	].join('\n\n');
	const no: vscode.MessageItem = { title: vscode.l10n.t("Don't Run"), isCloseAffordance: true };
	const once: vscode.MessageItem = { title: vscode.l10n.t("Run Once") };
	const remember: vscode.MessageItem = { title: vscode.l10n.t("Run and Remember") };
	const choice = await vscode.window.showWarningMessage(vscode.l10n.t("Run this repository's setup script?"), { modal: true, detail }, no, once, remember);
	return choice === remember ? 'remember' : choice === once ? 'once' : 'no';
}

export class AgentWorktrees implements vscode.Disposable {

	/** Work that takes turns under a key of its own, such as a project's multi-repository thread folders. */
	private readonly queue = new TurnQueue();
	/** Threads whose cleaned-up folders are being put back, so two callers share one `git worktree add`. */
	private readonly restoringFolders = new Map<string, Promise<boolean>>();
	/** The setup scripts running now, by their worktree's folder: what stops each, and when it has ended. */
	private readonly setups = new Map<string, { stop(): void; readonly ended: Promise<unknown> }>();
	/** Output of worktree setup scripts, made the first time one runs. */
	private setupOutput: vscode.OutputChannel | undefined;

	/** What waits for a copy's agent to be recorded, to take the copy off the list of ones being set up. */
	private readonly awaitingRecord = new Set<vscode.Disposable>();

	/** `state` keeps the setup scripts the user allowed (`setupCommandFor`); `dataFolder` is where this app records its agents. */
	constructor(private readonly model: AgentsModel, private readonly state: vscode.Memento | undefined, private readonly dataFolder: string) { }

	/** Asks for a branch name and makes the agent's worktree; undefined when dismissed or failed (the failure is shown). */
	async ask(repository: string, folder: string): Promise<AgentWorktree | undefined> {
		const suggestion = `gemini/agent-${Math.random().toString(16).slice(2, 6)}`;
		const branch = await vscode.window.showInputBox({
			title: vscode.l10n.t("New Agent on Its Own Branch"),
			prompt: vscode.l10n.t("The agent works on this new branch, in its own copy of {0}. Merging brings its work into your branch.", path.basename(repository)),
			value: suggestion,
			valueSelection: [suggestion.indexOf('/') + 1, suggestion.length],
			validateInput: async value => {
				const name = value.trim();
				if (!isValidBranchName(name)) {
					return vscode.l10n.t("Enter a valid branch name.");
				}
				if (!isAgentBranchName(name)) {
					return vscode.l10n.t("Branches that start with review/ are the ones GeminiCode makes to review a merge request. Pick another name.");
				}
				return await branchExists(repository, name) ? vscode.l10n.t("A branch named {0} already exists.", name) : undefined;
			},
		});
		if (!branch?.trim()) {
			return undefined;
		}
		try {
			return await this.make(repository, branch.trim(), folder);
		} catch (err) {
			void showError(vscode.l10n.t("Could not create the agent's branch: {0}", errorMessage(err)));
			return undefined;
		}
	}

	/**
	 * Makes the agent's worktree on a new branch named `named`, or a free name
	 * like it; undefined when `folder` is not in a Git repository or the
	 * worktree could not be made (the user has been told).
	 */
	async makeFree(folder: string, named: string): Promise<AgentWorktree | undefined> {
		const repository = await repositoryRoot(folder);
		if (!repository) {
			void showError(vscode.l10n.t("{0} is not in a Git repository, so the agent can't have its own branch.", path.basename(folder)));
			return undefined;
		}
		try {
			return await this.make(repository, named, folder, true);
		} catch (err) {
			void showError(vscode.l10n.t("Could not create the agent's branch: {0}", errorMessage(err)));
			return undefined;
		}
	}

	/**
	 * Makes the agent's worktree, then runs the repository's setup in it (`gemini.agents.worktreeSetup`,
	 * else `.gemini/worktree-setup.sh`), such as installing packages or copying .env. A failed setup is
	 * reported with its output, but the agent still starts: the branch is there either way.
	 * With `free`, `branch` is a name to start from: a free one like it is picked, in the same turn of
	 * the repository's git lock as the worktree is added, so two starts can't pick the same name.
	 */
	make(repository: string, branch: string, folder: string, free = false): Thenable<AgentWorktree> {
		return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Creating the agent's branch..."), cancellable: true }, async (progress, token) => {
			const subfolder = await folderInRepository(folder);
			const worktree = await inRepository(repository, async () => createWorktree(repository, free ? await freeBranchName([repository], branch) : branch, subfolder));
			await this.setUp(repository, worktree, progress, token);
			return worktree;
		});
	}

	/**
	 * Makes a fork's worktree on branch `branch` from what `parent` (its
	 * parent's folder) has checked out, with the parent's uncommitted changes,
	 * then runs the repository's setup in it, as {@link make} does. Rejects
	 * when it can't be made; nothing is left behind then.
	 */
	makeFrom(parent: string, branch: string): Thenable<AgentWorktree> {
		return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Creating the fork's branch {0}...", branch), cancellable: true }, async (progress, token) => {
			const repository = await mainRepository(parent);
			const subfolder = await folderInRepository(parent);
			const worktree = await inRepository(repository, () => createWorktreeFrom(parent, branch, subfolder));
			await this.setUp(repository, worktree, progress, token);
			return worktree;
		});
	}

	/** Runs the repository's setup in a worktree just made, under the notification that made it; nothing when the repository has none or the user cancelled. */
	private async setUp(repository: string, worktree: AgentWorktree, progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken): Promise<void> {
		const command = await this.setupCommand(repository);
		if (command && !token.isCancellationRequested) {
			// Listed while the script runs: a window that ends before the agent is recorded leaves a copy the next start removes.
			await rememberSetup(worktree.folder, repository, worktree.branch, this.dataFolder).catch(() => undefined);
			progress.report({ message: vscode.l10n.t("Running the setup script...") });
			await this.runSetup(command, worktree, repository, worktree.branch, token);
			this.forgetOnceRecorded(worktree.folder);
		}
	}

	/**
	 * Takes `folder` off the list of copies being set up as soon as an agent has it. Left listed, it would
	 * look like a leftover to any start that does not know the agent. A copy no agent takes within a
	 * minute stays listed, for the next start to remove.
	 */
	private forgetOnceRecorded(folder: string): void {
		const recorded = () => this.model.agents.some(record => [record.worktree?.folder, ...(record.repos ?? []).map(repo => repo.folder)].some(each => !!each && samePath(each, folder)));
		const waiting = new vscode.Disposable(() => {
			listener.dispose();
			clearTimeout(timer);
			this.awaitingRecord.delete(waiting);
		});
		const check = () => {
			if (recorded()) {
				waiting.dispose();
				void forgetSetup(folder).catch(() => undefined);
			}
		};
		const listener = this.model.onDidChange(check);
		const timer = setTimeout(() => waiting.dispose(), 60_000);
		this.awaitingRecord.add(waiting);
		check();
	}

	/** The repository's setup command for a new worktree, asking first for a repository's own script; none in an untrusted workspace. */
	setupCommand(repository: string): Promise<string | undefined> {
		return setupCommandFor(repository, this.state);
	}

	/**
	 * Runs the repository's setup in a thread's new worktree, behind a
	 * notification; resolves when it ends, however it ends. `command` is the
	 * one the caller already has, so the user isn't asked twice.
	 */
	async setUpThread(repository: string, worktree: AgentWorktree, command?: string): Promise<void> {
		command ??= await this.setupCommand(repository).catch(() => undefined);
		if (!command) {
			return;
		}
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Setting up the thread's branch {0}...", worktree.branch), cancellable: true },
			(_progress, token) => this.runSetup(command, worktree, repository, worktree.branch, token)).then(undefined, () => undefined);
	}

	/**
	 * Picks a free branch name and adds its worktree, in one turn of the
	 * repository's git lock: threads started together could otherwise pick the same name.
	 */
	async addThreadWorktree(repository: string, named: string, folder: string): Promise<AgentWorktree> {
		const subfolder = await folderInRepository(folder);
		return inRepository(repository, async () => createWorktree(repository, await freeBranchName([repository], named), subfolder));
	}

	/** Runs `task` once the last one queued under `key` has ended; for git work in a repository, use `inRepository`. */
	inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
		return this.queue.run(key, task);
	}

	/**
	 * Puts back the copies Clean Up removed from a merged thread: from its
	 * branch where that is still there, else as a new copy on a new branch of
	 * the same name; resolves whether the thread has a folder to run in.
	 */
	restoreFolder(id: string): Promise<boolean> {
		const pending = this.restoringFolders.get(id);
		if (pending) {
			return pending;
		}
		const restoring = (async () => {
			const record = this.model.agent(id);
			const workspace = record && this.model.workspace(record.workspaceId);
			if (!record || !workspace) {
				return false;
			}
			if (!record.worktree) {
				return true;
			}
			const trees = await this.threadWorktrees(record);
			const back = await Promise.all(trees.map(async ({ repository, worktree }) => {
				if (await restoreWorktree(repository, worktree).catch(() => false)) {
					return true;
				}
				// Clean Up removed the branch with the copy, all of it merged or taken: a new copy, on a new branch of the same name, from what the repository has checked out.
				if (record.project?.role !== 'thread' || await branchExists(repository, worktree.branch).catch(() => true)) {
					return false;
				}
				return inRepository(repository, () => rebuildWorktree(repository, worktree)).then(async rebuilt => {
					this.model.rebuiltThreadCopy(id, rebuilt);
					// A new copy, so the repository's setup runs in it, as in the copy the thread started with.
					await this.setUpThread(repository, rebuilt);
					return true;
				}, () => false);
			}));
			// A thread in several repositories runs in its own folder, which Clean Up keeps; any repository that came back is enough to work in.
			return record.repos?.length ? back.some(Boolean) && await pathExists(record.worktree.folder) : back.every(Boolean);
		})().finally(() => this.restoringFolders.delete(id));
		this.restoringFolders.set(id, restoring);
		return restoring;
	}

	/**
	 * A new copy for a plain agent whose copy and branch were removed when its
	 * work was taken (`AgentRemoval.finishAgent`): the same branch name and
	 * folder, from what its workspace has checked out now. Asks first, since
	 * the agent then works again; resolves whether it has a copy to run in.
	 */
	async rebuildCopy(id: string): Promise<boolean> {
		const record = this.model.agent(id);
		const workspace = record && this.model.workspace(record.workspaceId);
		const worktree = record?.worktree;
		if (!record || !workspace || !worktree || record.project || record.repos?.length || !record.resolved) {
			return false;
		}
		const repository = await repositoryRoot(workspace.folder);
		if (!repository || await branchExists(repository, worktree.branch) || await pathExists(worktree.folder)) {
			return false;
		}
		const into = await currentBranch(repository).catch(() => '');
		const start = vscode.l10n.t("Start a New Copy");
		const detail = record.resolved.kind === 'merged'
			? vscode.l10n.t("Its work was merged, and its copy and branch were removed. A new copy starts on a new branch {0} from {1}, as it is committed now. The chat carries on where it stopped.", worktree.branch, into)
			: vscode.l10n.t("You took its changes, and its copy and branch were removed. A new copy starts on a new branch {0} from {1}, as it is committed now: changes you took and have not committed yet are not in it. The chat carries on where it stopped.", worktree.branch, into);
		if (await vscode.window.showInformationMessage(vscode.l10n.t("Start a new copy for \"{0}\"?", record.title), { modal: true, detail }, start) !== start) {
			return false;
		}
		try {
			// As a new agent's copy is made (`make`): the branch, then the repository's setup script, which a failure of never holds up.
			const rebuilt = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Creating the agent's branch..."), cancellable: true }, async (progress, token) => {
				const made = await inRepository(repository, () => rebuildWorktree(repository, worktree));
				await this.setUp(repository, made, progress, token);
				return made;
			});
			this.model.rebuildCopy(id, rebuilt);
			return true;
		} catch (err) {
			void showError(vscode.l10n.t("Could not create the agent's branch: {0}", errorMessage(err)));
			return false;
		}
	}

	/** Each Git worktree an agent works in, with the repository it belongs to. */
	async threadWorktrees(record: AgentRecord): Promise<{ readonly repository: string; readonly worktree: AgentWorktree }[]> {
		if (record.repos?.length) {
			return record.repos.map(repo => ({ repository: repo.repository, worktree: repo }));
		}
		const workspace = this.model.workspace(record.workspaceId);
		if (!record.worktree || !workspace) {
			return [];
		}
		return [{ repository: await repositoryRoot(workspace.folder) ?? workspace.folder, worktree: record.worktree }];
	}

	/**
	 * Stops the setup scripts still running in `folder` or below it, with all
	 * they started, and resolves once they have ended: nothing of theirs
	 * writes there any more, so the folder can be removed.
	 */
	async stopSetups(folder: string): Promise<void> {
		const running = [...this.setups].filter(([each]) => each === folder || each.startsWith(folder + path.sep)).map(([, setup]) => setup);
		running.forEach(setup => setup.stop());
		await Promise.all(running.map(setup => setup.ended));
	}

	dispose(): void {
		this.setupOutput?.dispose();
		for (const waiting of [...this.awaitingRecord]) {
			waiting.dispose();
		}
	}

	/** Runs `command` in a new worktree, with its output in an output channel; a failure is reported, never thrown. */
	private async runSetup(command: string, worktree: AgentWorktree, repository: string, branch: string, token: vscode.CancellationToken): Promise<void> {
		this.setupOutput ??= vscode.window.createOutputChannel(vscode.l10n.t("Gemini Agent Copy Setup"));
		const output = this.setupOutput;
		output.appendLine(`$ ${command}    (${worktree.folder})`);
		const abort = new AbortController();
		const cancel = token.onCancellationRequested(() => abort.abort());
		const running = runWorktreeSetup(command, worktree, repository, text => output.append(text), abort.signal);
		const setup = { stop: () => abort.abort(), ended: running };
		this.setups.set(worktree.folder, setup);
		const code = await running.finally(() => {
			cancel.dispose();
			if (this.setups.get(worktree.folder) === setup) {
				this.setups.delete(worktree.folder);
			}
		});
		output.appendLine(code === 0 ? '' : vscode.l10n.t("Exited with {0}.", code));
		// Stopped by the user, or because its agent was removed: nothing to report.
		if (code !== 0 && !abort.signal.aborted) {
			const show = vscode.l10n.t("Show Output");
			void vscode.window.showWarningMessage(vscode.l10n.t("The setup script for {0} failed. The agent starts anyway.", branch), show).then(choice => choice === show && output.show());
		}
	}
}
