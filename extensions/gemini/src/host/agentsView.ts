/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fsPromises } from 'node:fs';
import * as path from 'node:path';
import { extensionChunk } from './lazyFeature';
import * as vscode from 'vscode';
import type { DebugEntry } from './debug/debugEntry';
import type { ChangeTotals } from '../acp/agentChanges';
import { agentFolder, AgentRecord, AgentsModel, AgentsSnapshot, isArchived, triedIn, type StoredAgents } from '../acp/agents';
import { changedRows, type DrawnAgents } from '../acp/agentRowChanges';
import { setupsFile, sweepSetups } from '../acp/setupLeftovers';
import { sweepVerifyScratch } from '../acp/verifyScratch';
import { errorMessage } from '../acp/errors';
import type { LessonAbout, LessonSignal } from '../acp/lessonStore';
import type { LessonsData } from './lessonsData';
import type { UniversalSearch } from './universalSearch';
import type { ReviewDraft } from '../acp/reviewDraft';
import { takenIn, mergedCopyUntouched } from '../acp/take';
import { forkCard } from '../acp/workCard';
import { AgentsStore } from '../acp/agentsStore';
import type { Attachment } from '../acp/attachments';
import { startModeList } from '../acp/sessionSettings';
import type { CleanupItem, WorktreeCandidate } from '../acp/storageUsage';
import { findGitDir, readGitHead } from '../acp/gitHead';
import type { AgentWorktree } from '../acp/worktrees';
import { AgentNotifier } from './agentNotifier';
import { AgentTerminals } from './agentTerminals';
import { AgentService } from './agentService';
import { ChangesSource, ChangesView } from './changesView';
import { isTryChoice, TryChoice, TryChoices } from './agents/tryChoices';
import { showError } from './errorNotice';
import type { AgentStateKind, HomeMode, HomeRow, VerifyAction, VerifyView } from './panelProtocol';
import type { VerifyResult } from '../acp/verify';
import type { LocalChanges } from '../acp/reviewStore';
import { ReviewController } from './reviewController';
import { CommitSettler } from './commitSettler';
import type { BrowserTools } from './browserTools';
import type { TeamConnections } from './teamConnections';
import type { WorkspaceIndex } from './workspaceIndex';
import { ChatController, ChatEnhancer } from './chatController';
import { configSection, getApprovalPolicy } from './configuration';
import { readCliPreferences } from '../acp/cliPreferences';
import { geminiDir } from '../acp/directRequest';
import { readSettingsFile } from '../acp/projectSettings';
import { isModeAllowed } from '../acp/toolPolicy';
import type { ChatContextCost } from './chat/chatOptions';
import { Projects, projectsEnabled } from './projects';
export { relativeTime } from './displayText';
import { DiffPreview } from './diffPreview';
import { agentColumn } from './editorPlacement';
import type { UsageMeter } from './usageMeter';
import { WorkspaceFileIndex } from './workspaceFiles';
import { AgentIndicators } from './agents/agentIndicators';
import { setProjectStrings } from './chat/chatHtml';
import type { ForkAction, TryAction } from './chatProtocol';
import { registerAgentCommands } from './agents/agentCommands';
import { AgentFeatures } from './agents/agentFeatures';
import { AgentPersistence, storageKey } from './agents/agentPersistence';
import { AgentProjects } from './agents/agentProjects';
import { AgentForks } from './agents/agentForks';
import type { AgentRemoval } from './agents/agentRemoval';
import { stopAgent } from './agents/agentStop';
import type { Reviews } from './reviews';
import { forgetCommandFolder } from './teamCommands';
import { AgentSideLinks } from './agents/agentSideLinks';
import { AgentStarter, type LiveAgent } from './agents/agentStart';
import { AgentStarts } from './agents/agentStarts';
import { AgentTabs } from './agents/agentTabs';
import { agentState, AgentTree, WorkspaceSummary } from './agents/agentTree';
import { idleCopy, workingIn } from '../acp/agentCopies';
import { AgentWorktrees } from './agents/agentWorktrees';
import { spareDelayMs, SpareSession } from './agents/spareSession';
import type { FolderTrust } from './folderTrust';
import { background } from './background';
import type { RunPhase } from '../acp/runPhase';
export type { WorkspaceSummary } from './agents/agentTree';

/** The agent list as the window starts with it, and the store it is saved to. */
export interface SavedAgents {
	readonly snapshot: AgentsSnapshot | StoredAgents | undefined;
	/** Undefined when the store could not be read: the list then lives in global state, as before. */
	readonly store: AgentsStore | undefined;
}

/**
 * Reads the agent list from its record store (`agentsStore.ts`), moving the
 * global state snapshot in the first time; falls back to that snapshot when
 * the store can't be read.
 */
export async function loadSavedAgents(context: vscode.ExtensionContext): Promise<SavedAgents> {
	const legacy = context.globalState.get<AgentsSnapshot>(storageKey);
	const store = new AgentsStore(vscode.Uri.joinPath(context.globalStorageUri, 'records').fsPath);
	try {
		return { snapshot: await store.load(legacy), store };
	} catch {
		store.dispose();
		return { snapshot: legacy, store: undefined };
	}
}

/** One agent, as Agent Home and the title bar show it. */
export interface AgentSummary {
	readonly id: string;
	readonly title: string;
	/** The workspace it belongs to. */
	readonly folder: string;
	readonly state: AgentStateKind;
	/** A plain status line, such as "Needs you: Shell npm test". */
	readonly status: string;
	/** When it sends its failed turn again by itself, at the quota's reset, in ms since the epoch. */
	readonly resumesAt?: number;
	readonly changes?: ChangeTotals;
	readonly worktree?: AgentWorktree;
	readonly updatedAt: number;
	/** Its part in a project, while Projects are on; a coordinator also has its thread count. */
	readonly project?: { readonly role: 'coordinator'; readonly threads: number } | { readonly role: 'thread' };
	/** Archived by the user (Remove's Archive): Home leaves it out, and the pane lists it under Archived. */
	readonly archived?: boolean;
	/** Its work is being tried in the user's checkout. */
	readonly trying?: boolean;
	/** What its Try button does, when not Try in Workspace (`tryChoices.ts`). */
	readonly tryChoice?: 'merge' | 'mr';
	/** Its copy holds work nobody took and has sat unused for `gemini.agents.idleCopyDays`: Home lists it (`idleCopy`). */
	readonly idle?: boolean;
}

/**
 * The Agents pane: workspaces, the agents under each, and an editor tab per
 * agent that reuses the chat. Every agent is a session on the one shared agent
 * process, so a new agent is ready in tens of milliseconds once the agent runs.
 * This class owns the agents running in this window (their sessions, chats and
 * tabs) and the Try button; their tabs, starting, stopping and removing them,
 * saving them, their side columns, what loads on demand, the pane's commands,
 * the list, the window's indicators, the spare session, worktrees, Merge
 * Back, Projects and the ways of starting an agent are modules in `./agents/`.
 */
export class AgentsView implements vscode.Disposable {

	private _cliDefaultMode: string | undefined;

