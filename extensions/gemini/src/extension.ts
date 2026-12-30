/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import * as vscode from 'vscode';
import { validateProjectId } from './acp/projectId';
import { filesToAttach, selectionsToAttach } from './host/addToChat';
import { AppUpdateNotice } from './host/appUpdateNotice';
import { removeOldAccent } from './host/oldAccent';
import { AgentService } from './host/agentService';
import { AgentHome, openHomeEarly } from './host/agentHome';
import { AgentWarmup } from './host/agentWarmup';
import { AgentsView, loadSavedAgents } from './host/agentsView';
import { TerminalGemini } from './host/terminalGemini';
import { tildify } from './host/displayText';
import { ChangesPanel } from './host/changesPanel';
import { applyLayoutDefaults } from './host/layoutDefaults';
import { CliManager } from './host/cliManager';
import { DiffPreview } from './host/diffPreview';
import { errorMessage } from './acp/errors';
import { PromptEnhancer } from './acp/promptEnhancer';
import { configSection, getAgentCommand, getProjectSettings, getWorkspaceCwd, loadProductInfo, productInfo, setAgentEnvOverride, setStorageDirs } from './host/configuration';
import { initModelList, initModelPreference, knownModelList } from './host/modelPreference';
import { initReactionRecents } from './host/chatReactions';
import { agentResearchMs, defaultConcurrency } from './acp/research';
import { SetupState } from './host/setupState';
import { describeCliSource, GeminiStatusBar } from './host/statusBar';
import { findCliEntry, QuickEdits } from './host/quickEdits';
import { UsageMeter } from './host/usageMeter';
import { forgetSkills, initTeamCommands } from './host/teamCommands';
import { KeepAwake } from './acp/keepAwake';
import { debugLogName } from './acp/mcpDiagnostics';
import { BrowserTools } from './host/browserTools';
import { editorFolder, TeamConnections } from './host/teamConnections';
import { inRepository } from './acp/worktrees';
import { Reviews } from './host/reviews';
import { setupCommandFor } from './host/agents/agentWorktrees';
import { setTraceFile, setTraceFolder } from './host/traceCommand';
import { scheduleStorageMaintenance } from './host/storageMaintenance';
import type { MrPanel } from './host/mrPanel';
import { chunkLoader, LazyFeature, setExtensionDir } from './host/lazyFeature';
import { teamRequest } from './acp/teamHttp';
import { openTeamLink } from './host/teamLinks';
import { WorkspaceFileIndex } from './host/workspaceFiles';
import { WorkspaceIndex } from './host/workspaceIndex';
import { DocsSources } from './host/docsSources';
import { measureFolderContextCost } from './host/contextCostProbe';
import { ContextMeasures } from './host/chat/chatContext';
import { FixWithGemini } from './host/quickFix';
import { parseMemoryList, runCliCommands } from './acp/cliCommands';
import { agentFileAccessPolicy, disposeGitIgnore, replaceFileText } from './host/workspaceFileSystem';
import { checkFileAccess } from './acp/fileAccess';
import { DebugEntry } from './host/debug/debugEntry';
import { logErrorCommand } from './host/errorNotice';
import { beginStartup } from './host/startup';
import { background, setBackgroundLog } from './host/background';
import { withRecentLog } from './host/recentLog';
import { registerReportProblem } from './host/reportProblem';
import { keepAgentFoldersOutOfSourceControl } from './host/scmFolders';
import { registerTroubleshoot } from './host/troubleshoot';

