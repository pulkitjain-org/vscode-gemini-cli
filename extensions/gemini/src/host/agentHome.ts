/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DailyTokenReader, type DailyTokens } from '../acp/dailyTokens';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isModeAllowed } from '../acp/toolPolicy';
import { effectiveStartMode } from '../acp/chatTurns';
import { errorMessage } from '../acp/errors';
import { secretPathReason } from '../acp/fileAccess';
import { collectCommandActions, commandActionKey } from '../acp/hostAllowlists';
import type { JiraSites } from '../acp/jiraSites';
import { attachmentsForFiles } from './addToChat';
import { AgentsView, AgentSummary, relativeTime } from './agentsView';
import { configuredDefaultMode } from './defaultMode';
import { chooseFolder } from './agents/agentStarts';
import { startsQuietly } from './agentWarmup';
import { detectAuth } from '../acp/directRequest';
import { tildify } from './displayText';
import { configSection, getApprovalPolicy, getProjectSettings } from './configuration';
import { preferredModel } from './modelPreference';
import { moveCard, toggleCard, type DashboardLayout } from '../acp/dashboard';
import { developerToolsOn } from './developerTools';
import { buildDashboard, DashboardInput, StartupState } from './homeDashboard';
import { FromHome, HomeAction, HomeCardId, HomeProject, HomeView, ToHome } from './panelProtocol';
import { HomeStrings } from './panelStrings';
import { TeamData } from './teamData';
import { teamToolIds } from '../acp/teamHttp';
import type { TeamConnections } from './teamConnections';
import { projectsEnabled } from './projects';
import { agentsColumn } from './editorPlacement';
import { createNonce, escapeAttribute } from './webviewHtml';
import { openTeamLink } from './teamLinks';
import { showError } from './errorNotice';
import { markStartup } from './startup';
import { background } from './background';

const homeViewType = 'gemini.agentHome';
const layoutKey = 'gemini.home.layout';
const firstConnectedKey = 'gemini.home.firstConnectedAt';
/** Whether the CLI had a saved sign-in when Home last looked, for the first view of the next launch. */
const signedInKey = 'gemini.home.signedIn';
/** How fresh the tools' data must be when Home shows or the window gets focus. */
const showRefreshMs = 60_000;
/** How often the tools' data is refreshed while Home is visible. */
const visibleRefreshMs = 5 * 60_000;
const weekMs = 7 * 24 * 60 * 60_000;

export interface HomeOptions {
	readonly state: vscode.Memento;
	readonly version: string;
	/** The running Gemini CLI's version, for the Gemini card. */
	readonly cli?: () => string | undefined;
	/** What came back since the window opened, for the card shown after a start. */
	readonly startup?: () => StartupState;
	/** Merge request reviews in progress, and when they change. */
	readonly reviews?: { readonly inProgress: () => DashboardInput['reviewsInProgress']; readonly onDidChange: vscode.Event<void>; readonly onDidPost?: vscode.Event<void> };
	/** Home's page when activation opened it ahead of the agent list (`openHomeEarly`). */
	readonly early?: EarlyHome;
}

/** Home's page, opened before there is anything to show in it but its composer, with what it has said since. */
export interface EarlyHome {
	/** The page; undefined when it could not be opened. */
	readonly panel: Promise<vscode.WebviewPanel | undefined>;
	/** Whether the user closed it meanwhile. */
	readonly closed: () => boolean;
	/** Stops keeping the page's messages and gives those it sent so far, its `ready` among them. */
	readonly take: () => FromHome[];
}

/**
 * Opens Home's page at once, as activation starts: its HTML needs nothing
 * that is read from disk, so it is on screen while the agent list is read,
 * and `AgentHome` takes it over when the list is there. Undefined when Home
 * does not open at startup.
 */
export function openHomeEarly(extensionUri: vscode.Uri): EarlyHome | undefined {
	if (!vscode.workspace.getConfiguration(configSection).get<boolean>('home.openOnStartup', true)) {
		return undefined;
	}
	const messages: FromHome[] = [];
	let listener: vscode.Disposable | undefined;
	let closed = false;
	const panel = agentsColumn().then(viewColumn => {
		const opened = AgentHome.open(extensionUri, viewColumn, false);
		listener = opened.webview.onDidReceiveMessage((message: FromHome) => messages.push(message));
		opened.onDidDispose(() => closed = true);
		return opened;
	}).catch(() => undefined);
	return {
		panel,
		closed: () => closed,
		take: () => {
			listener?.dispose();
			return messages.splice(0);
		},
	};
}
/** How often agent updates reach the page at most. */
const updateDelayMs = 200;
/** How long Home trusts its last reading of the saved sign-in. */
const signInCheckMs = 5_000;

type Mode = 'agents' | 'editor';

/**
 * Home: the dashboard GeminiCode opens with. A composer starts a new agent in
 * one step; under it the cards: what is pending on the user, their tickets,
 * the agents, and the ones the gear menu turns on (quality, Gemini). Each
 * card's query is in its title's tooltip; a server's trouble is a banner. It
 * opens in front at every launch (`gemini.home.openOnStartup`), whenever the
 * editor area is empty in Agents mode, and from the Agents pane. The tools'
 * data shows at once from the last answers and refreshes in the background
 * while the page is visible; nothing here starts the Gemini CLI.
 */
/** Commands the page's own controls run, with no arguments, beside those the host sends in a view: Connect, and the gear menu's Settings. */
const pageCommands: ReadonlySet<string> = new Set(['gemini.connections', 'gemini.projectSettings']);

/** How old Home's reading of the day's tokens may be before it is taken again. */
const tokensMaxAgeMs = 60_000;

export class AgentHome implements vscode.Disposable {