	private readonly model: AgentsModel;
	/** The agent list, each agent's conversation and checkpoints, and Clean Up's storage. */
	private readonly persistence: AgentPersistence;
	private readonly live = new Map<string, LiveAgent>();
	/** The agents as of the model's last change, to tell which rows the next one touches (`changedRows`). */
	private drawn: DrawnAgents;
	private readonly changesView: ChangesView;
	private readonly tryChoices: TryChoices;
	/** Each workspace folder's checked-out branch, as last read (`mergeIntoOf`). */
	private readonly checkedOut = new Map<string, string>();
	/** The workspace folders whose `.git/HEAD` is watched for a branch switch. */
	private readonly headWatched = new Set<string>();
	/** The agents whose merge in GitLab the user was told of in this window, so it is said once. */
	private readonly mergedOffered = new Set<string>();
	/** Keep and Undo on each agent change, in the files themselves. */
	readonly review: ReviewController;
	/** Takes committed files out of each agent's changes to review. */
	private readonly settler: CommitSettler;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly tree: AgentTree;
	private readonly notifier = new AgentNotifier();
	private readonly indicators: AgentIndicators;
	private readonly spare: SpareSession;
	private readonly worktrees: AgentWorktrees;
	/** Merge Back, Try in Workspace, Plan Review and the Files pages, loaded once first needed. */
	private readonly features: AgentFeatures;
	/** An agent started or ended a turn, for Plan Review. */
	private readonly onDidChangeTurnEmitter = new vscode.EventEmitter<string>();
	/** An agent started or ended a turn: its id. */
	readonly onDidChangeTurn = this.onDidChangeTurnEmitter.event;
	private readonly projectAgents: AgentProjects;
	private readonly starts: AgentStarts;
	private readonly forks: AgentForks;
	/** An agent's session and chat in this window. */
	private readonly starter: AgentStarter;
	/** The shared agent tab, the agents' own tabs, and which agent is in front. */
	private readonly tabs: AgentTabs;
	/** Ends an agent's session in this window (agentStop.ts). */
	private readonly stop: (id: string, save: boolean) => void;
	/** Remove, Archive and removing a workspace, from dist/agentWork.js with the first removal. */
	private removalLoaded: AgentRemoval | undefined;
	private readonly removalHost: () => AgentRemoval;

	private get removal(): AgentRemoval {
		return this.removalLoaded ??= this.removalHost();
	}
	/** The links beside an agent's chat, and its terminals. */
	private readonly sideLinks: AgentSideLinks;
	private refreshTimer: ReturnType<typeof setInterval> | undefined;
	/** Set while the extension shuts down, when closing agent tabs must not close their files. */
	private disposing = false;

	/** Agents, their states or their workspaces changed. */
	private readonly onDidChangeAgentsEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeAgents = this.onDidChangeAgentsEmitter.event;
	/** The agent whose changes show changed; Agents mode's Changes panel follows it. */
	private readonly onDidFocusEmitter = new vscode.EventEmitter<ChangesSource | undefined>();
	readonly onDidFocus = this.onDidFocusEmitter.event;
	private refreshTimeout: ReturnType<typeof setTimeout> | undefined;
	/** What the pending refresh redraws: the whole tree, or just these agents' rows. */
	private refreshAll = false;
	private readonly refreshRows = new Set<string>();
	/** Each agent's page in the GeminiCode browser; set once the extension has made it. */
	browser: BrowserTools | undefined;
	/** The team's tools (Jira, GitLab, SonarQube, Snyk, Figma), for every agent's session; set by activate. */
	teamTools: TeamConnections | undefined;
	/** The merge request review a reviewer agent works on, for its chat's chip, and opening it; set by activate. */
	reviewChip: ((agentId: string) => { readonly label: string; readonly tip: string } | undefined) | undefined;
	openReview: ((agentId: string) => void) | undefined;
	/** The index of each agent's folder and its attached docs, for every agent's session; set by activate. */
	index: WorkspaceIndex | undefined;
	/** Debug mode's route, in every session while it is turned on; set by activate. */
	debug: DebugEntry | undefined;
	/** Today's quota, for the chats' usage popover. */
	usage: UsageMeter | undefined;
	/** What each folder's model calls carry, for the chats' usage popover (/context); set by activate. */
	contextCost: ChatContextCost | undefined;
	/** One direct request to the quick model, for drafting a project's memory; set once the extension has made it. */
	direct: ((request: { readonly system: string; readonly prompt: string }) => Promise<string | undefined>) | undefined;
	/** Lessons: where what recurred in each repository is kept (lessonStore.ts). */
	private readonly lessonsDir: string;
	/** Where the agents' chats are saved (transcriptStore.ts), for the search popup. */
	private readonly chatsDir: string;
	private universalSearch: UniversalSearch | undefined;
	private lessonsData: LessonsData | undefined;
	private readonly onDidChangeLessonsEmitter = new vscode.EventEmitter<void>();
	/** Something recurred, or a lesson was saved or turned down: Home's card is out of date. */
	readonly onDidChangeLessons = this.onDidChangeLessonsEmitter.event;
	/** Projects: coordinators and their threads. */
	private readonly projects: Projects;

	/** Folder trust for agents. */
	get folderTrust(): FolderTrust {
		return this.service.trust;
	}

	/** Lessons' store and Home's rows of it, loaded from dist/lessonsData.js with the first signal or the first card. */
	get lessons(): LessonsData {
		if (!this.lessonsData) {
			this.lessonsData = new (extensionChunk<typeof import('../lessonsData')>('lessonsData')().LessonsData)(this.lessonsDir);
			this.disposables.push(this.lessonsData.store.onDidChange(() => this.onDidChangeLessonsEmitter.fire()), this.onDidChangeLessonsEmitter);
		}
		return this.lessonsData;
	}

	/** Lessons: keeps what `make` says just happened, for the repository agent `id` belongs to, or else the one in `folder`. */
	noteLessons(id: string | undefined, folder: string | undefined, make: (about: LessonAbout) => readonly LessonSignal[]): void {
		const agent = id ? this.model.agent(id) : undefined;
		const repo = (agent && this.model.workspace(agent.workspaceId)?.folder) ?? folder;
		if (repo) {
			void this.lessons.store.add(repo, make({ at: Date.now(), ...agent ? { agent: agent.title } : {} }));
		}
	}

	/** Lessons: a reading of local changes ended with `draft`, sent to the agent or dismissed; `review` names the reading. */
	noteRejected(id: string | undefined, folder: string, draft: ReviewDraft, how: 'sent' | 'dismissed', review: string): void {
		this.noteLessons(id, folder, about => this.lessons.rejected(draft, how, review, about));
	}

	/** Lessons: the user undid agent `id`'s edits to `files`, by their paths in the repository. */
	noteUndone(id: string, files: readonly string[]): void {
		this.noteLessons(id, undefined, about => this.lessons.undone(id, files, about));
	}

	/** The rows of Home's Lessons card for `folders`. A profile where nothing was ever recorded reads one folder and loads nothing. */
	async lessonRows(folders: readonly string[]): Promise<HomeRow[]> {
		if (!this.lessonsData && !(await fsPromises.readdir(this.lessonsDir).catch(() => [])).length) {
			return [];
		}
		return this.lessons.rows(folders);
	}

	/** Adds `folder` to the folders agents can work in, without adding it to the window. */
	addFolder(folder: string): void {
		this.model.addWorkspace(folder);
	}
	/** Each agent's terminals, and the last command of every terminal. */
	readonly terminals = new AgentTerminals(id => agentColumn(id, this.live.get(id)?.panel));