/** Finishes the writes that must outlive the window; set by activate. */
let saveBeforeExit: (() => Promise<void>) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const activationStart = Date.now();
	// Modules that load a chunk find it beside this file, which in a development build is not beside them.
	setExtensionDir(__dirname);
	// A picked accent colour from an earlier version is removed once.
	void removeOldAccent();
	// The log's recent lines are kept for Report a Problem.
	const { channel: log, recent: recentLog } = withRecentLog(vscode.window.createOutputChannel('Gemini', { log: true }));
	setBackgroundLog(log);
	// One line per launch, to measure startup on real machines (FINDINGS.md, startup marks): once the first
	// session opens, and again with every mark once the first reply's text arrives. scripts/startup-log.mts reads them.
	const marks = beginStartup(activationStart, () => log.info(marks.line()));
	// Nothing is awaited before Home's page is open, and there is one wait in all, for the agent list and the product
	// info together: each await hands the starting extension host to every other extension, which cost Home and the
	// agent's start up to a second apiece (FINDINGS.md, startup marks).
	const savedAgents = loadSavedAgents(context);
	const product = loadProductInfo().then(() => void marks.mark('product loaded'));
	// Home's page needs nothing from disk: it is on screen while the agent list is read, and Home takes it over below.
	const earlyHome = openHomeEarly(context.extensionUri);
	initModelPreference(context.globalState);
	initReactionRecents(context.globalState);
	setStorageDirs({
		managedCli: vscode.Uri.joinPath(context.globalStorageUri, 'gemini-cli').fsPath,
		bundledCli: vscode.Uri.joinPath(context.extensionUri, 'cli').fsPath,
		toolPolicy: vscode.Uri.joinPath(context.globalStorageUri, 'policy').fsPath,
	});
	const teamCommandStore = initTeamCommands(log);
	// The CLI's debug log, one per window's process (GEMINI_DEBUG_LOG_FILE), so windows never empty each other's.
	const service = new AgentService(log, vscode.Uri.joinPath(context.globalStorageUri, 'cli-logs', debugLogName()).fsPath, context.globalState);
	// GeminiCode's own trust rules once the window has settled: Agent Setup lists them, and reviews are never trusted.
	const ownTrust = setTimeout(() => background('Setting up GeminiCode\'s own trust rules', service.trust.startup()), 3000);
	context.subscriptions.push({ dispose: () => clearTimeout(ownTrust) });
	// Source Control keeps to the user's checkout: agents', threads' and reviews' folders are closed there as they open.
	background('Keeping agents\' folders out of Source Control', keepAgentFoldersOutOfSourceControl(context.subscriptions, log));
	const diffPreview = new DiffPreview();
	// The @ picker's list comes from the workspace index once it is built (set below), else from the host's own walk.
	const indexForFiles: { current?: WorkspaceIndex } = {};
	const fileIndex = new WorkspaceFileIndex(folder => indexForFiles.current?.files(folder) ?? Promise.resolve(undefined));
	// Rewrites run on the agent process every chat shares, in an empty folder of their own.
	const enhancer = new PromptEnhancer(service.runtime, {
		cwd: vscode.Uri.joinPath(context.globalStorageUri, 'enhance').fsPath,
		start: () => service.isStarted || service.restart(),
		// One direct request when inline edit's are on; the CLI otherwise, or when it fails.
		direct: (request): Promise<string | undefined> => quickEdits.enhancePrompt(request),
		onDirectFailed: err => log.info(`Prompt enhancement's direct request failed (${errorMessage(err)}); asking the CLI`),
		onDidEnhance: ({ ms, model }) => log.info(`Prompt enhanced in ${ms} ms with ${model ?? 'the default model'}`),
	});
	// The agent process starts while the agent list is read: on real machines it takes 6 to 21 s to answer, so every
	// millisecond before its spawn is added to the first prompt. Starting it needs the product info (an organisation's
	// default project), the settings and the sign-in; the launch's own checks (folder trust, the CLI's patch, the
	// policy files) run before the spawn as they always did, and no session opens or prompt goes out before the
	// agents below exist.
	const setup = new SetupState(service, context.globalState);
	const warmup = new AgentWarmup(service, () => setup.isSetUp, log, product);
	// For Home's card after a start: when the window opened and when the agent was first ready.
	const activatedAt = Date.now();
	let readyAt: number | undefined;
	context.subscriptions.push(service.onDidChangeStatus(status => {
		if (status.phase === 'ready' && readyAt === undefined) {
			readyAt = Date.now();
		}
	}));
	const started = service.onDidStart(times => {
		started.dispose();
		marks.mark('agent spawned', times.spawnedAt);
		marks.mark('agent ready', times.spawnedAt + times.processReadyMs);
		marks.mark('first session', times.spawnedAt + times.firstSessionMs);
		log.info(marks.line());
	});
	context.subscriptions.push(started);
	const [agents] = await Promise.all([savedAgents, product]);
	marks.mark('records loaded');
	const agentsView = new AgentsView(context, service, diffPreview, fileIndex, enhancer, agents);
	saveBeforeExit = () => agentsView.saveAll();
	// Agents mode's Changes panel follows the agent in front, as the Changes view does.
	const changesPanel = new ChangesPanel(context.extensionUri);
	changesPanel.show(agentsView.focusedSource);
	void applyLayoutDefaults(context);
	// Add to Chat goes to the agent tab in front, else the running agent used last, else a new agent.
	const chatInFront = (orNew = false) => agentsView.chatFor(orNew);
	const quickEdits = new QuickEdits(agentsView.review, log, context.globalState);
	const statusBar = new GeminiStatusBar(service);
	const usageMeter = new UsageMeter(quickEdits.client, log);
	agentsView.usage = usageMeter;
	// Drafts a project's Memory text with the same direct request quick edits use.
	agentsView.direct = request => quickEdits.enhancePrompt(request);
	initModelList({
		quotaModels: () => {
			const reading = usageMeter.reading;
			return reading?.kind === 'ok' ? reading.quota.map(q => q.model) : undefined;
		},
		workspaceFolder: getWorkspaceCwd,
	});
	const browserTools = new BrowserTools(String(context.extension.packageJSON.version ?? ''), log, {
		stop: agent => agentsView.stopTurn(agent),
		title: agent => agentsView.agentTitle(agent) ?? vscode.l10n.t("Agent"),
		open: () => agentsView.summaries().filter(agent => agent.state !== 'stopped'),
		attach: async (agent, attachments) => {
			await agentsView.open(agent);
			await agentsView.controllerOf(agent)?.addAttachments(attachments);
		},
		showSharedPage: async agent => {
			await agentsView.open(agent);
			await agentsView.controllerOf(agent)?.refreshSharedPage();
		},
		sharedPageChanged: agent => void agentsView.controllerOf(agent)?.refreshSharedPage(),
		attachToFront: async attachments => (await chatInFront(true))?.addAttachments(attachments),
		model: agent => agentsView.controllerOf(agent)?.model,
		newAgent: page => agentsView.newAgentFor(page),
		recent: () => agentsView.summaries().filter(agent => agent.state === 'stopped' && agent.project?.role !== 'coordinator').slice(0, 10)
			.map(agent => ({ id: agent.id, title: agent.title, detail: tildify(agent.worktree?.folder ?? agent.folder) })),
		wake: agent => agentsView.open(agent),
		send: (agent, text, attachments) => void agentsView.controllerOf(agent)?.send(text, attachments),
	});
	agentsView.browser = browserTools;
	const teamTools = new TeamConnections(context, String(context.extension.packageJSON.version ?? ''), log);
	agentsView.teamTools = teamTools;
	// The indexer runs from indexer.js beside this file, in out/ or dist/.
	const workspaceIndex = new WorkspaceIndex({ script: path.join(__dirname, 'indexer.js'), version: String(context.extension.packageJSON.version ?? ''), log });
	// One status bar item for the team tools, the index and the audit log too.
	statusBar.attach({ connections: teamTools, index: workspaceIndex, audit: teamTools.audit });
	agentsView.index = workspaceIndex;
	indexForFiles.current = workspaceIndex;
	// The @ picker reads the index's file list again only when the index says it changed, where it used to every 10 s.
	context.subscriptions.push(workspaceIndex.onDidChangeStatus(status => { if (status.state.kind !== 'building') { fileIndex.indexChanged(); } }));
	const docsSources = workspaceIndex.docs = new DocsSources(workspaceIndex, log);
	// A tool connecting, or the browser or the index turned on or off, changes what a new session gets: the spare follows.
	context.subscriptions.push(
		workspaceIndex,
		docsSources,
		new LazyFeature(['gemini.index.open', 'gemini.index.rebuild', 'gemini.index.pause', 'gemini.index.addDocs'], () => new (pages().IndexPage)(context.extensionUri, workspaceIndex, docsSources, agentsView, service, context.globalState)),
		workspaceIndex.onDidChangeEnabled(() => agentsView.refreshSpare()),
		teamTools.onDidChange(() => agentsView.refreshSpare()),
		vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration(`${configSection}.browser`) && agentsView.refreshSpare()),
	);
	// Agents' research tool runs the research engine from dist/onDemand.js on the agent process, as a side question that reads the code does.
	workspaceIndex.research = async (folder, question) => {
		const run = new (onDemand().ResearchRun)(question, {
			runtime: service.runtime,
			cwd: folder,
			mcpServers: worker => workspaceIndex.mcpServersFor(worker, folder),
			release: worker => workspaceIndex.forgetAgent(worker),
			ask: (system, prompt, signal) => enhancer.ask(system, prompt, signal),
			outline: await workspaceIndex.outlineOf(folder).catch(() => undefined),
			concurrency: defaultConcurrency,
			onProgress: progress => progress.state === 'done' || progress.state === 'failed' ? log.info(`Research for an agent in ${folder}: ${progress.state}, ${progress.slices.length} parts`) : undefined,
		});
		// Stopped in time to answer before the CLI's own limit on a tool call.
		const deadline = setTimeout(() => run.stop(), agentResearchMs);
		try {
			return await run.run();
		} finally {
			clearTimeout(deadline);
		}
	};
	// What every model call in a folder carries: Agent Setup's Context per model call, and the chat's usage popover (/context).
	const measureContext = (folder: string, servers: readonly string[]) => measureFolderContextCost({
		folder,
		servers,
		// What a new agent's session gets from GeminiCode itself.
		geminicodeServers: () => [...browserTools.spareServers(), ...teamTools.spareServers(), ...workspaceIndex.spareServers(folder)],
		emptyFolder: vscode.Uri.joinPath(context.globalStorageUri, 'context-probe').fsPath,
		connection: async () => connection().AgentConnection,
		log: message => log.info(message),
	});
	const contextMeasures = new ContextMeasures(context.globalState, {
		measure: measureContext,
		// The CLI lists the context files it loaded itself, without a model call, in a hidden session.
		ruleFiles: async folder => {
			const [reply] = await runCliCommands(service.runtime, folder, ['/memory list']);
			return reply === undefined ? undefined : parseMemoryList(reply);
		},
		log: message => log.info(message),
	});
	agentsView.contextCost = contextMeasures;
	// Pages opened on request and tools used rarely load from bundles of their own, the first time one of their commands runs.
	const pages = chunkLoader<typeof import('./pages')>(__dirname, 'pages');
	const onDemand = chunkLoader<typeof import('./onDemand')>(__dirname, 'onDemand');
	// The ACP SDK's bundle: the agent's connection, the context probe's and the benchmark's.
	const connection = chunkLoader<typeof import('./connection')>(__dirname, 'connection');
	const confluence = chunkLoader<typeof import('./confluence')>(__dirname, 'confluence');
	teamTools.useConfluence(() => new (confluence().ConfluenceFeature)({
		extensionUri: context.extensionUri,
		storageDir: context.globalStorageUri.fsPath,
		accounts: () => teamTools.connectors.confluence ?? [],
		request: (url, request) => teamRequest('confluence', url, request),
		write: (name, args) => teamTools.tryWrite(name, args),
		openLink: openTeamLink,
		agentInFront: () => agentsView.activeAgentId(),
		log,
	}));
	// Debug mode: its route is in every session while it is turned on, and its code loads with its first command.
	const debug = chunkLoader<typeof import('./debug')>(__dirname, 'debug');
	const debugEntry = agentsView.debug = new DebugEntry(String(context.extension.packageJSON.version ?? ''), context.globalStorageUri, entry => new LazyFeature(['gemini.debug.start', 'gemini.debug.askWhy', 'gemini.debug.stop', 'gemini.debug.showEvidence', '_gemini.debug.action'], () => new (debug().DebugFeature)({
		context, log, agents: agentsView, entry, service,
		fileAccess: (folder, file) => checkFileAccess(file, 'write', agentFileAccessPolicy(folder)),
	})));
	context.subscriptions.push(debugEntry);
	// The team flows (a ticket, a merge request, the checks, a review's start) load from dist/onDemand.js with their first
	// command. The reviews in progress are the window's from the start: Home lists them, and a reviewer agent only reads.
	const teamFlows: LazyFeature<import('./host/teamFlows').TeamFlows> = new LazyFeature([
		'gemini.team.startOnTicket', 'gemini.team.openMergeRequest', 'gemini.team.moveTicket', 'gemini.team.logTime', 'gemini.team.reviewMergeRequest', 'gemini.team.openReview',
		'gemini.team.actions', 'gemini.team.startNewReview', 'gemini.team.discardReview', 'gemini.team.addressComments', 'gemini.team.fixMergeRequest', 'gemini.team.reopenFlow', 'gemini.team.discardFlow',
		'gemini.team.settleIntent', 'gemini.team.mergeMergeRequest', 'gemini.team.reassignTicket', 'gemini.team.runChecks', 'gemini.team.runChecksOnBranch',
	], () => new (onDemand().TeamFlows)(context.extensionUri, teamTools, agentsView, reviews, { state: context.globalState, inRepository, setupCommandFor, pages }));
	const reviews = new Reviews({
		extensionUri: context.extensionUri, tools: teamTools, agents: agentsView,
		gitlab: () => {
			const gitlab = teamTools.connectors.gitlab;
			if (!gitlab) {
				throw new Error(vscode.l10n.t("Connect GitLab first, in Connections."));
			}
			return gitlab;
		},
		cloneOf: (project, gitlab, askFor, mode) => teamFlows.get().cloneOf(project, gitlab, askFor === undefined ? undefined : { iid: askFor, purpose: mode ? 'address' : 'review' }),
		side: (mr, ticket, folder) => teamFlows.get().reviewSide(mr, ticket, folder),
		fixThreads: (project, iid, threads, started) => teamFlows.get().fixThreads(project, iid, threads, started),
		inRepository, pages,
	});
	// A reviewer only reads, after a restart too: its writes would go out before the user chose what to post.
	teamTools.readOnlyBy(agent => !!reviews.forAgent(agent));
	// An agent whose work goes in steps lists only its step's team tools, after a restart too.
	teamTools.phaseBy(agent => agentsView.phaseOf(agent));
	// A reviewer agent's chat has a chip that opens its review.
	agentsView.reviewChip = agentId => {
		const review = reviews.forAgent(agentId);
		return review && (review.local
			? { label: vscode.l10n.t("Review"), tip: vscode.l10n.t("Open this reader's review: {0}", review.title) }
			: { label: vscode.l10n.t("Review !{0}", review.iid), tip: vscode.l10n.t("Open the review of !{0}: {1}", review.iid, review.title) });
	};
	// Review My Changes and Review > An Agent's Changes: a second reader, whose findings open as a review.
	agentsView.readChanges = of => reviews.openLocal(of);
	agentsView.readFor = (id: string) => reviews.readFor(id);
	agentsView.endReadingFor = (id: string) => reviews.endReadingFor(id);
	agentsView.openReview = agentId => void vscode.commands.executeCommand('gemini.team.openReview', agentId);
	context.subscriptions.push(reviews.onDidChange(() => agentsView.refreshChats()));
	const traceFolder = vscode.Uri.joinPath(context.globalStorageUri, 'traces').fsPath;
	setTraceFolder(traceFolder);
	// The merge request panel loads from dist/onDemand.js the first time the Changes panel is drawn with GitLab or a
	// checks server connected; without one it has nothing to show and is never loaded.
	let mrPanel: MrPanel | undefined;
	changesPanel.team = () => {
		if (!mrPanel && (teamTools.connectors.gitlab || teamTools.connected.has('snyk') || teamTools.connected.has('sonar'))) {
			mrPanel = new (onDemand().MrPanel)(teamTools, agentsView, agent => agentsView.checkResult(agent), (agent, project, iid, text, threads) => teamFlows.get().fixInAgent(agent, project, iid, text, threads));
		}
		return mrPanel;
	};
	// caffeinate watches this process, so it ends with GeminiCode even if GeminiCode crashes.
	const keepAwake = new KeepAwake({ platform: process.platform, pid: process.pid, log: message => log.info(message) });
	const readKeepAwake = () => keepAwake.setEnabled(vscode.workspace.getConfiguration(configSection).get<boolean>('keepAwake', true));
	readKeepAwake();

	context.subscriptions.push(
		log,
		{ dispose: disposeGitIgnore },
		teamCommandStore,
		enhancer,
		service,
		diffPreview,
		fileIndex,
		agentsView,
		changesPanel,
		agentsView.onDidFocus(source => changesPanel.show(source)),
		agentsView.onDidChangeTurn(agent => changesPanel.turnChanged(agent)),
		new AgentHome(context.extensionUri, agentsView, () => warmup.startSoon(), { state: context.globalState, version: productInfo.version ?? String(context.extension.packageJSON.version ?? ''), cli: () => service.status.agentVersion, startup: () => ({ activatedAt, agent: agentPhase(service.status.phase), ...readyAt ? { readyAt } : {} }), reviews: { inProgress: () => reviews.inProgress, onDidChange: reviews.onDidChange, onDidPost: reviews.onDidPost }, ...earlyHome ? { early: earlyHome } : {} }),
		new LazyFeature(['gemini.projectSettings', 'gemini.newSkill'], () => new (pages().SettingsPage)(context.extensionUri, service, {
			getAgentCommand,
			forgetSkills,
			audit: teamTools.audit,
		}, contextMeasures)),
		contextMeasures,
		// A quick fix on every problem: attach it, and the code around it, to the agent in front.
		new FixWithGemini(() => chatInFront(true)),
		quickEdits,
		statusBar,
		usageMeter,
		usageMeter.onDidChange(usage => statusBar.setUsage(usage)),
		setup,
		warmup,
		new LazyFeature(['gemini.appearance'], () => new (pages().Appearance)(context.extensionUri)),
		// Lessons: Home's card runs these; the page and the draft load with the first.
		new LazyFeature(['gemini.lessons.draft', 'gemini.lessons.evidence', 'gemini.lessons.never'], () => new (pages().Lessons)({
			extensionUri: context.extensionUri, store: agentsView.lessons.store, write: replaceFileText, restart: () => void service.restart(),
			ask: (system, prompt, signal) => enhancer.ask(system, prompt, signal),
		})),
		new CliManager(service, context.globalState, log),
		new AppUpdateNotice(context.globalState, log),
		keepAwake,
		browserTools,
		teamTools,
		teamFlows,
		reviews,
		new LazyFeature(['gemini.recordTrace'], () => new (onDemand().TraceRecorder)(service, log, { setTraceFile, setAgentEnvOverride, dir: traceFolder })),
		new LazyFeature(['gemini.runBenchmark'], () => new (onDemand().BenchmarkCommand)(service, log, {
			getAgentCommand,
			knownModelList,
			version: () => productInfo.version,
			runner: async () => connection().benchmark,
		})),
		scheduleStorageMaintenance(context.globalStorageUri.fsPath, log),
		{ dispose: () => mrPanel?.dispose() },
		vscode.commands.registerCommand('gemini.confluence.openDraft', (id?: unknown) => teamTools.openConfluenceDraft(typeof id === 'string' ? id : undefined)),
		new LazyFeature(['gemini.connections'], () => new (pages().ConnectionsPage)(context.extensionUri, teamTools, log)),
		new TerminalGemini({
			terminals: agentsView.terminals,
			attachTo: async (agent, attachments) => {
				await agentsView.open(agent);
				await agentsView.controllerOf(agent)?.addAttachments(attachments);
			},
			attachToFront: async attachments => (await chatInFront(true))?.addAttachments(attachments),
			direct: request => quickEdits.enhancePrompt(request),
		}),
		service.runtime.onDidBecomeBusy(() => keepAwake.setBusy(true)),
		service.runtime.onDidBecomeIdle(() => keepAwake.setBusy(false)),
		vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration(`${configSection}.keepAwake`) && readKeepAwake()),
		vscode.commands.registerCommand('gemini.enhancePrompt', async () => (await chatInFront())?.requestEnhance()),
		vscode.commands.registerCommand('gemini.toggleFollowAgent', async () => (await chatInFront())?.toggleFollowing()),
		vscode.commands.registerCommand('gemini.showUsage', async () => (await chatInFront())?.showUsage()),
		vscode.commands.registerCommand('gemini.sessionApprovals', async () => (await chatInFront())?.manageApprovals()),
		vscode.commands.registerCommand('gemini.addFileToChat', async (uri: unknown, uris: unknown) => {
			const attachments = await filesToAttach(uri, uris);
			return (await chatInFront(true))?.addAttachments(attachments);
		}),
		vscode.commands.registerCommand('gemini.addSelectionToChat', async () => {
			// Read before a new agent's tab takes the editor's place.
			const attachments = selectionsToAttach();
			return (await chatInFront(true))?.addAttachments(attachments);
		}),
		vscode.commands.registerCommand('gemini.showLog', () => log.show()),
		registerTroubleshoot({
			phase: () => agentPhase(service.status.phase),
			account: () => statusBar.accountName,
			project: () => getProjectSettings().resolved?.projectId,
			cli: () => service.status.agentVersion,
			stopped: () => service.status.phase === 'stopped',
		}),
		registerReportProblem({
			recent: recentLog,
			cli: () => service.status.agentVersion ? `${service.status.agentVersion}${describeCliSource(service.cli)}` : undefined,
			lastError: () => {
				const error = agentsView.activeController()?.lastTurnError;
				return error ? { kind: error.error.kind, message: error.text } : undefined;
			},
		}),
		vscode.commands.registerCommand(logErrorCommand, (message: unknown) => typeof message === 'string' && log.error(message)),
		new LazyFeature(['gemini.designSystem.sync'], () => new (onDemand().DesignSystemSync)({
			figma: () => teamTools.connectors.figma,
			defaults: folder => folder ? teamTools.defaults(folder) : teamTools.workspaceDefaults(),
			folders: () => ({ folders: (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath), editor: editorFolder() }),
		}, log)),
		new LazyFeature(['gemini.openAuditLog'], () => new (onDemand().AuditPage)(context.extensionUri, teamTools.audit, id => agentsView.summaries().find(agent => agent.id === id)?.title, {
			globalStorage: context.globalStorageUri.fsPath,
			agents: () => agentsView.storageAgents(),
			worktrees: () => agentsView.storageWorktrees(),
			removeWorktree: (repository, worktree, item) => agentsView.removeStorageWorktree(repository, worktree, item),
			cliVersion: () => service.status.agentVersion,
		})),
		vscode.commands.registerCommand('gemini.checkAgent', async () => onDemand().checkAgent(log, {
			command: await getAgentCommand(),
			cwd: getWorkspaceCwd(),
			connection: async () => connection().AgentConnection,
			findCliEntry,
		})),
		vscode.commands.registerCommand('gemini.restartAgent', () => service.restart()),
		vscode.commands.registerCommand('gemini.completeSetupInTerminal', () => service.completeSetupInTerminal()),
		vscode.commands.registerCommand('gemini.setProjectId', () => setProjectId()),
		vscode.commands.registerCommand('gemini.signIn', () => setup.signIn()),
	);
	marks.mark('services up');
}