	private panel: vscode.WebviewPanel | undefined;
	private mode: Mode = 'editor';
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** The last view posted, to skip posting the same one again. */
	private lastView: string | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly teamData: TeamData | undefined;
	private refreshTimer: ReturnType<typeof setInterval> | undefined;
	/** The day's tokens from the CLI's chat files, as last read, and when. */
	private readonly tokenReader = new DailyTokenReader();
	private tokens: DailyTokens | undefined;
	private tokensAt = 0;
	private readingTokens = false;
	private signIn: { readonly at: number; readonly quiet: Promise<boolean> } | undefined;
	/** The card whose whole list the page has open in its popup. */
	private listCard: HomeCardId | undefined;
	/** Files the user picked or dropped for the comment box: the only paths a comment may upload. */
	private readonly commentFilePaths = new Set<string>();
	/** The command actions in the view last sent to the page: the only commands its buttons may run; replaced with each view. */
	private sentActions = new Set<string>();

	/** `onTyping` runs when the user starts typing a task, so the agent can start meanwhile. */
	constructor(private readonly extensionUri: vscode.Uri, private readonly agents: AgentsView, private readonly onTyping: () => void = () => undefined, private readonly options?: HomeOptions) {
		const team = agents.teamTools;
		if (team && options) {
			this.teamData = new TeamData(options.state, team);
			this.disposables.push(this.teamData, this.teamData.onDidChange(() => this.schedule()), team.onDidChange(() => {
				if (team.connected.size && !options.state.get<number>(firstConnectedKey)) {
					void options.state.update(firstConnectedKey, Date.now());
				}
				this.schedule();
			}));
		}
		// One click back to Home from anywhere: the house at the start of the title bar (geminiModes.ts) runs gemini.home.
		this.disposables.push(
			vscode.commands.registerCommand('gemini.home', () => this.show(false)),
			vscode.window.onDidChangeWindowState(state => state.focused && this.panel?.visible && this.refreshTools(showRefreshMs)),
			agents.usage?.onDidChange(() => this.schedule()) ?? { dispose: () => undefined },
			options?.reviews?.onDidChange(() => this.schedule()) ?? { dispose: () => undefined },
			// What a review posted changes its row here (threads left, approvals), so the cards are read again as Refresh does.
			options?.reviews?.onDidPost?.(() => this.refreshTools(0, true)) ?? { dispose: () => undefined },
			// GeminiCode's workbench reports the window mode.
			vscode.commands.registerCommand('_gemini.modeChanged', (mode: Mode) => this.setMode(mode)),
			vscode.window.tabGroups.onDidChangeTabs(e => {
				// Closing Agent Home itself leaves the area empty on purpose.
				if (this.mode === 'agents' && e.closed.length && !e.closed.some(isHomeTab) && openTabs() === 0) {
					this.show(true);
				}
			}),
			agents.onDidChangeAgents(() => this.schedule()),
			agents.onDidChangeLessons(() => this.schedule()),
			agents.folderTrust.onDidChange(() => this.schedule()),
		);
		void Promise.resolve(vscode.commands.executeCommand<Mode>('_gemini.getMode')).then(mode => this.setMode(mode), () => undefined);
		// In front of the restored tabs, in either mode; off, Home opens as Agent Home did.
		const early = options?.early;
		if (early) {
			// Opened as activation began: taken over with what the page asked for meanwhile.
			this.opening = early.panel.then(panel => {
				this.opening = undefined;
				if (!panel) {
					this.show(false);
					return;
				}
				const asked = early.take();
				if (!early.closed() && !this.panel) {
					this.adopt(panel);
					for (const message of asked) {
						this.receive(message);
					}
				}
			});
		} else if (vscode.workspace.getConfiguration(configSection).get<boolean>('home.openOnStartup', true)) {
			this.show(false);
		}
	}

	show(preserveFocus: boolean): void {
		if (this.panel) {
			this.panel.reveal(undefined, preserveFocus);
			return;
		}
		if (this.opening) {
			return;
		}
		// Beside the agents, never in one agent's side group.
		this.opening = agentsColumn().then(viewColumn => this.create(viewColumn, preserveFocus)).finally(() => this.opening = undefined);
	}

	private opening: Promise<void> | undefined;

	private create(viewColumn: vscode.ViewColumn, preserveFocus: boolean): void {
		if (this.panel) {
			this.panel.reveal(undefined, preserveFocus);
			return;
		}
		this.adopt(AgentHome.open(this.extensionUri, viewColumn, preserveFocus));
	}