	constructor(
		context: vscode.ExtensionContext,
		private readonly service: AgentService,
		private readonly diffPreview: DiffPreview,
		private readonly workspaceFiles: WorkspaceFileIndex,
		private readonly enhancer: ChatEnhancer,
		saved: SavedAgents,
	) {
		this.model = new AgentsModel(saved.snapshot);
		this.drawn = { workspaces: this.model.workspaces, agents: this.model.agents };
		this.lessonsDir = vscode.Uri.joinPath(context.globalStorageUri, 'lessons').fsPath;
		this.chatsDir = vscode.Uri.joinPath(context.globalStorageUri, 'agents').fsPath;
		setProjectStrings(() => this.features.onDemand().projectStrings(), () => this.features.onDemand().forkCardStrings());
		this.persistence = new AgentPersistence(context, this.model, saved.store, this.live, {
			log: message => this.service.writeLog(message),
			running: id => {
				const record = this.model.agent(id);
				const live = this.live.get(id);
				// A thread has a session whenever its project is open: only one at work is in use.
				const inUse = record?.project?.role === 'thread' ? !!live?.activity.busy || record.tried?.state === 'trying' || this.projectAgents.isSettingUp(id) : !!live;
				return inUse || !!this.features.loadedMerge?.isMerging(id);
			},
			stop: id => this.stop(id, true),
			keptClean: record => this.features.tries.keptClean(record),
			reviewing: id => !!this.reviewChip?.(id),
			removeAgent: (id, deleteBranch) => this.removal.removeAgentAndWorktree(id, deleteBranch),
		});
		this.tree = new AgentTree(this.model, this.live);
		this.changesView = new ChangesView(id => this.live.get(id)?.changes);
		this.worktrees = new AgentWorktrees(this.model, context.globalState, context.globalStorageUri.fsPath);
		this.tryChoices = new TryChoices(context.globalState);
		this.projects = new Projects({
			record: id => this.model.agent(id),
			reposChanged: () => void this.tree.loadSharedProjects(),
			workspaceFolder: id => {
				const record = this.model.agent(id);
				return record && this.model.workspace(record.workspaceId)?.folder;
			},
			threadsOf: id => this.model.threadsOf(id),
			controller: id => this.tabs.ensureLive(id)?.controller,
			activity: id => this.live.get(id)?.activity,
			startThread: (id, request, setup) => this.projectAgents.startThread(id, request, setup),
			addRepo: (thread, repo, memory) => this.projectAgents.addThreadRepo(thread, repo, memory),
			open: id => this.open(id),
			stopTurn: id => this.stopTurn(id),
			mergeBack: (id, repo) => this.mergeBack(id, repo),
			tryAction: (id, action) => this.tryAction(id, action),
			mergeCommits: id => this.tryChoiceOf(id) === 'merge',
			tryChoice: id => this.tryChoiceOf(id),
			mergeInto: id => this.mergeIntoOf(id),
			chooseTry: (id, choice) => this.chooseTry(id, choice).then(() => undefined),
			mergeRequests: () => this.mergeRequests(),
			guideSeen: () => !!context.globalState.get<boolean>('gemini.tries.guideSeen'),
			setGuideSeen: async seen => { await context.globalState.update('gemini.tries.guideSeen', seen || undefined); },
			triedEdits: id => this.features.triedEdits.get(id),
			openTerminal: id => this.sideLinks.openTerminal(id),
			changedFiles: id => this.live.get(id)?.changes.files,
			rename: (id, title) => this.tabs.renameAgent(id, title),
			outline: folder => this.index?.outlineOf(folder) ?? Promise.resolve(undefined),
			trustThreads: async id => {
				const record = this.model.agent(id);
				const folder = record && this.model.workspace(record.workspaceId)?.folder;
				return !!folder && this.projectAgents.ensureProjectTrust(folder, true);
			},
			reloadProjectTools: id => this.projectAgents.reloadProjectTools(id),
			log: message => this.service.writeLog(message),
			sessionServers: id => this.live.get(id)?.session.client.openedMcpServers,
			reopenSession: async id => this.live.get(id)?.session.client.reopen(),
			mcpProblem: name => this.service.mcpProblems.find(problem => problem.server === name && problem.severity === 'error')?.message,
			direct: request => this.direct?.(request) ?? Promise.resolve(undefined),
			openChanges: id => this.openChanges(id),
			undoThread: id => this.projectAgents.undoThread(id),
			resume: id => this.projectAgents.resumeThread(id),
			prepare: id => this.projectAgents.prepareThread(id),
			restoreFolder: id => this.worktrees.restoreFolder(id),
			savedConversation: async id => this.live.get(id)?.controller.conversation ?? (await this.persistence.transcripts.load(id)).items,
			cleanUp: () => this.persistence.cleanUp(),
			settingUp: id => this.projectAgents.isSettingUp(id),
			setResolved: (id, resolved) => this.model.setThreadResolved(id, resolved),
			setUnreported: (id, text) => this.model.setThreadUnreported(id, text),
			setPendingNotes: (id, notes) => {
				const role = this.model.agent(id)?.project;
				this.model.setThreadPending(id, { ...role?.role === 'thread' ? role.pending : {}, notes });
			},
			// The usage meter is set by activate, after this; read when a project asks.
			quota: () => {
				const reading = this.usage?.reading;
				return reading?.kind === 'ok' ? reading.quota : undefined;
			},
			onDidChangeQuota: listener => this.usage?.onDidChange(listener) ?? { dispose: () => undefined },
			refreshQuota: () => void this.usage?.refresh(),
		}, String(context.extension.packageJSON.version ?? '0'));
		// What the modules that start, stop and remove agents may ask of this view.
		const host = {
			start: (record: AgentRecord, folder: string) => this.starter.start(record, folder),
			stop: (id: string, save: boolean) => this.stop(id, save),
			open: (id: string) => this.open(id),
			ensureLive: (id: string) => void this.tabs.ensureLive(id),
			refresh: (id?: string) => this.refresh(id),
			pickModel: (id: string, model: string) => this.starter.pickModel(id, model),
			removeAgent: (id: string, deleteBranch: boolean) => this.removal.removeAgentAndWorktree(id, deleteBranch),
			copyWork: (record: AgentRecord) => this.removal.copyWork(record),
			trust: this.service.trust,
		};
		this.projectAgents = new AgentProjects(this.model, this.service, this.projects, this.worktrees, this.live, this.tree, host);
		this.starts = new AgentStarts(this.model, this.worktrees, this.tree, this.live, {
			...host,
			startModes: () => this.startModes(),
			workingIn: folder => workingIn(folder, this.model.agents, id => this.model.workspace(id)?.folder, id => {
				const state = agentState(this.model.agent(id)!, this.live.get(id)).kind;
				return state === 'working' || state === 'waiting';
			}),
		});
		this.forks = new AgentForks(this.model, this.service, this.worktrees, this.live, {
			start: (record, folder) => this.starter.start(record, folder),
			open: id => this.open(id),
			ensureLive: id => this.tabs.ensureLive(id),
			pickModel: (id, model) => this.starter.pickModel(id, model),
			archive: id => { this.stop(id, true); this.model.archive(id); },
			// A forked thread's card merges it as a thread, so it is resolved once merged.
			tryChoice: id => this.model.agent(id)?.project?.role === 'thread' ? 'merge' : this.tryChoiceOf(id),
			mergeBack: async id => {
				if (this.model.agent(id)?.project?.role !== 'thread') {
					return this.mergeBack(id);
				}
				await this.projects.mergeThread(id);
				return true;
			},
			card: record => {
				const live = this.live.get(record.id);
				const state = agentState(record, live).kind;
				const detail = state === 'waiting' || state === 'working' ? live?.activity.step : undefined;
				return forkCard(record, {
					state: state === 'error' || state === 'waiting' || state === 'working' ? state : 'done',
					...detail ? { detail } : {},
					edits: this.features.triedEdits.get(record.id),
					tryChoice: record.project?.role === 'thread' ? 'merge' : this.tryChoiceOf(record.id),
					// A fork of an agent on its own branch is asked where to merge, so its button names no branch.
					into: record.worktree && !this.model.parentOf(record)?.worktree ? this.mergeIntoOf(record.id) : undefined,
					mergeRequests: this.mergeRequests(),
					guideSeen: !!context.globalState.get<boolean>('gemini.tries.guideSeen'),
				});
			},
			act: (id, action, choice) => void this.forkAct(id, action, choice, context.globalState).catch(err => showError(errorMessage(err))),
			linkThreadRules: (repository, folder) => this.projectAgents.linkRules(repository, folder, 'thread'),
			threadForked: (fork, parent, context) => this.projects.threadForked(fork, parent, context),
		});
		this.spare = new SpareSession(this.service, {
			servers: folder => [...this.browser?.spareServers() ?? [], ...this.teamTools?.spareServers() ?? [], ...this.index?.spareServers(folder) ?? [], ...this.debug?.servers() ?? []],
			serving: () => [!!this.browser?.serving, !!this.teamTools?.serving, !!this.index?.serving],
		});
		this.review = new ReviewController(() => [...this.live.entries()].map(([id, live]) => ({ id, title: vscode.l10n.t("the agent \"{0}\"", this.model.agent(id)?.title ?? ''), changes: live.changes })));
		// Not for an agent in its own copy: a commit there is still its work to preview and take, so its card keeps the count.
		this.settler = new CommitSettler(() => [...this.live.entries()].filter(([id]) => !this.model.agent(id)?.worktree).map(([, live]) => live.changes), message => this.service.writeLog(message));
		this.indicators = new AgentIndicators(context.extensionUri, this.model, this.live, this.tree.view, this.notifier);
		this.disposables.push(this.indicators.markCopies());
		this.features = new AgentFeatures({
			context, model: this.model, live: this.live, projects: this.projects, diffPreview: this.diffPreview, view: this,
			disposables: this.disposables, onDidChangeTurnEmitter: this.onDidChangeTurnEmitter,
			tabs: { ensureLive: id => this.tabs.ensureLive(id) },
			removeAgent: (id, deleteBranch) => this.removal.removeAgentAndWorktree(id, deleteBranch),
			finishAgent: id => this.removal.finishAgent(id),
			askRemoveAgent: id => this.askRemove(id),
			refresh: id => this.refresh(id),
			log: message => this.service.writeLog(message),
			// The Changes panel's buttons follow the agent's try.
			tryChanged: id => {
				if (this.tabs.focusedId === id) {
					this.onDidFocusEmitter.fire(this.focusedSource);
				}
			},
		});
		// From the workbench: the comments the user left on an agent's Markdown file, in the rich Markdown editor.
		this.disposables.push(this.onDidChangeTurnEmitter);
		this.disposables.push(vscode.commands.registerCommand('_gemini.sendFileComments', (args: unknown) => this.features.sendFileComments(args)));
		this.sideLinks = new AgentSideLinks({ model: this.model, live: this.live, terminals: this.terminals, view: this, features: this.features });
		this.starter = new AgentStarter({
			extensionUri: context.extensionUri, planReviewFolder: vscode.Uri.joinPath(context.globalStorageUri, 'planReviews').fsPath,
			model: this.model, service: this.service, live: this.live, projects: this.projects, spare: this.spare, forks: this.forks,
			settler: this.settler, notifier: this.notifier, workspaceFiles: this.workspaceFiles, diffPreview: this.diffPreview, enhancer: this.enhancer,
			view: this, features: this.features, sideLinks: this.sideLinks, persistence: this.persistence,
			tabs: { reveal: (id, preserveFocus) => this.tabs.reveal(id, preserveFocus) },
			refresh: id => this.refresh(id),
			turnChanged: id => this.onDidChangeTurnEmitter.fire(id),
		});
		this.tabs = new AgentTabs({
			extensionUri: context.extensionUri, model: this.model, live: this.live, tree: this.tree, worktrees: this.worktrees,
			projects: this.projects, projectAgents: this.projectAgents, starter: this.starter, transcripts: this.persistence.transcripts,
			checkpointFiles: this.persistence.checkpointFiles, notifier: this.notifier, indicators: this.indicators, changesView: this.changesView, view: this,
			focusChanged: source => this.onDidFocusEmitter.fire(source),
			refresh: id => this.refresh(id),
			disposing: () => this.disposing,
			// Its conversation is saved and its record keeps its session id: opening it again restores it.
			release: id => this.stop(id, true),
		});
		const leftoverFile = vscode.Uri.joinPath(context.globalStorageUri, 'leftover-folders.json').fsPath;
		const stop = { live: this.live, projects: this.projects, notifier: this.notifier, transcripts: this.persistence.transcripts, tabs: this.tabs, review: this.review, settler: this.settler };
		this.stop = (id, save) => stopAgent(stop, id, save);
		this.removalHost = () => new (extensionChunk<typeof import('../agentWork')>('agentWork')().AgentRemoval)({
			model: this.model, live: this.live, tree: this.tree, projects: this.projects, stop: this.stop,
			transcripts: this.persistence.transcripts, checkpointFiles: this.persistence.checkpointFiles, terminals: this.terminals,
			view: this, features: this.features, worktrees: this.worktrees,
			rememberLeftover: folder => void extensionChunk<typeof import('../onDemand')>('onDemand')().rememberLeftover(leftoverFile, folder),
			forgetFolder: forgetCommandFolder,
		});
		// Folders a removal could not delete last time are tried again, well after the window's own start; most windows have none.
		const retry = setTimeout(() => void fsPromises.access(leftoverFile).then(() => extensionChunk<typeof import('../onDemand')>('onDemand')().retryLeftovers(leftoverFile,
			this.model.agents.flatMap(record => [record.worktree?.folder, ...(record.repos ?? []).map(repo => repo.folder)].filter((folder): folder is string => !!folder))), () => undefined).catch(() => undefined), 30_000);
		// So are copies a window made and never gave an agent: it ended while their setup script ran.
		const sweep = setTimeout(() => void fsPromises.access(setupsFile()).then(() => sweepSetups(
			this.model.agents.flatMap(record => [record.worktree?.folder, ...(record.repos ?? []).map(repo => repo.folder)].filter((folder): folder is string => !!folder)), context.globalStorageUri.fsPath), () => undefined).catch(() => undefined), 30_000);
		// And the copies of a checkout the checks ran in when a window ended or reloaded mid-run.
		const scratch = setTimeout(() => void sweepVerifyScratch().catch(() => undefined), 45_000);
		this.disposables.push(new vscode.Disposable(() => clearTimeout(retry)), new vscode.Disposable(() => clearTimeout(sweep)), new vscode.Disposable(() => clearTimeout(scratch)));
		// A try left open last time: its status bar item and file badges come back, after the window's own start. One the last window was still writing is put back then too, not at the first click on a preview.
		const openFolders = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
		if (this.model.agents.some(record => (record.tried?.state === 'trying' || record.tried?.state === 'applying') && triedIn(record, openFolders))) {
			const timer = setTimeout(() => void this.features.tries, 2000);
			this.disposables.push(new vscode.Disposable(() => clearTimeout(timer)));
		}
		const store = this.persistence.store;
		this.disposables.push(
			this.tree,
			this.tabs,
			this.notifier,
			this.terminals,
			this.changesView,
			this.review,
			this.settler,
			this.worktrees,
			this.onDidChangeAgentsEmitter,
			this.onDidFocusEmitter,
			this.model.onDidChange(() => {
				this.persistence.persistSoon();
				// A busy agent's record changes many times a turn, in nothing the list shows: only its row is drawn again, not all of them.
				const now = { workspaces: this.model.workspaces, agents: this.model.agents };
				const rows = changedRows(this.drawn, now, id => this.live.has(id));
				this.drawn = now;
				if (rows) {
					rows.forEach(id => this.refresh(id));
				} else {
					this.refresh();
				}
			}),
			// Agents another window added, changed or removed.
			...(store ? [store, store.watch(this.model, removed => removed.forEach(agent => this.stop(agent.id, false)))] : []),
			vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
			vscode.workspace.onDidChangeConfiguration(e => (e.affectsConfiguration(`${configSection}.notifications`) || e.affectsConfiguration(`${configSection}.projects.enabled`)) && this.refresh()),
			// Relative times go stale; refresh them only while the pane is visible.
			this.tree.view.onDidChangeVisibility(e => this.setRefreshing(e.visible)),
			// A thread picked with the keyboard is likely opened next: its session starts now, so the chat is ready by then.
			this.tree.view.onDidChangeSelection(e => {
				const node = e.selection[0];
				if (node?.kind === 'agent' && node.record.project?.role === 'thread') {
					this.projectAgents.prepareThread(node.record.id);
				}
			}),
			...registerAgentCommands({
				view: this, starts: this.starts, tree: this.tree, changesView: this.changesView, projectAgents: this.projectAgents, projects: this.projects,
				features: this.features, tabs: this.tabs, sideLinks: this.sideLinks, removal: { removeAgent: node => this.removal.removeAgent(node), removeWorkspace: node => this.removal.removeWorkspace(node) },
			}),
			// The CLI's default mode can change in Agent Setup or a terminal; read again whenever the agent starts, which a settings change restarts.
			service.onDidStart(() => void this.refreshCliDefaultMode()),
			this.projects,
		);
		this.setRefreshing(this.tree.view.visible);
		// A spare session for the first agent, opened once the agent process is up (the warm-up starts it).
		const folder = this.likelyFolder();
		if (folder) {
			this.prepareStart(folder, spareDelayMs);
		}
		// Merged threads keep their chats, not their checkpoints; dropped once the window has settled.
		const settle = setTimeout(() => background('Dropping merged threads\' checkpoints', this.persistence.dropMergedCheckpoints()), 30_000);
		this.disposables.push({ dispose: () => clearTimeout(settle) });
	}

