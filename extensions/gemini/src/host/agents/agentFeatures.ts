/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the Agents pane loads the first time it is needed: Merge Back's merge
// commits, Try in Workspace and Verify from dist/agentWork.js, Plan Review and the
// agents' Files pages from dist/pages.js. Each is made once, with what it
// asks of the pane, and disposed with the pane.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { agentFolder, AgentsModel } from '../../acp/agents';
import { writeCommitMessage } from '../../acp/commitMessage';
import { errorsNotice } from '../../acp/editorTools';
import { fileCommentsMessage, validComments } from '../../acp/fileComments';
import { runRisk } from '../../acp/riskyCommand';
import { readTeamDefaults } from '../../acp/teamDefaults';
import { inRepository, repositoryRoot } from '../../acp/worktrees';
import type { AgentsView } from '../agentsView';
import type { DiffPreview } from '../diffPreview';
import { agentColumn } from '../editorPlacement';
import { extensionChunk } from '../lazyFeature';
import type { Projects } from '../projects';
import type { AgentFilesPages } from '../agentFilesPage';
import type { SideChatPages } from '../sideChatPage';
import { sideChatsKey } from '../../acp/sideChats';
import type { PlanReviews } from '../planReviewPage';
import type { AgentMerge } from './agentMerge';
import type { AgentTries } from './agentTries';
import type { AgentRun } from './agentRun';
import type { AgentVerify, VerifyPlace } from './agentVerify';
import { AgentVerifyState } from './agentVerifyState';
import { configSection } from '../configuration';
import type { VerifyAction, VerifyView } from '../panelProtocol';
import { runActive } from '../../acp/run';
import type { RunPhase } from '../../acp/runPhase';
import type { VerifyResult } from '../../acp/verify';
import type { LiveAgent } from './agentStart';
import type { AgentTabs } from './agentTabs';

/** What the features loaded on demand ask of the Agents pane. */
export interface AgentFeaturesHost {
	readonly context: Pick<vscode.ExtensionContext, 'extensionUri' | 'workspaceState' | 'globalStorageUri' | 'globalState'>;
	readonly model: AgentsModel;
	/** The agents running in this window. */
	readonly live: ReadonlyMap<string, LiveAgent>;
	readonly projects: Pick<Projects, 'refreshThread' | 'setThreadKept' | 'threadChecked'>;
	readonly diffPreview: Pick<DiffPreview, 'show'>;
	/** The pane's own surface the features call back into. */
	readonly view: Pick<AgentsView, 'open' | 'direct' | 'focusedSource' | 'index' | 'teamTools' | 'readFor' | 'endReadingFor' | 'readChanges' | 'openChanges' | 'noteLessons'>;
	/** The pane's disposables, which a loaded feature joins. */
	readonly disposables: vscode.Disposable[];
	/** An agent started or ended a turn, for Plan Review. */
	readonly onDidChangeTurnEmitter: vscode.EventEmitter<string>;
	/** The agents' tabs: an agent's live chat, started without a tab when it has none in this window. */
	readonly tabs: Pick<AgentTabs, 'ensureLive'>;
	/** Removes the agent, its worktree folder and, with `deleteBranch`, its branch. */
	removeAgent(id: string, deleteBranch: boolean): Promise<void>;
	/** Removes a plain agent's copy and branch and archives it, once its work is taken (`AgentRemoval.finishAgent`). */
	finishAgent(id: string): Promise<void>;
	/** Remove Agent as the list offers it: says what the copy holds and asks before anything goes. */
	askRemoveAgent(id: string): Promise<void>;
	/** Redraws the list, or agent `id`'s row. */
	refresh(id?: string): void;
	log(message: string): void;
	/** Agent `id`'s try changed: the Changes panel's buttons follow it when it is in front. */
	tryChanged(id: string): void;
}

export class AgentFeatures {