export function deactivate(): Promise<void> | undefined {
	// VS Code waits for this (a few seconds at most) before the process ends.
	return saveBeforeExit?.().catch(() => undefined);
}

async function setProjectId(): Promise<void> {
	const config = vscode.workspace.getConfiguration(configSection);
	const value = await vscode.window.showInputBox({
		title: vscode.l10n.t("Google Cloud Project ID"),
		prompt: vscode.l10n.t("The project ID (not the project number) that Gemini bills to, for example my-project-123."),
		value: config.get<string>('projectId') ?? '',
		ignoreFocusOut: true,
		validateInput: input => {
			const problem = input.trim() ? validateProjectId(input.trim()) : undefined;
			return problem === 'numeric' ? vscode.l10n.t("That is a project number. Enter the project ID instead.")
				: problem === 'malformed' ? { message: vscode.l10n.t("This does not look like a project ID."), severity: vscode.InputBoxValidationSeverity.Warning }
					: undefined;
		},
	});
	if (value === undefined) {
		return;
	}
	const target = vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
	await config.update('projectId', value.trim() || undefined, target);
}

/** The agent's phase as Home's startup card names it. */
function agentPhase(phase: string): 'stopped' | 'starting' | 'ready' | 'error' {
	return phase === 'ready' ? 'ready' : phase === 'error' ? 'error' : phase === 'starting' || phase === 'restarting' ? 'starting' : 'stopped';
}