	/** Opens agent `id`'s conversation as Markdown; one not running in this window is read from its saved file. */
	openAsMarkdown(id: string): Promise<void> {
		return this.tabs.openAsMarkdown(id);
	}

	/** An agent's name, for questions about it. */
	agentTitle(id: string): string | undefined {
		return this.model.agent(id)?.title;
	}

	/** The last checks run for agent `id`, in a line; saved with the agent, so they outlast a restart. */
	checkResult(id: string): string | undefined {
		return this.model.agent(id)?.checks?.summary;
	}

	setCheckResult(id: string, summary: string): void {
		this.model.setChecks(id, summary);
	}

	/** The agent whose tab is in front, if any. */
	activeAgentId(): string | undefined {
		return this.tabs.activeAgentId();
	}

	/** Move to its own branch, from an agent's row or the tab in front (`agents/agentForks.ts`). */
	moveToBranch(id: string | undefined): Promise<void> {
		return this.forks.moveToBranch(id);
	}

	/** The agent whose tab is in front, else the one last in front while it is still in the list. */
	agentLastInFront(): string | undefined {
		return this.tabs.agentLastInFront();
	}

	/** Shows each running chat's branch and chips again, as after a review changed. */
	refreshChats(): void {
		for (const agent of this.live.values()) {
			agent.controller.refreshGit();
		}
	}