	/** The rarely used tools (a project chat's strings, the design system's note), from dist/onDemand.js once first needed. */
	readonly onDemand = extensionChunk<typeof import('../../onDemand')>('onDemand');
	/** Merge Back's merge commits, Try in Workspace and Verify's runs, from dist/agentWork.js once first needed. */
	private readonly agentWork = extensionChunk<typeof import('../../agentWork')>('agentWork');
	private mergeLoaded: AgentMerge | undefined;
	private triesLoaded: AgentTries | undefined;
	/** Each tried agent's files the user edited and hasn't sent it, as AgentTries last said. */
	readonly triedEdits = new Map<string, readonly string[]>();
	/** Plan Review, from dist/pages.js the first time a plan is reviewed. */
	private readonly pages = extensionChunk<typeof import('../../pages')>('pages');
	private planReviewsLoaded: PlanReviews | undefined;
	private agentFilesLoaded: AgentFilesPages | undefined;
	private sideChatsLoaded: SideChatPages | undefined;
	/** What Verify knows of each agent; what runs the checks loads from dist/agentWork.js the first time they run. */
	readonly verifyState = new AgentVerifyState();
	private verifyLoaded: AgentVerify | undefined;
	/** What drives a Run between turns, from dist/agentWork.js with the first Run's first turn end. */
	private runLoaded: AgentRun | undefined;

	constructor(private readonly host: AgentFeaturesHost) { }

	/** The agents' Files pages, when loaded. */
	get loadedAgentFiles(): AgentFilesPages | undefined {
		return this.agentFilesLoaded;
	}

	/** Merge Back, when loaded. */
	get loadedMerge(): AgentMerge | undefined {
		return this.mergeLoaded;
	}

	get agentFiles(): AgentFilesPages {
		if (!this.agentFilesLoaded) {
			this.agentFilesLoaded = new (this.pages().AgentFilesPages)({
				extensionUri: this.host.context.extensionUri,
				state: this.host.context.workspaceState,
				folder: id => {
					const record = this.host.model.agent(id);
					const workspace = record && this.host.model.workspace(record.workspaceId);
					return record && workspace ? agentFolder(record, workspace.folder) : undefined;
				},
				copyBranch: id => this.host.model.agent(id)?.worktree?.branch,
				column: async id => {
					const live = this.host.live.get(id);
					return live ? agentColumn(id, live.panel) : vscode.ViewColumn.Active;
				},
				search: (id, query, limit) => this.host.live.get(id)?.files.search(query, limit) ?? Promise.resolve([]),
			});
			this.host.disposables.push(this.agentFilesLoaded);
		}
		return this.agentFilesLoaded;
	}

	/** The agents' Side Chat pages, when loaded. */
	get loadedSideChats(): SideChatPages | undefined {
		return this.sideChatsLoaded;
	}

	/** The agents' Side Chat pages, from dist/pages.js the first time one opens. */
	get sideChats(): SideChatPages {
		if (!this.sideChatsLoaded) {
			this.sideChatsLoaded = new (this.pages().SideChatPages)({
				extensionUri: this.host.context.extensionUri,
				state: this.host.context.workspaceState,
				column: async id => {
					const live = this.host.live.get(id);
					return live ? agentColumn(id, live.panel) : vscode.ViewColumn.Active;
				},
				chat: id => this.host.live.get(id)?.controller.side,
				showChat: id => void this.host.view.open(id),
				changed: id => this.host.live.get(id)?.controller.sideLinks.refresh(),
			});
			this.host.disposables.push(this.sideChatsLoaded);
		}
		return this.sideChatsLoaded;
	}

	/** Closes agent `id`'s Side Chat page and forgets its side chats, when the agent goes. */
	forgetSideChats(id: string): void {
		this.sideChatsLoaded?.close(id);
		void this.host.context.workspaceState.update(sideChatsKey(id), undefined);
	}

	get planReviews(): PlanReviews {
		if (!this.planReviewsLoaded) {
			this.planReviewsLoaded = new (this.pages().PlanReviews)({
				extensionUri: this.host.context.extensionUri,
				storageFolder: vscode.Uri.joinPath(this.host.context.globalStorageUri, 'planReviews').fsPath,
				globalState: this.host.context.globalState,
				title: id => this.host.model.agent(id)?.title,
				column: async id => {
					const live = this.host.live.get(id);
					return live ? agentColumn(id, live.panel) : vscode.ViewColumn.Active;
				},
				busy: id => !!this.host.live.get(id)?.activity.busy,
				canBuild: id => !!this.host.live.get(id)?.controller.canBuildPlan,
				// Waits for a running turn, as a queued message does; resolves once the message's own turn is over.
				send: (id, text) => new Promise<boolean>((settle, reject) => {
					const live = this.host.tabs.ensureLive(id);
					if (live) {
						live.controller.send(text, [], undefined, 'queue', { settle }).catch(reject);
					} else {
						settle(false);
					}
				}),
				build: async (id, text) => !!await this.host.live.get(id)?.controller.buildLatestPlan(text),
				showDiff: async (id, file, before) => {
					const now = await fs.promises.readFile(file, 'utf8').catch(() => '');
					const live = this.host.live.get(id);
					await this.host.diffPreview.show({ path: file, oldText: before, newText: now }, live ? { viewColumn: await agentColumn(id, live.panel) } : {});
				},
				onDidChangeAgent: this.host.onDidChangeTurnEmitter.event,
			});
			// The emitter is the pane's, disposed with it, not only once Plan Review has loaded.
			this.host.disposables.push(this.planReviewsLoaded);
		}
		return this.planReviewsLoaded;
	}