	/** Opens Home's page with its HTML set; nobody answers it until an `AgentHome` takes it (`adopt`). */
	static open(extensionUri: vscode.Uri, viewColumn: vscode.ViewColumn, preserveFocus: boolean): vscode.WebviewPanel {
		const media = vscode.Uri.joinPath(extensionUri, 'media');
		const panel = vscode.window.createWebviewPanel(homeViewType, vscode.l10n.t("Home"), { viewColumn, preserveFocus }, {
			enableScripts: true,
			localResourceRoots: [media],
			// Kept while an agent's tab is in front, so coming back to Home is a tab switch, not a page load and a rebuild.
			retainContextWhenHidden: true,
		});
		panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'gemini.svg');
		panel.webview.html = AgentHome.html(panel.webview, media);
		markStartup('home shown');
		return panel;
	}

	private receive(message: FromHome): void {
		this.onMessage(message).catch(err => void showError(vscode.l10n.t("Home couldn't do that: {0}", errorMessage(err))));
	}

	/** Answers `panel`, an open Home page, from here on. */
	private adopt(panel: vscode.WebviewPanel): void {
		panel.webview.onDidReceiveMessage((message: FromHome) => this.receive(message));
		panel.onDidChangeViewState(e => {
			if (e.webviewPanel.visible) {
				this.schedule(0);
				this.refreshTools(showRefreshMs);
			}
			this.setRefreshTimer(e.webviewPanel.visible);
			// Switching to Agent Home puts the cursor in its prompt.
			if (e.webviewPanel.active) {
				void panel.webview.postMessage({ type: 'focus' } satisfies ToHome);
			}
		});
		panel.onDidDispose(() => {
			if (this.panel === panel) {
				this.panel = undefined;
				this.listCard = undefined;
				this.setRefreshTimer(false);
			}
		});
		this.panel = panel;
		this.setRefreshTimer(true);
	}

	private setRefreshTimer(on: boolean): void {
		if (on && !this.refreshTimer) {
			this.refreshTimer = setInterval(() => this.refreshTools(visibleRefreshMs), visibleRefreshMs);
		} else if (!on && this.refreshTimer) {
			clearInterval(this.refreshTimer);
			this.refreshTimer = undefined;
		}
	}

	/** Refreshes the tools' state and data in the background unless they're fresher than `maxAgeMs`. */
	private refreshTools(maxAgeMs: number, force = false): void {
		const team = this.agents.teamTools;
		if (!team?.connected.size || !this.teamData) {
			return;
		}
		const data = this.teamData;
		void (force ? team.refresh() : team.refreshIfOlder(maxAgeMs));
		void this.agents.workspaces().then(workspaces => {
			const folder = workspaces[0]?.folder;
			const branch = this.layout().qualityBranch;
			const running = force ? data.refresh(folder, branch) : data.refreshIfOlder(maxAgeMs, folder, branch);
			// Home's refresh button spins from now until the refresh ends.
			this.schedule();
			return running;
		}).finally(() => this.schedule());
		this.schedule();
	}

	private layout(): DashboardLayout {
		return this.options?.state.get<DashboardLayout>(layoutKey) ?? {};
	}

	private async setLayout(layout: DashboardLayout): Promise<void> {
		await this.options?.state.update(layoutKey, layout);
		this.schedule(0);
	}

	dispose(): void {
		clearTimeout(this.timer);
		this.setRefreshTimer(false);
		this.panel?.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	private setMode(mode: Mode | undefined): void {
		this.mode = mode === 'agents' ? 'agents' : 'editor';
		if (this.mode === 'agents' && openTabs() === 0) {
			this.show(true);
		}
	}

	/** At most one update per `updateDelayMs`, so steady agent activity can't hold the cards back; `0` updates now. */
	private schedule(delay = updateDelayMs): void {
		if (!this.panel?.visible) {
			return;
		}
		if (delay === 0) {
			clearTimeout(this.timer);
		} else if (this.timer !== undefined) {
			return;
		}
		this.timer = setTimeout(() => {
			this.timer = undefined;
			background('Rebuilding Home', this.update());
		}, delay);
	}

	/**
	 * `first` is the view a page that just loaded waits for: it is built from
	 * what is in memory and the last known sign-in, and the reads it left out
	 * follow in a second view.
	 */
	private async update(first = false): Promise<void> {
		const panel = this.panel;
		if (!panel) {
			return;
		}
		const view = await this.build(first);
		if (first) {
			// Built once this one is posted, below: its timer fires after this function returns.
			this.schedule(0);
		}
		const json = JSON.stringify(view);
		// Closed while building (the webview throws once disposed), or nothing changed.
		if (this.panel !== panel || json === this.lastView) {
			return;
		}
		this.lastView = json;
		this.sentActions = collectCommandActions(view, new Set());
		void panel.webview.postMessage({ type: 'view', view } satisfies ToHome);
	}

	private async build(first = false): Promise<HomeView> {
		const now = Date.now();
		const trust = this.agents.folderTrust;
		const known = this.options?.state.get<boolean>(signedInKey);
		// Read together: none needs another's answer. The first view takes the sign-in as it was last seen, and leaves
		// what a quit cut off and the comment box's default to the view that follows it.
		const [workspaces, unfinished, signedIn, defaults, lessons] = await Promise.all([
			this.agents.workspaces().then(all => Promise.all(all.map(async w => {
				const trusted = await trust.label(w.folder).catch(() => undefined);
				return { folder: w.folder, name: path.basename(w.folder) || w.folder, description: tildify(path.dirname(w.folder)), git: w.git, ...trusted ? { trust: trusted } : {} };
			}))),
			first ? undefined : this.unfinished(),
			first && known !== undefined ? known : this.signedIn(),
			first ? undefined : this.agents.teamTools?.workspaceDefaults().catch(() => undefined),
			first ? undefined : this.lessons(),
		]);
		if (signedIn !== known) {
			void this.options?.state.update(signedInKey, signedIn);
		}
		// Archived agents are only under the pane's Archived row.
		const all = this.agents.summaries().filter(a => !a.archived || a.idle);
		return {
			workspaces,
			// The projects are for On a branch's chevron; the Agents card lists the agents.
			...(projectsEnabled() ? {
				projects: all.flatMap((a): HomeProject[] => a.project?.role === 'coordinator' ? [{
					id: a.id, title: a.title, workspace: path.basename(a.folder), folder: a.folder, state: a.state, updated: relativeTime(a.updatedAt, now),
					threads: a.project.threads === 1 ? vscode.l10n.t("1 thread") : vscode.l10n.t("{0} threads", a.project.threads),
				}] : []),
			} : {}),
			ownBranch: vscode.workspace.getConfiguration(configSection).get<boolean>('agents.ownBranch', false),
			modes: this.agents.startModes(),
			defaultMode: effectiveStartMode(configuredDefaultMode(), this.agents.cliDefaultMode, modeId => isModeAllowed(getApprovalPolicy(), modeId)) ?? 'default',
			...preferredModel() ? { model: preferredModel() } : {},
			dashboard: this.dashboard(all, unfinished, signedIn, defaults?.jira?.commentVisibility, lessons),
		};
	}

	/** Whether the CLI has a saved sign-in, read at most every few seconds since Home rebuilds often. */
	private async signedIn(): Promise<boolean> {
		if (!this.signIn || Date.now() - this.signIn.at > signInCheckMs) {
			this.signIn = { at: Date.now(), quiet: detectAuth().then(auth => startsQuietly(auth), () => false) };
		}
		return this.signIn.quiet;
	}

	/** Lessons: the card's rows for the window's repositories. */
	private async lessons(): Promise<DashboardInput['lessons']> {
		return this.agents.lessonRows((await this.agents.workspaces()).map(workspace => workspace.folder)).catch(() => undefined);
	}

	/** What a quit cut off, from the team tools' records on disk; nothing without them. */
	private async unfinished(): Promise<DashboardInput['unfinished']> {
		const team = this.agents.teamTools;
		const runs = this.agents.cutOffRuns();
		if (!team) {
			return runs.length ? { flows: [], intents: [], runs } : undefined;
		}
		const [flows, intents] = await Promise.all([team.flows.list().catch(() => []), team.audit.unfinished().catch(() => [])]);
		return { flows, intents, runs };
	}

	/**
	 * The day's tokens as last read. Home never waits for the files: a reading
	 * older than a minute is taken again in the background, and Home is drawn
	 * again when it differs.
	 */
	private dayTokens(): DailyTokens | undefined {
		// Not while the agent process starts: the first reading opens every chat file of the day, and the user is waiting for the agent.
		if (!this.readingTokens && Date.now() - this.tokensAt > tokensMaxAgeMs && this.options?.startup?.().agent !== 'starting') {
			this.readingTokens = true;
			void this.tokenReader.read().then(tokens => {
				const changed = JSON.stringify(tokens) !== JSON.stringify(this.tokens);
				this.tokens = tokens;
				this.tokensAt = Date.now();
				if (changed) {
					this.schedule();
				}
			}, () => undefined).finally(() => this.readingTokens = false);
		}
		return this.tokens;
	}

	private dashboard(agents: readonly AgentSummary[], unfinished: DashboardInput['unfinished'], signedIn: boolean, commentVisibility: string | undefined, lessons: DashboardInput['lessons']): HomeView['dashboard'] {
		const team = this.agents.teamTools;
		const firstConnected = this.options?.state.get<number>(firstConnectedKey);
		const reading = this.agents.usage?.reading;
		const cli = this.options?.cli?.();
		const projectId = getProjectSettings().resolved?.projectId;
		return buildDashboard({
			now: new Date(),
			connected: team?.connected ?? new Set(),
			state: tool => team?.state(tool) ?? { kind: 'off' },
			health: tool => team?.serverHealth(tool) ?? { kind: 'ok' },
			resultsAt: tool => this.teamData?.resultsAt(tool),
			data: this.teamData?.snapshot ?? {},
			agents,
			layout: this.layout(),
			usage: reading?.kind === 'ok' ? reading.quota : undefined,
			tokens: this.dayTokens(),
			versions: { app: this.options?.version ?? '', ...cli ? { cli } : {} },
			...projectId ? { projectId } : {},
			signedIn,
			...this.teamData?.refreshedAt ? { dataFrom: this.teamData.refreshedAt } : {},
			// Startup timings are a developer's card.
			...this.options?.startup && developerToolsOn() ? { startup: this.options.startup() } : {},
			projectsOn: projectsEnabled(),
			refreshing: !!this.teamData?.busy,
			hideUnconnected: !!firstConnected && Date.now() - firstConnected > weekMs,
			gitlabUrl: team?.connectors.gitlab?.url,
			jiraUrl: team?.connectors.jira?.site,
			...commentVisibility ? { jiraCommentVisibility: commentVisibility } : {},
			...unfinished ? { unfinished } : {},
			...lessons?.length ? { lessons } : {},
			...this.listCard ? { list: this.listCard } : {},
			...this.options?.reviews ? { reviewsInProgress: this.options.reviews.inProgress() } : {},
		});
	}

	private async runAction(action: HomeAction): Promise<void> {
		switch (action.kind) {
			case 'link':
				if (/^https?:\/\//i.test(action.url)) {
					await openTeamLink(action.url);
				}
				return;
			case 'agent':
				return this.onMessage({ type: action.do, id: action.id });
			case 'command':
				// Only a command this page was sent, with the same arguments, or opening Connections from the page itself.
				if ((this.sentActions.has(commandActionKey(action.command, action.args)) || (pageCommands.has(action.command) && !action.args?.length))
					&& /^gemini\.|^workbench\.action\.files\.openFolder$|^workbench\.view\.extension\.gemini/.test(action.command)) {
					await vscode.commands.executeCommand(action.command, ...action.args ?? []);
				}
				return;
			case 'comment':
				// The page opens its comment box itself; the comment comes back as a 'comment' message.
				return;
			case 'retry':
				return this.retry(action.tool);
		}
	}

	/** A banner's Retry: checks `tool`'s server now, past its backoff, and reads the cards' data again. */
	private async retry(tool: string): Promise<void> {
		const team = this.agents.teamTools;
		const known = teamToolIds.find(id => id === tool);
		if (!team || !known || !team.connected.has(known)) {
			return;
		}
		this.schedule();
		await team.refresh([known]);
		const folder = (await this.agents.workspaces())[0]?.folder;
		await this.teamData?.refresh(folder, this.layout().qualityBranch);
		this.schedule();
	}

	/**
	 * Sends `text` to project `id`'s coordinator, as the user's message in its
	 * chat, which opens; the coordinator decides whether it becomes a new
	 * thread or a note to one already working. Resolves with whether it went.
	 */
	private async sendToProject(id: string, text: string, attachments: Extract<FromHome, { type: 'start' }>['attachments']): Promise<boolean> {
		if (!this.agents.summaries().some(a => a.id === id && a.project?.role === 'coordinator')) {
			void showError(vscode.l10n.t("The project is gone."));
			return false;
		}
		await this.agents.open(id);
		const chat = this.agents.controllerOf(id);
		if (!chat) {
			return false;
		}
		// Not awaited: send resolves when the whole turn ends.
		void chat.send(text, attachments);
		return true;
	}

	/**
	 * Starts a project on `text` in `folder`, as New Project does there, and
	 * sends the task to its coordinator. Resolves with whether it started; when
	 * not, the user has been told why, or turned it down.
	 */
	private async startProject(folder: string, text: string, attachments: Extract<FromHome, { type: 'start' }>['attachments']): Promise<boolean> {
		const coordinators = () => this.agents.summaries().filter(a => a.project?.role === 'coordinator').map(a => a.id);
		const before = new Set(coordinators());
		await vscode.commands.executeCommand('gemini.projects.new', { kind: 'workspace', folder });
		const id = coordinators().find(each => !before.has(each));
		const chat = id ? this.agents.controllerOf(id) : undefined;
		if (!chat) {
			return false;
		}
		// Not awaited: send resolves when the whole turn ends.
		void chat.send(text, attachments);
		return true;
	}

	/** The team tools and the Jira client for the comment box, which always goes to Jira's REST API (never mcp-atlassian in Docker). */
	private jira(): { readonly team: TeamConnections; readonly client: JiraSites } {
		const team = this.agents.teamTools;
		const client = team?.connected.has('jira') ? team.connectors.jira : undefined;
		if (!team || !client) {
			throw new Error(vscode.l10n.t("Connect Jira in Connections to comment on tickets."));
		}
		return { team, client };
	}

	/**
	 * Posts a comment from Home's comment box as Jira rich text, through the
	 * same audited write as the other pages (teamTools.ts, jira_rich_comment).
	 * Pasted files are written to a folder of their own first, and removed after.
	 */
	private async postComment(message: Extract<FromHome, { type: 'comment' }>): Promise<void> {
		let error: string | undefined;
		let pasted: string | undefined;
		try {
			const { team } = this.jira();
			// Only files this page was given (picked or dropped), never another path the page names.
			const files = message.files.filter(file => this.commentFilePaths.has(file));
			if (message.pasted.length) {
				pasted = await fs.mkdtemp(path.join(os.tmpdir(), 'geminicode-comment-'));
				for (const [i, file] of message.pasted.entries()) {
					// Each in a folder of its own, so two pasted "image.png" keep their names.
					const folder = path.join(pasted, String(i));
					await fs.mkdir(folder);
					const target = path.join(folder, path.basename(file.name) || 'file');
					await fs.writeFile(target, Buffer.from(file.data, 'base64'));
					files.push(target);
				}
			}
			await team.write('jira_rich_comment', {
				// The link, when Home has it, picks the ticket's site.
				key: message.url ?? message.key, markdown: message.markdown, document: message.document, files,
				...message.visibility ? { visibility: message.visibility } : {},
			});
		} catch (err) {
			error = errorMessage(err);
		} finally {
			if (pasted) {
				await fs.rm(pasted, { recursive: true, force: true }).catch(() => undefined);
			}
		}
		if (!error) {
			// Posted, so no longer the comment box's to send; a failed post keeps them for another try.
			for (const file of message.files) {
				this.commentFilePaths.delete(file);
			}
		}
		void this.panel?.webview.postMessage({ type: 'commented', key: message.key, ...error ? { error } : {} } satisfies ToHome);
	}

	/** Who @ can mention in a comment on `key`: people who can see the ticket. */
	private async commentPeople(key: string, query: string, id: number): Promise<void> {
		let answer: ToHome;
		try {
			const users = await this.jira().client.mentionableUsers(key, query);
			answer = { type: 'commentPeople', id, people: users.map(u => ({ accountId: u.accountId, name: u.displayName, ...u.emailAddress ? { email: u.emailAddress } : {} })) };
		} catch (err) {
			answer = { type: 'commentPeople', id, people: [], error: errorMessage(err) };
		}
		void this.panel?.webview.postMessage(answer);
	}

	private async commentOptions(key: string, url?: string): Promise<void> {
		const { roles, groups } = await Promise.resolve().then(() => this.jira().client.commentVisibilities(url ?? key)).catch(() => ({ roles: [], groups: [] }));
		void this.panel?.webview.postMessage({ type: 'commentOptions', key, roles, groups } satisfies ToHome);
	}

	/**
	 * Files to attach: dropped ones by their URIs, or picked. The host can't tell a drop from
	 * a URI the page made up, so a dropped file that may hold secrets (a key, `~/.ssh`) is left out;
	 * pick it in the dialog to attach it.
	 */
	private async commentFiles(uris: readonly string[] | undefined): Promise<void> {
		const picked = uris
			? uris.map(uri => vscode.Uri.parse(uri)).filter(uri => uri.scheme === 'file' && !secretPathReason(uri.fsPath))
			: await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, openLabel: vscode.l10n.t("Attach"), title: vscode.l10n.t("Attach Files to the Comment") }) ?? [];
		const files = (await Promise.all(picked.map(async uri => {
			const stat = await fs.stat(uri.fsPath).catch(() => undefined);
			return stat?.isFile() ? [{ path: uri.fsPath, name: path.basename(uri.fsPath), size: stat.size }] : [];
		}))).flat();
		for (const file of files) {
			this.commentFilePaths.add(file.path);
		}
		void this.panel?.webview.postMessage({ type: 'commentFiles', files } satisfies ToHome);
	}

	private async onMessage(message: FromHome): Promise<void> {
		switch (message.type) {
			case 'ready':
				// A page loaded afresh has no list open.
				this.listCard = undefined;
				this.lastView = undefined;
				await this.update(true);
				void this.panel?.webview.postMessage({ type: 'focus' } satisfies ToHome);
				this.refreshTools(showRefreshMs);
				return;
			case 'start':
				if (message.text.trim()) {
					const started = message.project === 'new' ? await this.startProject(message.folder, message.text.trim(), message.attachments)
						: message.project ? await this.sendToProject(message.project, message.text.trim(), message.attachments)
							: await this.agents.startWithPrompt(message.folder, message.text.trim(), message.ownBranch, message.mode, message.attachments);
					if (!started) {
						void this.panel?.webview.postMessage({ type: 'startFailed', text: message.text } satisfies ToHome);
					}
				}
				return;
			case 'typing':
				this.onTyping();
				// Not before the folder's trust is asked: the agent process reads it once, when it starts.
				if (!message.ownBranch && !await this.agents.folderTrust.unanswered(message.folder)) {
					this.agents.prepareStart(message.folder);
				}
				return;
			case 'folderPicked':
			case 'trust':
				if ((await this.agents.workspaces()).some(w => w.folder === message.folder)) {
					await this.agents.folderTrust.ask(message.folder, { explicit: message.type === 'trust' });
				}
				return;
			case 'addFolder': {
				// For agents only: the window's folders stay as they are.
				const folder = await chooseFolder(true);
				if (folder) {
					this.agents.addFolder(folder);
					await this.update();
					void this.panel?.webview.postMessage({ type: 'folderAdded', folder: path.resolve(folder) } satisfies ToHome);
					await this.agents.folderTrust.ask(folder);
				}
				return;
			}
			case 'pickFiles': {
				const uris = await vscode.window.showOpenDialog({
					canSelectMany: true,
					canSelectFiles: true,
					canSelectFolders: false,
					openLabel: vscode.l10n.t("Attach"),
					title: vscode.l10n.t("Attach Files to the Task"),
				});
				if (uris?.length) {
					void this.panel?.webview.postMessage({ type: 'attached', attachments: await attachmentsForFiles(uris) } satisfies ToHome);
				}
				return;
			}
			case 'open':
				await this.agents.open(message.id);
				return;
			case 'stop':
				this.agents.stopTurn(message.id);
				return;
			case 'review':
				await this.agents.openChanges(message.id);
				return;
			case 'mergeBack':
				await this.agents.mergeBack(message.id);
				return;
			case 'keepIdle':
				this.agents.keepIdle(message.id);
				return;
			case 'remove':
				await this.agents.removeFromHome(message.id);
				return;
			case 'action':
				await this.runAction(message.action);
				return;
			case 'refresh':
				this.refreshTools(0, true);
				return;
			case 'layout': {
				let layout = this.layout();
				if (message.visible !== undefined) {
					layout = toggleCard(layout, message.card, message.visible);
				}
				if (message.move) {
					layout = moveCard(layout, message.card, message.move);
				}
				await this.setLayout(layout);
				return;
			}
			case 'qualityBranch':
				await this.setLayout({ ...this.layout(), qualityBranch: message.branch });
				this.refreshTools(0, true);
				return;
			case 'showList':
				this.listCard = message.card;
				await this.update();
				return;
			case 'comment':
				await this.postComment(message);
				return;
			case 'commentPeople':
				await this.commentPeople(message.url ?? message.key, message.query, message.id);
				return;
			case 'commentOptions':
				await this.commentOptions(message.key, message.url);
				return;
			case 'commentFiles':
				await this.commentFiles(message.uris);
				return;
		}
	}

	private static html(webview: vscode.Webview, media: vscode.Uri): string {
		const nonce = createNonce();
		const strings: HomeStrings = {
			title: vscode.l10n.t("What should an agent do?"),
			writeLabel: vscode.l10n.t("Write"),
			previewLabel: vscode.l10n.t("Preview"),
			previewMarkdown: vscode.l10n.t("Preview ({0})"),
			previewEmpty: vscode.l10n.t("Nothing to preview yet."),
			calloutNote: vscode.l10n.t("Note"),
			calloutTip: vscode.l10n.t("Tip"),
			calloutImportant: vscode.l10n.t("Important"),
			calloutWarning: vscode.l10n.t("Warning"),
			calloutCaution: vscode.l10n.t("Caution"),
			subtitle: vscode.l10n.t("Describe the task. A new agent starts on it right away, and you can start more while it works."),
			placeholder: vscode.l10n.t("Fix the rounding in the cart total and add a test"),
			start: vscode.l10n.t("Start Agent"),
			startAs: vscode.l10n.t("Where the agent works"),
			startHere: vscode.l10n.t("Here"),
			startHereHint: vscode.l10n.t("Works in this folder, on your current branch."),
			startOwnBranch: vscode.l10n.t("On a branch"),
			startOwnBranchHint: vscode.l10n.t("A new branch, in a copy of the repository of its own. Preview its work in your workspace, then take it by merging or with a merge request."),
			startProject: vscode.l10n.t("In a project"),
			startProjectHint: vscode.l10n.t("Goes to a project's coordinator, which makes it a thread or passes it on."),
			branchAlone: vscode.l10n.t("On its own branch"),
			branchMenu: vscode.l10n.t("On its own branch, or in a project"),
			project: vscode.l10n.t("Project"),
			projectsIn: vscode.l10n.t("Projects in {0}"),
			otherProjects: vscode.l10n.t("Other repositories"),
			newProjectIn: vscode.l10n.t("New Project in {0}"),
			sendToProject: vscode.l10n.t("Send to Project"),
			startNewProject: vscode.l10n.t("Start Project"),
			projectPlaceholder: vscode.l10n.t("Tell {0}'s coordinator what to do next..."),
			newProjectPlaceholder: vscode.l10n.t("Describe the work for a new project's coordinator..."),
			coordinatorSettings: vscode.l10n.t("The coordinator's mode and model"),
			trusted: vscode.l10n.t("Trusted"),
			trustedByParent: vscode.l10n.t("Trusted by parent"),
			needsTrust: vscode.l10n.t("Needs trust"),
			needsTrustFolder: vscode.l10n.t("Needs trust: {0} isn't trusted for agents"),
			trustButton: vscode.l10n.t("Trust..."),
			needsTrustedFolder: vscode.l10n.t("Needs a trusted folder"),
			workspace: vscode.l10n.t("Workspace"),
			addFolder: vscode.l10n.t("Open Folder..."),
			settings: vscode.l10n.t("Settings"),
			settingsDetail: vscode.l10n.t("MCP servers, skills, rules and hooks your agents load"),
			plusMenu: vscode.l10n.t("Actions and files"),
			mode: vscode.l10n.t("Mode"),
			actions: vscode.l10n.t("Actions"),
			files: vscode.l10n.t("Files"),
			filesDetail: vscode.l10n.t("Attach files or images"),
			remove: vscode.l10n.t("Remove"),
			newProject: vscode.l10n.t("New Project"),
			noWorkspace: vscode.l10n.t("Add a workspace folder for agents to work in."),
			customize: vscode.l10n.t("Customize"),
			refresh: vscode.l10n.t("Refresh"),
			moveUp: vscode.l10n.t("Move up"),
			cards: vscode.l10n.t("Cards"),
			qualityBranch: vscode.l10n.t("Release branch for Quality"),
			getStarted: vscode.l10n.t("Get started"),
			composerPlaceholder: vscode.l10n.t("Describe a task, or paste a Jira, GitLab or Figma link..."),
			moreActions: vscode.l10n.t("More Actions"),
			fromTools: vscode.l10n.t("From Your Tools..."),
			fromToolsEmpty: vscode.l10n.t("Connect Jira or GitLab in Connections to start from a ticket or a merge request."),
			tickets: vscode.l10n.t("Your tickets"),
			mergeRequests: vscode.l10n.t("Merge requests"),
			showAll: vscode.l10n.t("Show all ({0})"),
			filterList: vscode.l10n.t("Filter"),
			noMatches: vscode.l10n.t("Nothing matches."),
			close: vscode.l10n.t("Close"),
			commentTitle: vscode.l10n.t("Comment on {0}"),
			commentPlaceholder: vscode.l10n.t("Write a comment. Blank lines start paragraphs."),
			commentHelp: vscode.l10n.t("Posted to Jira as you. Markdown works: **bold**, _italic_, `code`, lists, - [ ] tasks, > quotes, > [!NOTE] panels and tables. Type @ to mention someone, and paste or drop files to attach them."),
			commentPost: vscode.l10n.t("Post Comment"),
			commentPosting: vscode.l10n.t("Posting..."),
			commentPosted: vscode.l10n.t("Commented on {0}."),
			commentBold: vscode.l10n.t("Bold"),
			commentItalic: vscode.l10n.t("Italic"),
			commentStrike: vscode.l10n.t("Strikethrough"),
			commentCode: vscode.l10n.t("Code"),
			commentLink: vscode.l10n.t("Link"),
			commentBullets: vscode.l10n.t("Bulleted List"),
			commentNumbers: vscode.l10n.t("Numbered List"),
			commentTasks: vscode.l10n.t("Task List"),
			commentQuote: vscode.l10n.t("Quote"),
			commentPanel: vscode.l10n.t("Info Panel"),
			commentCodeBlock: vscode.l10n.t("Code Block"),
			commentTable: vscode.l10n.t("Table"),
			commentRule: vscode.l10n.t("Divider"),
			commentMention: vscode.l10n.t("Mention Someone"),
			commentAttach: vscode.l10n.t("Attach Files"),
			commentFormatting: vscode.l10n.t("Formatting"),
			commentDrop: vscode.l10n.t("Drop files to attach them"),
			commentNoPeople: vscode.l10n.t("No one matches."),
			commentSearching: vscode.l10n.t("Searching..."),
			commentVisibleTo: vscode.l10n.t("Visible to"),
			commentEveryone: vscode.l10n.t("Everyone who can see the ticket"),
			commentRoles: vscode.l10n.t("Project roles"),
			commentGroups: vscode.l10n.t("Groups"),
			commentTooLarge: vscode.l10n.t("{0} is too large to attach from here. Attach it with the paperclip instead."),
			commentShortcut: vscode.l10n.t("{0} ({1})"),
			commentTipWrite: vscode.l10n.t("Write the comment in Markdown"),
			commentTipBullets: vscode.l10n.t("Bulleted List: a - at the start of each line"),
			commentTipNumbers: vscode.l10n.t("Numbered List: 1. 2. 3. at the start of each line"),
			commentTipTasks: vscode.l10n.t("Task List: each line gets a checkbox in Jira"),
			commentTipQuote: vscode.l10n.t("Quote: a > at the start of each line"),
			commentTipPanel: vscode.l10n.t("Info Panel: a > [!NOTE] block, shown as a coloured panel in Jira. TIP, IMPORTANT, WARNING or CAUTION give the other colours."),
			commentTipCodeBlock: vscode.l10n.t("Code Block: keeps spacing; add the language after the opening ``` to highlight it"),
			commentTipTable: vscode.l10n.t("Table: a header row and a row to fill in"),
			commentTipRule: vscode.l10n.t("Divider: a line across the comment"),
			commentTipMention: vscode.l10n.t("Mention Someone: Jira notifies them. You can also type @"),
			commentTipAttach: vscode.l10n.t("Attach Files: uploaded to the ticket and linked from the comment. You can also paste or drop them."),
			commentTipVisibility: vscode.l10n.t("Who can see this comment in Jira"),
			commentTipCancel: vscode.l10n.t("Close without posting. What you wrote is kept until Home closes."),
			commentRemoveFile: vscode.l10n.t("Remove {0}"),
			sizeBytes: vscode.l10n.t("{0} B"),
			sizeKilobytes: vscode.l10n.t("{0} KB"),
			sizeMegabytes: vscode.l10n.t("{0} MB"),
			cancel: vscode.l10n.t("Cancel"),
		};
		const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'home.js'));
		// Preview's renderer, loaded at idle or on the first Preview so home.js stays small.
		const draftMarkdown = webview.asWebviewUri(vscode.Uri.joinPath(media, 'draftMarkdown.js'));
		// The comment box for Jira tickets, loaded the first time it opens.
		const commentBox = webview.asWebviewUri(vscode.Uri.joinPath(media, 'commentBox.js'));
		// Show all's popup and the gear menu, loaded the first time either opens.
		const homePopups = webview.asWebviewUri(vscode.Uri.joinPath(media, 'homePopups.js'));
		// The composer's and the rows' menus, loaded once Home has settled or on the first click on one of their buttons.
		const homeMenus = webview.asWebviewUri(vscode.Uri.joinPath(media, 'homeMenus.js'));
		const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'panels.css'));
		const menuStyle = webview.asWebviewUri(vscode.Uri.joinPath(media, 'menu.css'));
		const homeStyle = webview.asWebviewUri(vscode.Uri.joinPath(media, 'home.css'));
		const tokens = webview.asWebviewUri(vscode.Uri.joinPath(media, 'tokens.css'));
		const codicons = webview.asWebviewUri(vscode.Uri.joinPath(media, 'codicon.css'));
		const glassStyle = webview.asWebviewUri(vscode.Uri.joinPath(media, 'glass.css'));
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data: ${webview.cspSource}; img-src data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link href="${tokens}" rel="stylesheet">
	<link href="${codicons}" rel="stylesheet">
	<link href="${menuStyle}" rel="stylesheet">
	<link href="${style}" rel="stylesheet">
	<link href="${homeStyle}" rel="stylesheet">
	<link href="${glassStyle}" rel="stylesheet">
	<title>Home</title>