	/** Agent `id`'s chat, when the agent runs in this window. */
	controllerOf(id: string): ChatController | undefined {
		return this.live.get(id)?.controller;
	}

	/**
	 * The chat that Add to Chat and the chat commands act on: the agent tab in
	 * front, else the running agent used last (shown), else, with `orNew`, a
	 * new agent the user starts. Undefined when there is none.
	 */
	async chatFor(orNew: boolean): Promise<ChatController | undefined> {
		const front = this.activeController();
		if (front) {
			return front;
		}
		const running = this.summaries().find(agent => agent.state !== 'stopped' && agent.project?.role !== 'coordinator');
		if (running) {
			await this.open(running.id);
			return this.controllerOf(running.id);
		}
		if (!orNew) {
			void vscode.window.showInformationMessage(vscode.l10n.t("Open an agent first."));
			return undefined;
		}
		const started = await this.starts.newAgent(undefined);
		return started ? this.controllerOf(started) : undefined;
	}

	/** The chat in the agent tab that is in front, if any. */
	activeController(): ChatController | undefined {
		return this.tabs.activeController();
	}

	/** Every agent, newest first. */
	summaries(): AgentSummary[] {
		const summaries: AgentSummary[] = [];
		const projects = projectsEnabled();
		const idleDays = vscode.workspace.getConfiguration(configSection).get<number>('agents.idleCopyDays', 7);
		const now = Date.now();
		for (const workspace of this.model.workspaces) {
			for (const record of this.model.agentsIn(workspace.id)) {
				const live = this.live.get(record.id);
				const state = agentState(record, live);
				const changes = live?.changes.totals ?? record.changes;
				summaries.push({
					id: record.id, title: record.title, folder: workspace.folder, state: state.kind, status: state.status,
					...(changes?.files ? { changes } : {}), ...(record.worktree ? { worktree: record.worktree } : {}), updatedAt: record.updatedAt,
					...(live?.activity.resumesAt !== undefined && state.kind === 'idle' ? { resumesAt: live.activity.resumesAt } : {}),
					...(record.archivedAt !== undefined && !live && isArchived(record, Date.now()) ? { archived: true } : {}),
					...(record.tried?.state === 'trying' ? { trying: true } : {}),
					...(state.kind !== 'working' && state.kind !== 'waiting' && idleCopy({ ...record, changes }, now, idleDays) ? { idle: true } : {}),
					...(record.worktree && this.tryChoiceOf(record.id) !== 'try' ? { tryChoice: this.tryChoiceOf(record.id) as 'merge' | 'mr' } : {}),
					...(projects && record.project?.role === 'coordinator' ? { project: { role: 'coordinator', threads: this.model.threadsOf(record.id).length } } : {}),
					...(projects && record.project?.role === 'thread' && this.model.coordinatorOf(record) ? { project: { role: 'thread' } } : {}),
				});
			}
		}
		return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	/** The workspaces a new agent can start in: the open folders first. */
	workspaces(): Promise<WorkspaceSummary[]> {
		return this.tree.workspaces();
	}

	/** Keeps a spare session open in `folder` for the next agent started there, such as while the user types a task on Agent Home. */
	prepareStart(folder: string, delayMs = 0): void {
		this.spare.prepare(folder, delayMs);
	}

	/** Opens the spare session again when the servers a new session would get change. */
	refreshSpare(): void {
		this.spare.refresh();
	}

	/** Starts an agent in `folder` (on its own branch, named after the prompt, with `ownBranch`) and sends it `text`. */
	/** Returns whether the agent started; when not, the user has been told why. */
	startWithPrompt(folder: string, text: string, ownBranch: boolean, mode: string, attachments: readonly Attachment[]): Promise<boolean> {
		return this.starts.startWithPrompt(folder, text, ownBranch, mode, attachments);
	}

	/** Starts an agent for the team flows, named `title`; resolves with its id, or undefined when its branch could not be made. */
	startTeamAgent(options: { readonly folder: string; readonly title: string; readonly text: string; readonly branch?: string; readonly worktree?: AgentWorktree; readonly mode?: string; readonly testFirst?: string; readonly run?: string }): Promise<string | undefined> {
		return this.starts.startTeamAgent(options);
	}

	/** Every agent's id, and the threads merged back, for Settings' Clean Up. */
	storageAgents(): { readonly all: ReadonlySet<string>; readonly merged: ReadonlySet<string> } {
		return this.persistence.storageAgents();
	}

	/** The worktrees Settings' Clean Up may offer: merged threads', ended reviews' and removed agents', none in use here. */
	storageWorktrees(): Promise<WorktreeCandidate[]> {
		return this.persistence.storageWorktrees();
	}

	/**
	 * Removes a worktree Clean Up listed, keeping its branch: an ended
	 * review's goes with its reviewer agent (Remove Reviewer and Checkout);
	 * a merged thread's comes back from its branch when the thread is opened.
	 */
	removeStorageWorktree(repository: string, worktree: AgentWorktree, item: CleanupItem): Promise<void> {
		return this.persistence.removeStorageWorktree(repository, worktree, item);
	}

	/** Removes an agent a team flow started, with its worktree folder and, with `deleteBranch`, its branch: Remove Reviewer and Checkout. */
	async removeTeamAgent(id: string, deleteBranch: boolean): Promise<void> {
		const reader = this.model.agent(id);
		await this.removal.removeAgentAndWorktree(id, deleteBranch);
		// A reader of an agent's changes was listed in a workspace made for that agent's folder: with the reader gone, so is its empty row.
		if (reader?.readerOf && !this.model.agent(id) && !this.model.agents.some(a => a.workspaceId === reader.workspaceId)) {
			this.model.removeWorkspace(reader.workspaceId);
		}
	}

	/**
	 * GitLab merged a merge request from agent `id`'s branch, at the commit its
	 * copy is on, with nothing uncommitted (`mergedElsewhere`): the agent reads
	 * "merged", and the user is offered, once, to remove its copy and branch
	 * and archive it. Not done by itself: its tab is the one in front.
	 */
	mergedInGitLab(id: string, mr: { readonly iid: number; readonly target: string; readonly sha?: string }): void {
		const record = this.model.agent(id);
		if (!record?.worktree || record.project || record.repos?.length || record.tried || this.mergedOffered.has(id) || this.live.get(id)?.activity.busy) {
			return;
		}
		this.mergedOffered.add(id);
		// With the commit GitLab merged: Clean Up goes by it, since the local target may not have the merge.
		this.model.setResolved(id, 'merged', mr.sha);
		const branch = record.worktree.branch;
		const remove = vscode.l10n.t("Remove the Agent's Copy");
		const keep = vscode.l10n.t("Keep the Agent");
		void Promise.resolve(vscode.window.showInformationMessage(vscode.l10n.t("!{0} was merged into {1} in GitLab, with everything \"{2}\" did. Its copy and its branch {3} are no longer needed.", mr.iid, mr.target, record.title, branch), remove, keep)).then(async choice => {
			const now = this.model.agent(id);
			// A turn since the notice may have changed its copy: then it is left as it is.
			if (choice !== remove || !now?.worktree || now.resolved?.kind !== 'merged' || this.live.get(id)?.activity.busy) {
				return;
			}
			// Looked at again: an edit or a commit made there since the notice showed would go with the copy.
			if (!await mergedCopyUntouched(now.worktree.folder, mr.sha)) {
				void vscode.window.showWarningMessage(vscode.l10n.t("The copy of \"{0}\" changed since !{1} was merged, so it was left as it is. Remove the agent from its menu to see what its copy holds first.", now.title, mr.iid));
				return;
			}
			await this.removal.finishAgent(id);
			void vscode.window.showInformationMessage(vscode.l10n.t("The agent's copy and its branch {0} were removed, and \"{1}\" is under Archived with its chat.", branch, now.title));
		});
	}

	/** Where an agent works (its worktree's folder, or its workspace), and its own branch when it has one. */
	agentPlace(id: string): { readonly folder: string; readonly cwd: string; readonly branch?: string; readonly title: string } | undefined {
		const record = this.model.agent(id);
		const workspace = record && this.model.workspace(record.workspaceId);
		return record && workspace ? { folder: workspace.folder, cwd: agentFolder(record, workspace.folder), title: record.title, ...(record.worktree ? { branch: record.worktree.branch } : {}) } : undefined;
	}

	/** The browser's New Agent: asks where and how the agent works, then starts it with its tab open. */
	newAgentFor(page: string): Promise<{ readonly id: string; readonly title: string; readonly task?: string } | undefined> {
		return this.starts.newAgentFor(page);
	}

	/** Review My Changes: a second reader goes through the repository's uncommitted changes, and its findings open as a review. */
	async reviewChanges(source?: { readonly rootUri?: vscode.Uri }): Promise<void> {
		const folder = await this.starts.reviewChangesFolder(source);
		if (folder) {
			await this.readChanges?.({ folder });
		}
	}

	/** Starts a second reader's review of an agent's changes, or of the uncommitted changes in a folder (set by the extension: the reviews live there). */
	readChanges: ((of: LocalChanges) => Promise<void>) | undefined;
	/** For a Run: a second reader reads agent `id`'s changes, and its findings come back (`Reviews.readFor`). */
	readFor: Reviews['readFor'] | undefined;
	/** For a Run that ended while its reader read (`Reviews.endReadingFor`). */
	endReadingFor: Reviews['endReadingFor'] | undefined;

	/** Starts a reader in Plan mode in `folder`; `plan` is false when the mode did not take. */
	startReader(folder: string, title: string, of?: { readonly agent?: string; readonly quiet?: boolean }): Promise<{ readonly id: string; readonly plan: boolean }> {
		return this.starts.startReader(folder, title, of);
	}

	/**
	 * What a second reader needs of agent `id`: the folder with its changes,
	 * the repository, its own branch and what that was made from, and
	 * Verify's last result when it still stands.
	 */
	readerTarget(id: string): { readonly folder: string; readonly repository: string; readonly branch?: string; readonly from?: string; readonly title: string; readonly verify?: VerifyResult } | undefined {
		const record = this.model.agent(id);
		const workspace = record && this.model.workspace(record.workspaceId);
		if (!record || !workspace) {
			return undefined;
		}
		const worktree = record.worktree;
		const verify = this.features.verifyResult(id);
		return { folder: agentFolder(record, workspace.folder), repository: workspace.folder, title: record.title, ...worktree ? { branch: worktree.branch, from: worktree.base } : {}, ...verify ? { verify } : {} };
	}

	/**
	 * The Try button, wherever it is: what was last chosen for the repository
	 * (Try in Workspace, Merge Back or Open Merge Request; `tryChoices.ts`),
	 * or Keep Changes and the rest once tried. Returns whether all of the
	 * agent's work is now merged, for a merge.
	 */
	mergeBack(id: string, repo?: string): Promise<boolean> {
		const choice = this.tryChoiceOf(id);
		if (choice === 'merge') {
			return this.features.merge.mergeBack(id, repo);
		}
		if (choice === 'mr') {
			return Promise.resolve(vscode.commands.executeCommand('gemini.team.openMergeRequest', id)).then(() => false);
		}
		// One button, wherever it is: once tried, it offers Keep Changes, Take Back and the rest.
		if (this.model.agent(id)?.tried?.state === 'trying') {
			return this.features.tries.showMenu(id).then(() => true);
		}
		return this.tryAction(id, 'try');
	}

	/**
	 * Review, from Home and the palette: what to review. My Changes starts a
	 * reviewer on the uncommitted diff; an agent's changes open its diff; a
	 * merge request starts a reviewer in a checkout of its own (GitLab); Run
	 * Checks on a Branch runs the team's checks (Snyk or SonarQube).
	 */
	async pickReview(): Promise<void> {
		const withChanges = this.summaries().filter(agent => agent.changes?.files && !agent.archived);
		const connected = this.teamTools?.connected;
		const items: (vscode.QuickPickItem & { run(): Thenable<unknown> | void })[] = [
			{ label: `$(diff) ${vscode.l10n.t("My Changes")}`, detail: vscode.l10n.t("A second agent in Plan mode reads your uncommitted changes and puts its findings on their lines, without editing"), run: () => this.reviewChanges() },
			...withChanges.length ? [{
				label: `$(git-branch) ${vscode.l10n.t("An Agent's Changes...")}`, detail: withChanges.length === 1 ? vscode.l10n.t("A second agent in Plan mode reads the changes of {0} and puts its findings on their lines", withChanges[0].title) : vscode.l10n.t("A second agent in Plan mode reads the changes of one of {0} agents and puts its findings on their lines", withChanges.length),
				run: async () => {
					const agent = withChanges.length === 1 ? withChanges[0] : (await vscode.window.showQuickPick(withChanges.map(each => ({ label: each.title, description: each.status, each })), { title: vscode.l10n.t("Whose changes") }))?.each;
					if (agent) {
						await (this.readChanges ? this.readChanges({ agent: agent.id }) : this.openChanges(agent.id));
					}
				},
			}] : [],
			...connected?.has('gitlab') ? [{ label: `$(git-pull-request) ${vscode.l10n.t("A Merge Request...")}`, detail: vscode.l10n.t("A reviewer agent in a checkout of its own reads it against its ticket and drafts comments for you to post"), run: () => vscode.commands.executeCommand('gemini.team.reviewMergeRequest') }] : [],
			...connected?.has('snyk') || connected?.has('sonar') ? [{ label: `$(checklist) ${vscode.l10n.t("Run Checks on a Branch...")}`, detail: vscode.l10n.t("The team's checks on any branch, with Gemini fixing what fails"), run: () => vscode.commands.executeCommand('gemini.team.runChecksOnBranch') }] : [],
		];
		const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t("Review"), placeHolder: vscode.l10n.t("What to review") });
		await picked?.run();
	}

	/** The Verify row of agent `id`'s Changes panel: its repository's checks and their last result. */
	/** The step agent `id`'s session is for, when its work goes in steps (runPhase.ts). */
	phaseOf(id: string): RunPhase | undefined {
		return this.model.agent(id)?.phase;
	}

	verifyView(id: string): VerifyView | undefined {
		return this.features.verifyView(id);
	}

	/** The Runs cut off at a step GeminiCode drives, for Home's Resume. */
	cutOffRuns(): ReturnType<AgentFeatures['cutOffRuns']> {
		return this.features.cutOffRuns();
	}

	resumeRun(id: string): Promise<void> {
		return this.features.resumeRun(id);
	}

	/** The card of agent `id`'s Run, for its Changes panel. */
	runView(id: string): VerifyView | undefined {
		return this.features.runView(id);
	}

	verifyAct(id: string, action: VerifyAction): Promise<void> {
		return this.features.verifyAct(id, action);
	}

	/** From the composer: keep going until a command the user names passes. */
	async verifyGoal(id: string): Promise<void> {
		await this.features.primeVerify(id);
		await this.features.verify.askGoal(id);
	}

	/** The choice the Try button runs for the agent's repository. Open Merge Request needs GitLab. */
	tryChoiceOf(id: string): TryChoice {
		const choice = this.tryChoices.get(this.tryKey(id));
		return choice === 'mr' && !this.mergeRequests() ? 'try' : choice;
	}

	/**
	 * The branch a merge of agent `id`'s work goes into: what its workspace
	 * folder has checked out, as last read from `.git/HEAD`. The first call
	 * for a folder reads it and starts watching it, and the Changes panel is
	 * drawn again whenever the branch turns out to have changed, so the merge
	 * button names the branch the user is on now.
	 */
	mergeIntoOf(id: string): string | undefined {
		const folder = this.tryKey(id);
		if (!folder) {
			return undefined;
		}
		if (!this.headWatched.has(folder)) {
			this.headWatched.add(folder);
			this.readCheckedOut(folder);
			background('Watching the checked-out branch', findGitDir(folder).then(gitDir => {
				if (!gitDir) {
					// Not a repository now: asked again the next time the panel is drawn.
					this.headWatched.delete(folder);
					return;
				}
				// A checkout writes HEAD by renaming a lock file over it, which shows as a change or as a creation.
				const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(gitDir), 'HEAD'));
				const read = () => this.readCheckedOut(folder);
				this.disposables.push(watcher, watcher.onDidChange(read), watcher.onDidCreate(read));
			}));
		}
		return this.checkedOut.get(folder);
	}

	/** Reads `folder`'s checked-out branch and, when it changed, draws again what names it: the Changes panel of an agent of that folder, and the cards of its threads. */
	private readCheckedOut(folder: string): void {
		background('Reading the checked-out branch', readGitHead(folder).then(branch => {
			if (branch === this.checkedOut.get(folder)) {
				return;
			}
			if (branch) {
				this.checkedOut.set(folder, branch);
			} else {
				this.checkedOut.delete(folder);
			}
			const front = this.focusedSource;
			if (front && this.tryKey(front.agentId) === folder) {
				this.redrawChanges();
			}
			for (const record of this.model.agents) {
				if (record.project?.role === 'thread' && this.tryKey(record.id) === folder) {
					this.projects.refreshThread(record.id);
				}
			}
		}));
	}

	/** Opens `file`, a Markdown file agent `id` created, in the rich Markdown editor beside its chat; false when it can't. */
	openMarkdown(id: string, file: string, preserveFocus: boolean): Promise<boolean> {
		return this.features.openMarkdown(id, file, preserveFocus);
	}

	/** The repository agent `id`'s work was taken into as the user's own uncommitted changes (Take Changes), if it was. */
	takenInto(id: string): string | undefined {
		const tried = this.model.agent(id)?.tried;
		return tried?.repos.map(repo => repo.repository).find(repository => takenIn(tried, repository));
	}

	/** Whether GitLab is connected, so the Try chevron's menu (webview-src/tryChoiceMenu.ts) offers Open Merge Request. */
	mergeRequests(): boolean {
		return !!this.teamTools?.connectors.gitlab;
	}

	/** A pick from the Try chevron's menu: remembered for the repository, then run. Open Merge Request needs GitLab. */
	async chooseTry(id: string, choice: TryChoice): Promise<boolean> {
		if (choice === 'mr' && !this.mergeRequests()) {
			return false;
		}
		await this.tryChoices.set(this.tryKey(id), choice);
		this.refreshTryLabels(id);
		return this.mergeBack(id);
	}

	/** The repository a choice is remembered for: the agent's workspace folder. */
	private tryKey(id: string): string {
		const record = this.model.agent(id);
		return (record && this.model.workspace(record.workspaceId)?.folder) ?? '';
	}

	/** The label of every Try button in the repository follows the new choice. */
	private refreshTryLabels(id: string): void {
		const key = this.tryKey(id);
		for (const record of this.model.agents) {
			if (this.tryKey(record.id) === key) {
				this.projects.refreshThread(record.id);
			}
		}
		this.redrawChanges();
		this.onDidChangeAgentsEmitter.fire();
	}

	/**
	 * Draws the Changes panel of the agent in front again, when what its
	 * button says changed (the remembered choice, the branch a merge goes
	 * into) and none of its files did. The panel may have the focus itself,
	 * so this goes by the agent last in front, not the active tab.
	 */
	private redrawChanges(): void {
		this.onDidFocusEmitter.fire(this.focusedSource);
	}

	/** Whether an agent's work is being tried in the user's checkout now. */
	isTrying(id: string): boolean {
		return this.model.agent(id)?.tried?.state === 'trying';
	}

	/** Try in Workspace and the rest (agentTries.ts); returns whether it did. */
	tryAction(id: string, action: TryAction): Promise<boolean> {
		const tries = this.features.tries;
		switch (action) {
			case 'try': return tries.tryIn(id);
			case 'keep': return tries.keep(id);
			case 'takeBack': return tries.takeBack(id);
			case 'send': return tries.sendEdits(id);
			case 'resolve': return tries.openConflict(id).then(() => true);
			case 'discard': return tries.discard(id);
			case 'restore': return tries.restore(id);
		}
	}

	/** Home's Keep on an idle copy: it leaves the list until it has sat as long again. */
	keepIdle(id: string): void {
		this.model.keepIdle(id);
		this.refresh();
	}

	/** Remove Agent, asked: a project's thread through its project, which names its work; any other through the Remove dialog. */
	private async askRemove(id: string): Promise<void> {
		const record = this.model.agent(id);
		if (record) {
			await (record.project?.role === 'thread' ? this.projectAgents.undoThread(id) : this.removal.removeAgent({ kind: 'agent', record, folder: this.model.folderOf(record) ?? '' }));
		}
	}

	/** Home's Remove on an idle copy: Remove Agent, which asks first and names what goes. */
	async removeFromHome(id: string): Promise<void> {
		const record = this.model.agent(id);
		if (record && !record.project) {
			await this.removal.removeAgent({ kind: 'agent', record, folder: this.model.folderOf(record) ?? '' });
		}
	}

	/** Stops the agent's current turn, as its Stop button does, even while its session still opens. */
	stopTurn(id: string): void {
		this.live.get(id)?.controller.stop();
	}

	/**
	 * Every tool call, edit and status change asks for a refresh; doing them
	 * together once per frame keeps a busy turn from redrawing the tree,
	 * Home, the title bar and the tabs dozens of times.
	 */
	private refresh(agentId?: string): void {
		if (agentId === undefined) {
			this.refreshAll = true;
		} else {
			this.refreshRows.add(agentId);
		}
		this.refreshTimeout ??= setTimeout(() => {
			this.refreshTimeout = undefined;
			this.refreshNow();
		}, 16);
	}

	private refreshNow(): void {
		const rows = this.refreshAll ? undefined : [...this.refreshRows];
		this.refreshAll = false;
		this.refreshRows.clear();
		this.tree.redraw(rows);
		this.tree.updateClock();
		this.indicators.updateBadge();
		this.indicators.updateTitleBar(this.summaries());
		this.indicators.updateTabs();
		// A fork's card in its parent's chat follows the fork, and catches up when the parent's chat starts.
		for (const record of this.model.agents) {
			const parent = record.forkedFrom?.agent;
			if (parent && (!rows || rows.includes(record.id) || rows.includes(parent))) {
				this.forks.refreshCard(record.id);
			}
		}
		this.onDidChangeAgentsEmitter.fire();
	}

	/** A fork card's buttons, as a thread's card handles them (projects.ts, `threadAction`). */
	private async forkAct(id: string, action: Exclude<ForkAction, 'open' | 'merge'>, choice: unknown, state: vscode.Memento): Promise<void> {
		const record = this.model.agent(id);
		if (!record) {
			return;
		}
		switch (action) {
			case 'prepare':
				// Its session starts ahead of the click; nothing on the card changes.
				if (!this.live.has(id) && !isArchived(record, Date.now())) {
					this.tabs.ensureLive(id);
				}
				return;
			case 'stop':
				this.stopTurn(id);
				break;
			case 'review':
				await this.openChanges(id);
				break;
			case 'remove':
				await this.askRemove(id);
				break;
			case 'tryMenu':
				if (isTryChoice(choice)) {
					await this.chooseTry(id, choice);
				}
				break;
			case 'guide':
			case 'dismissGuide':
				await state.update('gemini.tries.guideSeen', action === 'dismissGuide' || undefined);
				break;
			case 'terminal':
				await this.sideLinks.openTerminal(id);
				break;
			case 'checks':
				await vscode.commands.executeCommand('gemini.team.runChecks', id);
				break;
			case 'retry': {
				const controller = this.tabs.ensureLive(id)?.controller;
				const last = controller?.conversation.findLast(item => item.kind === 'user');
				if (controller && last?.kind === 'user') {
					await controller.send(last.text, [], last.from);
				}
				break;
			}
			default:
				await this.tryAction(id, action);
		}
		this.refresh();
	}

	private setRefreshing(visible: boolean): void {
		if (visible && !this.refreshTimer) {
			this.refreshTimer = setInterval(() => this.refresh(), 60_000);
		} else if (!visible && this.refreshTimer) {
			clearInterval(this.refreshTimer);
			this.refreshTimer = undefined;
		}
		this.tree.updateClock();
	}

	/** Where the next agent most likely starts: where the last one did, else the first open folder. */
	private likelyFolder(): string | undefined {
		const last = [...this.model.snapshot().agents].filter(a => !a.worktree).sort((a, b) => b.createdAt - a.createdAt)[0];
		const folder = last && this.model.workspace(last.workspaceId)?.folder;
		return folder ?? vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === 'file')?.uri.fsPath;
	}

	/** Shows the agent in its own tab, else the shared one, starting its session if it has none in this window. */
	open(id: string): Promise<void> {
		return this.tabs.open(id);
	}

	/** The search popup's rows and what they open (universalSearch.ts), loaded from dist/onDemand.js with the first search. */
	get search(): UniversalSearch {
		return this.universalSearch ??= new (extensionChunk<typeof import('../onDemand')>('onDemand')().UniversalSearch)(this.chatsDir, {
			agents: () => this.model.agents.map(record => {
				const folder = this.model.workspace(record.workspaceId)?.folder ?? '';
				return { id: record.id, title: record.title, project: path.basename(folder) || folder, createdAt: record.createdAt, updatedAt: record.updatedAt };
			}),
			conversation: id => this.live.get(id)?.controller.conversation,
			files: (query, limit) => this.workspaceFiles.search(query, limit),
			openAgent: id => this.tabs.open(id),
			openAt: async (id, match, terms) => {
				await this.tabs.open(id);
				this.live.get(id)?.controller.revealItem(match.itemId, match.fingerprint, terms);
			},
		});
	}

	/** Opens the agent's changes in the multi-diff editor, starting it to read them if needed. */
	openChanges(id: string, only?: readonly string[]): Promise<void> {
		return this.tabs.openChanges(id, only);
	}

	/** The agent whose changes show: the one whose tab was last in front. */
	get focusedSource(): ChangesSource | undefined {
		return this.tabs.focusedSource;
	}

	/**
	 * The modes a new agent may start in, in the CLI's words: what a running
	 * session offers, else the window's own agent's, else the CLI's list; less
	 * what policy turns off.
	 */
	startModes(): HomeMode[] {
		const offered = [...this.live.values()].map(live => live.session.client.settings.mode?.available).find(modes => modes?.length) ?? this.service.client.settings.mode?.available;
		return startModeList(offered, modeId => isModeAllowed(getApprovalPolicy(), modeId)).map(mode => ({ id: mode.id, name: mode.name, description: mode.description ?? '' }));
	}

	/** The CLI's own Default Approval Mode (`general.defaultApprovalMode`), read from its settings when the agent starts; what a new agent starts in unless `gemini.agents.defaultMode` is set. */
	get cliDefaultMode(): string | undefined {
		if (this._cliDefaultMode === undefined) {
			// Not read yet: the first asker gets the CLI's own default, the next ones what the file says.
			void this.refreshCliDefaultMode();
		}
		return this._cliDefaultMode;
	}

	private async refreshCliDefaultMode(): Promise<void> {
		const settings = await readSettingsFile(path.join(geminiDir(), 'settings.json')).catch(() => ({}));
		this._cliDefaultMode = readCliPreferences(settings).defaultApprovalMode;
	}

	/**
	 * Saves every open agent's conversation and the agent list, and resolves
	 * once they are written; for deactivate, so a reply that ended just before
	 * a reload or quit is kept.
	 */
	saveAll(): Promise<void> {
		return this.persistence.saveAll();
	}

	dispose(): void {
		this.disposing = true;
		for (const id of [...this.live.keys()]) {
			this.stop(id, true);
		}
		this.setRefreshing(false);
		this.spare.dispose();
		clearTimeout(this.refreshTimeout);
		this.persistence.dispose();
		this.model.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}
}