	/**
	 * Opens `file`, a Markdown file agent `id` wrote, beside its chat in the
	 * rich Markdown editor, where the user edits it in place and comments on it
	 * for the agent (the workbench's geminiMarkdownComments.ts takes the
	 * comments). False when the editor can't open, for the caller's fallback.
	 */
	async openMarkdown(id: string, file: string, preserveFocus: boolean): Promise<boolean> {
		const uri = vscode.Uri.file(file);
		const live = this.host.live.get(id);
		const viewColumn = live ? await agentColumn(id, live.panel) : vscode.ViewColumn.Active;
		// GeminiCode's workbench takes comments on the file from now on; outside it the editor has none.
		await Promise.resolve(vscode.commands.executeCommand('_gemini.markdownComments.allow', uri.toString(), id)).catch(() => undefined);
		try {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'vscode.markdown.editor', { viewColumn, preserveFocus, preview: true });
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * The comments the user left on a Markdown file agent `agent` wrote, from
	 * the workbench (`_gemini.sendFileComments`), as one message to that agent,
	 * after a running turn. The user's unsaved edits are saved first, so the
	 * agent revises what the user sees. Resolves whether the message reached
	 * the agent; when it didn't, the workbench puts the comments back.
	 */
	async sendFileComments(args: unknown): Promise<boolean> {
		const { agent, file, comments } = (args ?? {}) as { agent?: unknown; file?: unknown; comments?: unknown };
		const valid = validComments(comments);
		if (typeof agent !== 'string' || typeof file !== 'string' || !path.isAbsolute(file) || !valid.length) {
			return false;
		}
		const name = path.basename(file);
		if (!this.host.model.agent(agent)) {
			void vscode.window.showWarningMessage(vscode.l10n.t("The agent that wrote {0} was removed, so there's no one to send your comments to. They're back on the file.", name));
			return false;
		}
		let text = '';
		try {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
			if (document.isDirty) {
				await document.save();
			}
			text = document.getText();
		} catch {
			// A file that is gone still gets the comments, without quotes.
		}
		const message = fileCommentsMessage(name, text, valid, {
			intro: vscode.l10n.t("Revise {0} using my comments. Change only what they ask for, and keep any edits I made to it."),
			comments: vscode.l10n.t("Comments:"),
			onText: vscode.l10n.t("On \"{0}\" (line {1})"),
			onLine: vscode.l10n.t("At line {0}"),
		});
		const live = message ? this.host.tabs.ensureLive(agent) : undefined;
		if (!message || !live) {
			return false;
		}
		// Waits for a running turn, as Plan Review's comments do; resolves once the message's own turn is over.
		const sent = await new Promise<boolean>(settle => live.controller.send(message, [], undefined, 'queue', { settle }).catch(() => settle(false)));
		if (!sent) {
			void vscode.window.showWarningMessage(vscode.l10n.t("Your comments on {0} didn't go to Gemini: the turn before them was stopped or failed, or the message was taken out of the queue. They're back on the file: send them again when you're ready.", name));
		}
		return sent;
	}

	get merge(): AgentMerge {
		return this.mergeLoaded ??= new (this.agentWork().AgentMerge)(this.host.model, this.host.live, (id, deleteBranch) => this.host.removeAgent(id, deleteBranch), inRepository, folder => writeCommitMessage(folder, undefined, this.host.view.direct),
			// Take Back and Merge: tried work leaves the checkout quietly before the merge.
			id => this.tries.takeBack(id, true),
			// The checks' last result, in the question before the merge.
			id => this.verifyState.view(id, this.host.model.agent(id)?.testFirst)?.text,
			// Take finishes a plain agent: its copy and branch go, and it is archived.
			id => this.host.finishAgent(id),
			id => void this.host.view.open(id),
			id => this.host.askRemoveAgent(id));
	}

	get verify(): AgentVerify {
		if (!this.verifyLoaded) {
			const host = this.host;
			this.verifyLoaded = new (this.agentWork().AgentVerify)({
				state: this.verifyState,
				globalState: host.context.globalState,
				place: id => this.place(id),
				busy: id => !!host.live.get(id)?.activity.busy,
				testFirst: id => host.model.agent(id)?.testFirst,
				nextStep: (id, phase, notice, handoff, text) => this.nextStep(id, phase, notice, handoff, text),
				setTestFirst: (id, testFirst) => {
					host.model.setTestFirst(id, testFirst);
					if (testFirst.stage === 'approved' && host.model.agent(id)?.run) {
						void this.run.testsApproved(id);
					}
				},
				tests: id => host.model.agent(id)?.acceptedTests,
				setTests: (id, tests, accepted) => {
					host.model.setAcceptedTests(id, tests);
					const run = host.model.agent(id)?.run;
					if (accepted && run?.stopped?.why === 'checks') {
						// The Run stopped for these tests: it goes on from the checks, which now hold the code to them.
						void this.run.act(id, 'resume');
					}
				},
				showTests: (id, files) => host.view.openChanges(id, files),
				send: (id, text) => {
					const live = host.tabs.ensureLive(id);
					// After a running turn, as a queued message goes.
					void live?.controller.send(text, [], undefined, 'queue').catch(err => host.log(`Verify: ${err instanceof Error ? err.message : String(err)}`));
					return !!live;
				},
				errors: async folder => {
					const found = await host.view.index?.diagnostics(folder);
					return found && errorsNotice(folder, found.diagnostics);
				},
				risky: (command, folder) => !!runRisk(command, folder, os.homedir()),
				maxRounds: () => vscode.workspace.getConfiguration(configSection).get<number>('verify.maxRounds', 2),
				lesson: (id, make) => host.view.noteLessons(id, undefined, make),
				changed: id => host.tryChanged(id),
				settled: (id, result) => {
					if (runActive(host.model.agent(id)?.run)) {
						void this.run.checked(id, result);
					}
				},
				// A Run's thread reports once, when the Run ends, with what the checks and the reader showed.
				report: (id, text) => {
					if (!runActive(host.model.agent(id)?.run)) {
						host.projects.threadChecked(id, text);
					}
				},
				log: message => host.log(message),
			});
			host.disposables.push(this.verifyLoaded);
		}
		return this.verifyLoaded;
	}

	/** The agents whose next step's session is starting now (`nextStep`). */
	private readonly stepping = new Set<string>();

	/**
	 * Starts agent `id`'s next step (runPhase.ts): a new session that lists that step's tools and is given `handoff` in place
	 * of the conversation so far, then `text` as its first prompt. False when the agent has no chat here.
	 */
	private async nextStep(id: string, phase: RunPhase, notice: string, handoff: string, text: string): Promise<boolean> {
		const host = this.host;
		const live = host.tabs.ensureLive(id);
		if (!live) {
			return false;
		}
		host.model.setPhase(id, phase);
		// Starting the session marks the chat busy and idle again, which is no turn: neither Verify nor a Run may read it as one that changed nothing.
		this.stepping.add(id);
		try {
			// Without a new session the step goes on in the one it has, which knows what the note would say.
			if (!await live.controller.freshSession(notice, handoff)) {
				host.view.teamTools?.phaseChanged(id);
			}
		} finally {
			this.stepping.delete(id);
		}
		void live.controller.send(text, [], undefined, 'queue').catch(err => host.log(`Next step: ${err instanceof Error ? err.message : String(err)}`));
		return true;
	}

	/** Where agent `id` works, with its own branch when it has one in one repository. */
	private place(id: string): VerifyPlace | undefined {
		const host = this.host;
		const record = host.model.agent(id);
		const workspace = record && host.model.workspace(record.workspaceId);
		return record && workspace ? {
			folder: agentFolder(record, workspace.folder), title: record.title, ...record.contained ? { contained: true } : {},
			...record.worktree && !record.repos?.length ? { worktree: { repository: workspace.folder, branch: record.worktree.branch, base: record.worktree.base } } : {},
		} : undefined;
	}

	get run(): AgentRun {
		if (!this.runLoaded) {
			const host = this.host;
			this.runLoaded = new (this.agentWork().AgentRun)({
				run: id => host.model.agent(id)?.run,
				setRun: (id, run) => host.model.setRun(id, run),
				title: id => host.model.agent(id)?.title ?? '',
				place: id => this.place(id),
				maxRounds: () => vscode.workspace.getConfiguration(configSection).get<number>('verify.maxRounds', 2),
				check: async (id, edited) => {
					await this.primeVerify(id);
					const entry = this.verifyState.of(id);
					if (!entry.config) {
						return false;
					}
					// A Run keeps going until the checks pass, within Verify's rounds.
					if (!entry.goal) {
						entry.goal = { rounds: 0 };
						entry.byRun = true;
					}
					await this.verify.turnEnded(id, edited);
					return true;
				},
				commands: id => this.verifyState.peek(id)?.config?.commands,
				read: async id => await host.view.readFor?.(id),
				endReading: async id => { await host.view.endReadingFor?.(id); },
				showFindings: async id => { await host.view.readChanges?.({ agent: id }); },
				changedFiles: id => host.live.get(id)?.changes.files.map(file => file.path) ?? [],
				nextStep: (id, phase, notice, handoff, text) => this.nextStep(id, phase, notice, handoff, text),
				planMode: id => host.live.get(id)?.session.client.settings.mode?.currentId === 'plan',
				open: id => void host.view.open(id),
				report: (id, text) => host.projects.threadChecked(id, text),
				changed: id => host.tryChanged(id),
				log: message => host.log(message),
			});
		}
		return this.runLoaded;
	}

	/**
	 * The Runs a restart or a closed chat cut off: at the checks or the reader, the two steps GeminiCode itself drives,
	 * with neither going on in this window. Home lists them with Resume. Loads nothing.
	 */
	cutOffRuns(): { readonly id: string; readonly title: string; readonly step: 'verify' | 'review' }[] {
		const host = this.host;
		return host.model.agents.flatMap(record => {
			const step = record.run?.step;
			if ((step !== 'verify' && step !== 'review') || record.archivedAt !== undefined) {
				return [];
			}
			const going = step === 'review'
				? !!this.runLoaded?.isReading(record.id)
				: !!host.live.get(record.id)?.activity.busy || !!this.verifyState.peek(record.id)?.stop;
			return going ? [] : [{ id: record.id, title: record.title, step }];
		});
	}

	/** Home's Resume: opens the agent and starts the Run's cut-off step again. */
	async resumeRun(id: string): Promise<void> {
		await this.host.view.open(id);
		await this.run.act(id, 'resume');
	}

	/** The card of agent `id`'s Run for its Changes panel, from its record alone. */
	runView(id: string): VerifyView | undefined {
		const run = this.host.model.agent(id)?.run;
		// Its reader reads with no tab: when it waits on the user, the card says where to answer.
		const readerWaits = run?.step === 'review' && this.host.model.readersOf(id).some(reader => this.host.live.get(reader.id)?.activity.needsPermission);
		return run && this.agentWork().runView(run, readerWaits);
	}

	/** Agent `id` started or stopped waiting on the user: when it reads for a Run, that Run's card says so. */
	waitingChanged(id: string): void {
		const of = this.host.model.agent(id)?.readerOf;
		if (of) {
			this.host.tryChanged(of);
		}
	}

	/**
	 * Reads the checks agent `id`'s repository names, once per folder and again
	 * when asked to (`again`), then redraws its row. Until then the agent has no
	 * Verify row: most repositories name no checks, and those load nothing.
	 */
	async primeVerify(id: string, again = false): Promise<void> {
		const record = this.host.model.agent(id);
		const workspace = record && this.host.model.workspace(record.workspaceId);
		if (!record || !workspace) {
			return;
		}
		const folder = agentFolder(record, workspace.folder);
		const entry = this.verifyState.of(id);
		if (entry.own || entry.stop || (entry.folder === folder && !again)) {
			return;
		}
		entry.folder = folder;
		// The agent's own checkout, so a branch that changes the checks is checked by its own; asked for once, as a changed setup script is.
		const root = await repositoryRoot(folder).catch(() => undefined);
		const checks = root ? (await readTeamDefaults(root)).checks : undefined;
		if (entry.own || JSON.stringify(checks) === JSON.stringify(entry.config)) {
			return;
		}
		entry.config = checks;
		if (!checks) {
			entry.result = undefined;
			entry.goal = undefined;
		}
		this.host.tryChanged(id);
	}

	/** Verify's last result for agent `id`, while it still stands for the agent's work. */
	verifyResult(id: string): VerifyResult | undefined {
		const entry = this.verifyState.peek(id);
		return entry?.result && !entry.stale ? entry.result : undefined;
	}

	/** The Verify row for agent `id`'s Changes panel; reads the repository's checks the first time it is asked. */
	verifyView(id: string): VerifyView | undefined {
		if (this.verifyState.peek(id)?.folder === undefined) {
			void this.primeVerify(id);
		}
		return this.verifyState.view(id, this.host.model.agent(id)?.testFirst);
	}

	/** The user approved agent `id`'s plan, written in `file`: the tests it names are its to change. */
	planApproved(id: string, file: string): void {
		void this.verify.planApproved(id, file).catch(err => this.host.log(`Verify: ${err instanceof Error ? err.message : String(err)}`));
	}

	verifyAct(id: string, action: VerifyAction): Promise<void> {
		if (action === 'resume' || action === 'findings' || action === 'end') {
			const entry = this.verifyState.peek(id);
			if (action === 'end' && entry?.byRun) {
				// The Run turned "Keep going until checks pass" on, and takes it with it.
				entry.goal = undefined;
				entry.byRun = false;
			}
			return this.run.act(id, action);
		}
		return this.verify.act(id, action);
	}

	/** Agent `id` edited files: a result describes an earlier version. */
	verifyEdited(id: string): void {
		const entry = this.verifyState.of(id);
		entry.editedThisTurn = true;
		const run = this.host.model.agent(id)?.run;
		if (run && !runActive(run) && !run.changedSince) {
			// What the Run's card shows is of the files before this edit.
			this.host.model.setRun(id, { ...run, changedSince: true });
		}
		if (this.verifyState.edited(id)) {
			this.host.tryChanged(id);
		}
	}

	/** Agent `id`'s turn started or ended. Loads nothing unless its repository names checks or it has a goal. */
	async verifyTurn(id: string, busy: boolean): Promise<void> {
		if (busy) {
			this.verifyLoaded?.turnStarted(id);
			const entry = this.verifyState.peek(id);
			if (entry) {
				entry.editedThisTurn = false;
			}
			return;
		}
		if (this.stepping.has(id)) {
			return;
		}
		const entry = this.verifyState.of(id);
		const edited = !!entry.editedThisTurn;
		// The agent may have changed the checks themselves this turn.
		await this.primeVerify(id, edited);
		// A Run past its gates goes on from here: the checks, then the reader. Before Approve Tests, the tests run as Test First runs them.
		const run = this.host.model.agent(id)?.run;
		if (run && runActive(run) && run.step !== 'tests') {
			return this.run.turnEnded(id, edited);
		}
		// Test First is asked for with the ticket: its tests, and then the work against them, are run without asking each time.
		const testsWritten = edited && !!this.host.model.agent(id)?.testFirst;
		if (entry.config && (entry.goal || testsWritten || (edited && entry.config.afterTurn === 'always'))) {
			await this.verify.turnEnded(id, edited);
		}
	}

	get tries(): AgentTries {
		if (!this.triesLoaded) {
			const host = this.host;
			this.triesLoaded = new (this.agentWork().AgentTries)({
				finish: id => this.host.finishAgent(id),
				model: host.model,
				inRepository,
				// Not while the chat copies the edits for its own turn ("Include your edits"), busy so nothing else starts.
				busy: id => !!host.live.get(id)?.activity.busy && !host.live.get(id)?.controller.includingEdits,
				tell: (id, text) => host.tabs.ensureLive(id)?.controller.addContext(text),
				restored: (id, edits) => host.tabs.ensureLive(id)?.changes.record(edits),
				changed: id => {
					host.projects.refreshThread(id);
					host.refresh(id);
					// The Changes panel's buttons follow the agent's try.
					host.tryChanged(id);
				},
				open: id => host.view.open(id),
				log: message => host.log(message),
				postEdits: (id, files) => {
					if (files.length) {
						this.triedEdits.set(id, files);
					} else {
						this.triedEdits.delete(id);
					}
					host.live.get(id)?.controller.setTriedEdits(files);
					host.projects.refreshThread(id);
				},
				setResolved: (id, resolved) => {
					if (host.model.agent(id)?.project?.role === 'thread') {
						host.projects.setThreadKept(id, resolved);
					} else {
						host.model.setResolved(id, resolved ? 'kept' : undefined);
					}
				},
			});
			host.disposables.push(this.triesLoaded);
		}
		return this.triesLoaded;
	}
}