</head>
<body class="agent-home" spellcheck="false">
	<main class="home dash">
		<header class="dash-head">
			<h1 id="title"></h1><p id="subtitle" class="muted"></p><span id="stale" class="dash-pill" hidden></span>
			<div class="dash-tools"><button type="button" id="refresh" class="icon-button" hidden><i class="codicon codicon-refresh" aria-hidden="true"></i></button><span class="dash-customize"><button type="button" id="customize" class="icon-button" aria-haspopup="menu" aria-expanded="false"><i class="codicon codicon-settings-gear" aria-hidden="true"></i></button><div id="customize-menu" class="home-menu" hidden></div></span></div>
		</header>
		<div id="banners" class="dash-banners" hidden></div>
		<section class="home-start">
			<form id="composer" class="home-composer">
				<div id="attachments" class="attachments" hidden></div>
				<div class="composer-tabs" role="tablist"><button type="button" id="tab-write" class="composer-tab" role="tab" aria-selected="true" aria-controls="prompt"></button><button type="button" id="tab-preview" class="composer-tab" role="tab" aria-selected="false" aria-controls="preview"></button></div>
				<textarea id="prompt" rows="4" spellcheck="true"></textarea>
				<div id="preview" class="composer-preview markdown" role="tabpanel" tabindex="0" hidden></div>
				<div class="home-start-row"><div id="start-as" class="home-start-as" role="radiogroup" hidden><span class="home-project" hidden><button type="button" id="project" class="start-as-chevron" aria-haspopup="menu" aria-expanded="false"><i class="codicon codicon-chevron-down" aria-hidden="true"></i></button><div id="project-menu" class="home-menu" hidden></div></span></div><span id="needs-trust" class="needs-trust" hidden><i class="codicon codicon-workspace-untrusted" aria-hidden="true"></i><span></span><button type="button" class="primary"></button></span></div>
				<div class="home-composer-bar">
					<span class="home-plus"><button type="button" id="plus" class="plus-button" aria-haspopup="menu" aria-expanded="false"><i class="codicon codicon-add" aria-hidden="true"></i></button><div id="plus-menu" class="home-menu" hidden></div></span>
					<span class="home-folder"><button type="button" id="workspace" class="option-button" aria-haspopup="menu" aria-expanded="false"><i class="codicon codicon-folder" aria-hidden="true"></i><span></span><i class="codicon codicon-chevron-down" aria-hidden="true"></i></button><div id="workspace-menu" class="home-menu" hidden></div></span>
					<span class="home-mode"><button type="button" id="mode" class="option-button" aria-haspopup="menu" aria-expanded="false"><i class="codicon" aria-hidden="true"></i><span></span><i class="codicon codicon-chevron-down" aria-hidden="true"></i></button><div id="mode-menu" class="home-menu" hidden></div></span>
					<span id="model" class="home-model" hidden><span></span></span>
					<span id="coordinator" class="home-model" hidden></span>
					<span class="spacer"></span>
					<span class="home-from-tools"><button type="button" id="from-tools" class="option-button" aria-haspopup="menu" aria-expanded="false"><span></span><i class="codicon codicon-chevron-down" aria-hidden="true"></i></button><div id="from-tools-menu" class="home-menu" hidden></div></span>
					<button type="submit" id="start" class="primary"><span></span></button>
				</div>
			</form>
		</section>
		<section id="setup" class="dash-setup" hidden></section>
		<section id="cards" class="dash-cards"></section>
		<div id="row-menu" class="home-menu" hidden></div>
	</main>
	<script nonce="${nonce}" type="module" src="${script}" data-draft-markdown="${draftMarkdown}" data-comment-box="${commentBox}" data-home-popups="${homePopups}" data-home-menus="${homeMenus}" data-strings="${escapeAttribute(JSON.stringify(strings))}"></script>
</body>
</html>`;
	}
}

function openTabs(): number {
	return vscode.window.tabGroups.all.reduce((count, group) => count + group.tabs.length, 0);
}

function isHomeTab(tab: vscode.Tab): boolean {
	return tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(homeViewType);
}
