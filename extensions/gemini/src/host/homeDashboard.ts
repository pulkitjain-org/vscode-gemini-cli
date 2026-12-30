/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { shortCount, type DailyTokens } from '../acp/dailyTokens';
import * as vscode from 'vscode';
import { cardOrder, DashboardCardId, DashboardLayout, firstName, hiddenCards, mineAction, partOfDay, rankReviews, sprintProgress, ticketGroups } from '../acp/dashboard';
import type { AuditEntry } from '../acp/auditLog';
import type { ModelQuota } from '../acp/directRequest';
import type { FlowRecord } from '../acp/flowRecords';
import type { GitLabMr, PipelineState } from '../acp/gitlab';
import { type JiraIssueSummary, type JiraMyTicket, type JiraSiteTickets, type JiraSprint, myTicketsJql } from '../acp/jira';
import { teamBanners } from '../acp/homeBanners';
import { ServerHealth, TeamToolId, teamToolIds, teamToolNames } from '../acp/teamHttp';
import type { AgentSummary } from './agentsView';
import { resetTime } from './chatStatus';
import { relativeTime } from './displayText';
import type { HomeAction, HomeBanner, HomeButton, HomeCard, HomeCardId, HomeDashboard, HomeList, HomeRow, HomeTone, HomeTypeColor } from './panelProtocol';
import type { ConnectionState } from './teamConnections';
import type { Fetched, TeamSnapshot } from './teamData';

export interface DashboardInput {
	readonly now: Date;
	readonly connected: ReadonlySet<TeamToolId>;
	readonly state: (tool: TeamToolId) => ConnectionState;
	/** The worst reachability among the tool's servers in this window (`TeamConnections.serverHealth`), for the banners. */
	readonly health?: (tool: TeamToolId) => ServerHealth;
	/** When the tool's data on the cards came (`TeamData.resultsAt`), for the banners. */
	readonly resultsAt?: (tool: TeamToolId) => number | undefined;
	readonly data: TeamSnapshot;
	readonly agents: readonly AgentSummary[];
	readonly layout?: DashboardLayout;
	readonly usage?: readonly ModelQuota[];
	/** What the Gemini CLI's chat files say it used today (dailyTokens.ts), once read. */
	readonly tokens?: DailyTokens;
	readonly versions: { readonly app: string; readonly cli?: string };
	/** The Google Cloud project usage is billed to. */
	readonly projectId?: string;
	/** Whether the CLI has a saved sign-in it can start with, as the warm-up decides. */
	readonly signedIn: boolean;
	readonly projectsOn: boolean;
	readonly refreshing: boolean;
	/** A week after the first tool was connected: cards of tools still not connected stay out of the way. */
	readonly hideUnconnected: boolean;
	/** The GitLab server, for "Open in GitLab". */
	readonly gitlabUrl?: string;
	readonly jiraUrl?: string;
	/** The project role the team's Jira comments are limited to (`.gemini/geminicode-tools.json`). */
	readonly jiraCommentVisibility?: string;
	/** Flows that were open, and writes that had no result, when the app last quit. */
	readonly unfinished?: { readonly flows: readonly FlowRecord[]; readonly intents: readonly AuditEntry[]; readonly runs?: readonly { readonly id: string; readonly title: string; readonly step: 'verify' | 'review' }[] };
	/** Merge request reviews in progress: Continue Review instead of Review. */
	readonly reviewsInProgress?: readonly { readonly project: string; readonly iid: number; readonly comments: number; readonly agentId?: string }[];
	/** When the data on the cards was last read, in ms since the epoch; 0 or unset before the first read. */
	readonly dataFrom?: number;
	/** What came back since the window opened, for the card shown after a start. */
	readonly startup?: StartupState;
	/** The card whose whole list is open in the page's popup. */
	readonly list?: HomeCardId;
	/** Lessons: the card's rows, one for each thing that recurred in the window's repositories. */
	readonly lessons?: readonly HomeRow[];
}

export interface StartupState {
	/** When the extension activated, in ms since the epoch. */
	readonly activatedAt: number;
	readonly agent: 'stopped' | 'starting' | 'ready' | 'error';
	/** When the agent was first ready in this window. */
	readonly readyAt?: number;
}

/** How long after the window opened the startup card stays. */
const startupCardMs = 3 * 60_000;

/** A card, and the whole list its first rows come from, for the popup Show All opens. */
interface ListedCard {
	readonly card: HomeCard;
	readonly all?: readonly HomeRow[];
}

/** The card showing `shown` of `all`, with the count Show All offers when that leaves rows out. */
function listed(card: Omit<HomeCard, 'rows' | 'total'>, all: readonly HomeRow[], shown: readonly HomeRow[]): ListedCard {
	return { card: { ...card, rows: shown, ...all.length > shown.length ? { total: all.length } : {} }, all };
}

/** A card with no list beyond what it shows. */
function fixed(card: HomeCard | undefined): ListedCard | undefined {
	return card ? { card } : undefined;
}

const connect: HomeAction = { kind: 'command', command: 'gemini.connections' };
const command = (id: string, ...args: unknown[]): HomeAction => ({ kind: 'command', command: id, args });

function cardTitles(): Record<HomeCardId, string> {
	return {
		unfinished: vscode.l10n.t("Unfinished when GeminiCode last quit"),
		startup: vscode.l10n.t("What came back, and when"),
		agents: vscode.l10n.t("Agents"),
		lessons: vscode.l10n.t("Lessons"),
		tickets: vscode.l10n.t("Your tickets"),
		mergeRequests: vscode.l10n.t("Pending on you"),
		quality: vscode.l10n.t("Quality"),
		gemini: vscode.l10n.t("Gemini"),
	};
}

export function buildDashboard(input: DashboardInput): HomeDashboard {
	const { now, data } = input;
	const tickets = data.tickets?.data;
	const groups = ticketGroups(tickets?.issues ?? []);
	// Closed tickets leave the list but still count towards the sprint's progress.
	const progress = tickets ? sprintProgress(tickets.issues.filter(i => i.inSprint), tickets.sprint, now.getTime()) : undefined;
	const name = firstName(input.connected.has('jira') ? input.state('jira').account : input.state('gitlab').account);
	const greeting = {
		morning: name ? vscode.l10n.t("Good morning, {0}", name) : vscode.l10n.t("Good morning"),
		afternoon: name ? vscode.l10n.t("Good afternoon, {0}", name) : vscode.l10n.t("Good afternoon"),
		evening: name ? vscode.l10n.t("Good evening, {0}", name) : vscode.l10n.t("Good evening"),
	}[partOfDay(now.getHours())];
	const sprintLine = tickets?.sprint ? progress?.daysLeft !== undefined
		? progress.daysLeft === 1 ? vscode.l10n.t("{0}, 1 day left", tickets.sprint.name) : vscode.l10n.t("{0}, {1} days left", tickets.sprint.name, progress.daysLeft)
		: tickets.sprint.name : undefined;
	const context = [now.toLocaleDateString(vscode.env.language, { weekday: 'long', day: 'numeric', month: 'long' }), sprintLine].filter(Boolean).join(' · ');
	const titles = cardTitles();
	const builders: Record<DashboardCardId, () => ListedCard | undefined> = {
		unfinished: () => unfinishedCard(input, titles.unfinished),
		startup: () => fixed(startupCard(input, titles.startup)),
		agents: () => agentsCard(input, titles.agents),
		lessons: () => lessonsCard(input, titles.lessons),
		tickets: () => ticketsCard(input, titles.tickets, groups, tickets?.sprint, progress, now),
		mergeRequests: () => mergeRequestsCard(input, titles.mergeRequests),
		quality: () => fixed(qualityCard(input, titles.quality)),
		gemini: () => fixed(geminiCard(input, titles.gemini)),
	};
	const built = new Map(cardOrder(input.layout).map(id => [id, builders[id]()] as const));
	const cards = [...built.values()].flatMap(listedCard => listedCard ? [listedCard.card] : []);
	const open = input.list ? built.get(input.list) ?? builders[input.list]() : undefined;
	const list: HomeList | undefined = open?.all ? {
		card: open.card.id, title: open.card.title, rows: open.all,
		...open.card.tool ? { tool: open.card.tool } : {}, ...open.card.icon ? { icon: open.card.icon } : {}, ...open.card.query ? { query: open.card.query } : {},
	} : undefined;
	const order = cardOrder({ ...input.layout, hidden: [] });
	const nothingConnected = !input.connected.size;
	const hidden = hiddenCards(input.layout);
	return {
		greeting,
		context,
		quickActions: [
			{ label: vscode.l10n.t("Review"), icon: 'diff', action: command('gemini.review') },
			...input.connected.has('snyk') || input.connected.has('sonar') ? [{ label: vscode.l10n.t("Run checks..."), tool: input.connected.has('snyk') ? 'snyk' as const : 'sonar' as const, action: command('gemini.team.runChecksOnBranch') }] : [],
		],
		cards,
		...nothingConnected ? { setup: setupSteps(input) } : {},
		...banners(input),
		...input.refreshing && input.dataFrom ? { stale: vscode.l10n.t("Showing results from {0} · refreshing", clockTime(input.dataFrom)) } : {},
		layout: order.map(id => ({ id, title: titles[id], visible: !hidden.includes(id) })),
		releaseBranches: data.releases?.data?.branches ?? [],
		...input.layout?.qualityBranch ? { qualityBranch: input.layout.qualityBranch } : {},
		refreshing: input.refreshing,
		refreshTip: input.refreshing ? vscode.l10n.t("Refreshing the cards...") : input.dataFrom ? vscode.l10n.t("Refresh the cards · updated {0}", clockTime(input.dataFrom)) : vscode.l10n.t("Refresh the cards"),
		...list ? { list } : {},
	};
}

/** A time of day, as "10:42". */
function clockTime(at: number): string {
	return new Date(at).toLocaleTimeString(vscode.env.language, { hour: '2-digit', minute: '2-digit' });
}

/** A banner per team server that can't be reached, with Retry, or that refused the token, with Replace Token (Connections). */
function banners(input: DashboardInput): { banners?: HomeBanner[] } {
	const list = teamBanners({
		tools: teamToolIds,
		connected: input.connected,
		state: input.state,
		health: input.health ?? (() => ({ kind: 'ok' })),
		resultsAt: input.resultsAt ?? (() => undefined),
	}).map((banner): HomeBanner => {
		const name = teamToolNames[banner.tool];
		return banner.kind === 'auth'
			? { tool: banner.tool, tone: 'error', text: vscode.l10n.t("{0} rejected your token.", name), button: { label: vscode.l10n.t("Replace Token..."), action: connect, primary: true } }
			: {
				tool: banner.tool, tone: 'warn',
				text: banner.resultsAt ? vscode.l10n.t("{0} is unreachable, probably the VPN. Showing results from {1}.", name, clockTime(banner.resultsAt)) : vscode.l10n.t("{0} is unreachable, probably the VPN.", name),
				button: { label: vscode.l10n.t("Retry"), action: { kind: 'retry', tool: banner.tool } },
			};
	});
	return list.length ? { banners: list } : {};
}

function setupSteps(input: DashboardInput): HomeDashboard['setup'] {
	const agentStarted = input.agents.length > 0;
	return [
		{ title: vscode.l10n.t("Sign in to Gemini"), detail: vscode.l10n.t("Gemini Code Assist, with your Google account."), done: input.signedIn, button: { label: vscode.l10n.t("Sign In"), action: command('gemini.signIn'), primary: true } },
		{ title: vscode.l10n.t("Set your Google Cloud Project ID"), detail: vscode.l10n.t("The Google Cloud project your usage is billed to. Your organisation may set it for you."), done: !!input.projectId, button: { label: vscode.l10n.t("Set Project ID"), action: command('gemini.setProjectId') } },
		{ title: vscode.l10n.t("Connect your team's tools"), detail: vscode.l10n.t("Jira, GitLab, SonarQube, Snyk and Figma, each with your own account."), done: input.connected.size > 0, button: { label: vscode.l10n.t("Connect"), action: connect, primary: input.signedIn } },
		{ title: vscode.l10n.t("Open a repository and start an agent"), detail: vscode.l10n.t("Describe a task above, or start from a Jira ticket."), done: agentStarted, button: { label: vscode.l10n.t("Open Folder"), action: command('workbench.action.files.openFolder') } },
	];
}

/**
 * The card's state from its tool and source: not connected, stale (VPN off,
 * token refused) or current. A stale card keeps its last results with their
 * time (`asOf`); the banner above the cards says why, so the card doesn't.
 */
function sourceState(input: DashboardInput, tool: TeamToolId, fetched: Fetched<unknown> | undefined): { stale: boolean; note?: string; asOf?: string } {
	const state = input.state(tool);
	const kept = fetched?.data !== undefined && fetched.at ? { stale: true, asOf: clockTime(fetched.at) } : undefined;
	const unreachable = state.kind === 'unreachable' || fetched?.error?.kind === 'unreachable';
	if (unreachable) {
		return kept ?? {
			stale: false,
			note: tool === 'figma' || tool === 'jira' ? vscode.l10n.t("Can't reach {0}. Check your connection.", teamToolNames[tool]) : vscode.l10n.t("VPN off. Turn on your VPN to see this."),
		};
	}
	if (state.kind === 'auth' || fetched?.error?.kind === 'auth') {
		return kept ?? { stale: false, note: state.detail ?? fetched?.error?.message };
	}
	if (fetched?.error) {
		return { stale: !!fetched.data, note: fetched.error.message };
	}
	return { stale: false };
}

function notConnected(id: HomeCardId, title: string, tool: TeamToolId, text: string): HomeCard {
	return { id, title, tool, rows: [], connect: { text, button: { label: vscode.l10n.t("Connect {0}", teamToolNames[tool]), action: connect } } };
}

/** What a quit cut off: flows to reopen, and writes whose result never came, to check in the tool before doing them again. */
function unfinishedCard(input: DashboardInput, title: string): ListedCard | undefined {
	const flows = input.unfinished?.flows ?? [];
	const intents = input.unfinished?.intents ?? [];
	const runs = input.unfinished?.runs ?? [];
	if (!flows.length && !intents.length && !runs.length) {
		return undefined;
	}
	const now = input.now.getTime();
	const rows: HomeRow[] = [
		// A Run does nothing while the app is closed: the step it was at starts again when asked.
		...runs.map((run): HomeRow => ({
			icon: 'debug-restart', title: run.title, detail: run.step === 'verify' ? vscode.l10n.t("A Run, cut off while its checks ran") : vscode.l10n.t("A Run, cut off while a second agent read its changes"),
			button: { label: vscode.l10n.t("Resume"), action: command('gemini.agents.resumeRun', run.id) },
		})),
		...flows.map((flow): HomeRow => ({
			icon: 'window', title: flow.title, detail: [flow.about, relativeTime(Date.parse(flow.startedAt), now)].filter(Boolean).join(' · '),
			button: { label: vscode.l10n.t("Reopen"), action: command('gemini.team.reopenFlow', flow.id) },
			menu: [{ label: vscode.l10n.t("Discard"), action: command('gemini.team.discardFlow', flow.id) }],
		})),
		...intents.map((entry): HomeRow => ({
			tool: entry.tool.startsWith('jira') ? 'jira' : 'gitlab', title: entry.effect, detail: vscode.l10n.t("{0} · started {1}, no result recorded", entry.tool, relativeTime(Date.parse(entry.time), now)),
			pill: { text: vscode.l10n.t("Intent only"), tone: 'warn' },
			button: { label: vscode.l10n.t("Open Audit Log"), action: command('gemini.openAuditLog') },
			menu: [{ label: vscode.l10n.t("Mark as Checked"), action: command('gemini.team.settleIntent', entry.id) }],
		})),
	];
	return listed({ id: 'unfinished', title, icon: 'debug-restart', query: 'flows/*.json · audit intents without a result', note: vscode.l10n.t("GeminiCode quit while these were running. Nothing was redone on its own: a write may have gone through, so look in the tool first.") }, rows, rows.slice(0, 5));
}

/** Lessons: what recurred in the window's repositories, each with Draft Lesson (lessonsData.ts). Absent while nothing has. */
function lessonsCard(input: DashboardInput, title: string): ListedCard | undefined {
	const rows = input.lessons ?? [];
	return rows.length ? listed({ id: 'lessons', title, icon: 'lightbulb', query: vscode.l10n.t("What you turned down, undid or saw fail three times or more in this repository") }, rows, rows.slice(0, 5)) : undefined;
}

/**
 * After a start: what is back and what is still coming (gemini/docs/ARCHITECTURE.md,
 * "Restarts"), for a few minutes after the window opened.
 */
function startupCard(input: DashboardInput, title: string): HomeCard | undefined {
	const startup = input.startup;
	const now = input.now.getTime();
	if (!startup || now - startup.activatedAt > startupCardMs) {
		return undefined;
	}
	const seconds = (ms: number) => vscode.l10n.t("{0} s", (ms / 1000).toFixed(1));
	const done = { text: vscode.l10n.t("Done"), tone: 'ok' as const };
	const rows: HomeRow[] = [
		{ icon: 'check', title: vscode.l10n.t("Agent list, transcripts, Home's last data, tokens (keychain)"), detail: vscode.l10n.t("at start"), pill: done },
		{
			icon: 'sparkle', title: vscode.l10n.t("Gemini CLI started ahead of the first chat"),
			detail: startup.readyAt ? seconds(startup.readyAt - startup.activatedAt) : startup.agent === 'starting' ? vscode.l10n.t("starting") : '',
			pill: startup.agent === 'ready' ? done : startup.agent === 'starting' ? { text: vscode.l10n.t("Starting"), tone: 'info' } : startup.agent === 'error' ? { text: vscode.l10n.t("Needs attention"), tone: 'error' } : { text: vscode.l10n.t("Not started"), tone: 'muted' },
		},
		{ icon: 'sync', title: vscode.l10n.t("Jira, GitLab, SonarQube and Snyk refreshed behind the cards"), detail: vscode.l10n.t("background"), pill: input.refreshing || !input.dataFrom ? { text: vscode.l10n.t("Refreshing"), tone: 'info' } : done },
		{ icon: 'debug-restart', title: vscode.l10n.t("Spare session, pending permission cards, session approvals"), detail: vscode.l10n.t("gone, by design"), pill: { text: vscode.l10n.t("Reset"), tone: 'muted' } },
	];
	return { id: 'startup', title, icon: 'history', query: 'cold start · restart model', rows };
}

function agentsCard(input: DashboardInput, title: string): ListedCard {
	const now = input.now.getTime();
	// Copies holding work nobody took, unused for the days set: first, so each is taken, kept or removed.
	const idle = input.agents.filter(a => a.idle).map((agent, i): HomeRow => ({
		...i === 0 ? { group: vscode.l10n.t("Untaken work"), groupQuery: vscode.l10n.t("Agents' copies with changes nobody took, unused for the days set in gemini.agents.idleCopyDays") } : {},
		icon: 'git-branch',
		title: agent.title,
		detail: [agent.changes?.files === 1 ? vscode.l10n.t("1 file") : vscode.l10n.t("{0} files", agent.changes?.files ?? 0), relativeTime(agent.updatedAt, now)].join(' \u00b7 '),
		open: { kind: 'agent', id: agent.id, do: 'open' },
		button: { label: vscode.l10n.t("Take..."), title: vscode.l10n.t("Look at its changes, then preview, merge or take them"), action: { kind: 'agent', id: agent.id, do: 'review' } },
		menu: [
			{ label: vscode.l10n.t("Keep"), title: vscode.l10n.t("Leave the copy and its work as they are, and list it again only after as long unused"), action: { kind: 'agent', id: agent.id, do: 'keepIdle' } },
			{ label: vscode.l10n.t("Remove..."), title: vscode.l10n.t("Remove the agent with its copy and branch; asks first"), action: { kind: 'agent', id: agent.id, do: 'remove' } },
		],
	}));
	const own = input.agents.filter(a => !a.project && !a.idle);
	const isLive = (a: AgentSummary) => a.state !== 'stopped' && a.state !== 'idle' && a.state !== 'kept' || !!a.changes?.files && a.state !== 'kept' || a.resumesAt !== undefined;
	const live = own.filter(isLive).map((agent): HomeRow => {
		const tone: HomeTone = agent.state === 'working' || agent.resumesAt !== undefined ? 'info' : agent.state === 'waiting' ? 'warn' : agent.state === 'error' ? 'error' : 'ok';
		// Sentence case, as every pill of the app's own; Jira's status text stays as its server gives it.
		const label = agent.resumesAt !== undefined ? vscode.l10n.t("Waiting for quota until {0}", resetTime(agent.resumesAt, now)) : agent.state === 'working' ? vscode.l10n.t("Working") : agent.state === 'waiting' ? vscode.l10n.t("Needs you") : agent.state === 'error' ? vscode.l10n.t("Stopped with an error") : agent.changes?.files ? vscode.l10n.t("Ready to review") : vscode.l10n.t("Done");
		return {
			icon: 'circle-filled',
			title: agent.title,
			pill: { text: label, tone },
			open: { kind: 'agent', id: agent.id, do: 'open' },
			...agent.changes?.files && agent.state !== 'working' ? { button: { label: vscode.l10n.t("Review"), action: { kind: 'agent', id: agent.id, do: 'review' } } } : {},
		};
	});
	const earlier = own.filter(a => !isLive(a)).sort((a, b) => b.updatedAt - a.updatedAt).map((agent, i): HomeRow => ({
		...i === 0 ? { group: vscode.l10n.t("Earlier") } : {},
		icon: 'circle-outline', title: agent.title, detail: relativeTime(agent.updatedAt, now), open: { kind: 'agent', id: agent.id, do: 'open' },
	}));
	const projects = input.agents.filter(a => a.project?.role === 'coordinator').map((project, i): HomeRow => {
		const threads = project.project?.role === 'coordinator' ? project.project.threads : 0;
		return {
			...i === 0 ? { group: vscode.l10n.t("Projects") } : {},
			icon: 'project', title: project.title, detail: threads === 1 ? vscode.l10n.t("1 thread") : vscode.l10n.t("{0} threads", threads), open: { kind: 'agent', id: project.id, do: 'open' },
		};
	});
	const shown = [...idle.slice(0, 3), ...live.slice(0, 5), ...projects.slice(0, 2)];
	return listed({
		id: 'agents', title, tool: 'gemini',
		link: { label: vscode.l10n.t("All agents"), action: command('gemini.agents.focus') },
		...shown.length ? {} : { note: vscode.l10n.t("No agents at work. Describe a task above to start one.") },
	}, [...idle, ...live, ...earlier, ...projects], shown);
}

function statusTone(issue: JiraIssueSummary): HomeTone {
	if (/reopen/i.test(issue.status)) {
		return 'error';
	}
	if (issue.statusCategory === 'done') {
		return 'ok';
	}
	if (/review/i.test(issue.status)) {
		return 'ok';
	}
	return issue.statusCategory === 'indeterminate' ? 'warn' : 'info';
}

/** Jira issue types by name, in Jira's own colours; sub-tasks come before tasks. */
const issueTypes: readonly (readonly [RegExp, string, HomeTypeColor])[] = [
	[/bug|defect/i, 'bug', 'red'],
	[/epic/i, 'zap', 'purple'],
	[/sub-?task/i, 'type-hierarchy-sub', 'blue'],
	[/task/i, 'pass-filled', 'blue'],
	[/story|feature|improvement/i, 'bookmark', 'green'],
	[/spike|research/i, 'beaker', 'orange'],
];

/** The mark for a Jira issue type; a type it doesn't know shows as a plain issue. */
function issueType(name: string | undefined): HomeRow['type'] {
	if (!name) {
		return undefined;
	}
	const [, icon, color] = issueTypes.find(([pattern]) => pattern.test(name)) ?? [undefined, 'issues', 'muted'];
	return { name, icon, color };
}

function ticketRow(issue: JiraMyTicket, commentVisibility: string | undefined): HomeRow {
	const type = issueType(issue.type);
	return {
		...type ? { type } : {},
		key: issue.key,
		title: issue.summary,
		pill: { text: issue.status, tone: statusTone(issue) },
		open: { kind: 'link', url: issue.url },
		...issue.statusCategory === 'new' || /reopen/i.test(issue.status) ? { button: { label: vscode.l10n.t("Start"), action: command('gemini.team.startOnTicket', issue.url), title: vscode.l10n.t("Start an agent on {0}", issue.key) } } : {},
		menu: [
			{ label: vscode.l10n.t("Start Agent"), action: command('gemini.team.startOnTicket', issue.url) },
			{ label: vscode.l10n.t("Add Comment..."), action: { kind: 'comment', key: issue.key, url: issue.url, title: issue.summary, ...commentVisibility ? { visibility: commentVisibility } : {} } },
			{ label: vscode.l10n.t("Log Time..."), action: command('gemini.team.logTime', issue.url) },
			{ label: vscode.l10n.t("Move..."), action: command('gemini.team.moveTicket', issue.url) },
			{ label: vscode.l10n.t("Reassign..."), action: command('gemini.team.reassignTicket', issue.url) },
			{ label: vscode.l10n.t("Open in Jira"), action: { kind: 'link', url: issue.url } },
		],
	};
}

/**
 * Every open ticket assigned to the user: the running sprint's first, under
 * the sprint's name with its progress, then the rest under "Not in this sprint".
 */
function ticketsCard(input: DashboardInput, title: string, groups: ReturnType<typeof ticketGroups>, sprint: JiraSprint | undefined, progress: { done: number; total: number } | undefined, now: Date): ListedCard | undefined {
	if (!input.connected.has('jira')) {
		return input.hideUnconnected ? undefined : fixed(notConnected('tickets', title, 'jira', vscode.l10n.t("Your open tickets, this sprint's first, with Start Agent on each.")));
	}
	const fetched = input.data.tickets;
	const { stale, note, asOf } = sourceState(input, 'jira', fetched);
	const sites = fetched?.data?.sites;
	if (sites && sites.length > 1) {
		// One group per site, each with its own sprint; the card shows the first few of each.
		const bySite = sites.map(site => siteTicketRows(input, site, now));
		const all = bySite.flat();
		const each = Math.max(2, Math.ceil(6 / sites.length));
		return listed({
			id: 'tickets', title, tool: 'jira', stale, ...asOf ? { asOf } : {}, query: myTicketsJql,
			...note ? { note } : {},
		}, all, bySite.flatMap(rows => rows.slice(0, each)));
	}
	const inSprint = groups.sprint.map((issue, i): HomeRow => ({
		...ticketRow(issue, input.jiraCommentVisibility),
		...i === 0 ? { group: sprint?.name ?? vscode.l10n.t("This sprint"), ...progress?.total ? { groupQuery: vscode.l10n.t("{0} of {1} done", progress.done, progress.total) } : {} } : {},
	}));
	const other = groups.other.map((issue, i): HomeRow => ({
		...ticketRow(issue, input.jiraCommentVisibility),
		...i === 0 && inSprint.length ? { group: vscode.l10n.t("Not in this sprint") } : {},
	}));
	const all = [...inSprint, ...other];
	return listed({
		id: 'tickets', title, tool: 'jira', stale, ...asOf ? { asOf } : {}, query: myTicketsJql,
		...input.jiraUrl ? { link: { label: vscode.l10n.t("Open in Jira"), action: { kind: 'link', url: `${input.jiraUrl}/issues/?jql=${encodeURIComponent(myTicketsJql)}` } } } : {},
		...note ? { note } : !all.length ? { note: fetched?.loading || !fetched ? vscode.l10n.t("Loading your tickets...") : vscode.l10n.t("No open tickets assigned to you.") } : {},
	}, all, all.slice(0, 6));
}

/** One Jira site's tickets under its name, the running sprint's first; a site that can't be reached says so, and its last tickets show dimmed. */
function siteTicketRows(input: DashboardInput, site: JiraSiteTickets, now: Date): HomeRow[] {
	const groups = ticketGroups(site.issues);
	const progress = sprintProgress(site.issues.filter(i => i.inSprint), site.sprint, now.getTime());
	const time = site.asOf ? new Date(site.asOf).toLocaleTimeString(vscode.env.language, { hour: '2-digit', minute: '2-digit' }) : undefined;
	const query = site.error
		? time ? vscode.l10n.t("Can't reach {0}: tickets from {1}", site.host, time) : vscode.l10n.t("Can't reach {0}", site.host)
		: site.sprint ? progress.total ? vscode.l10n.t("{0} · {1} of {2} done", site.sprint.name, progress.done, progress.total) : site.sprint.name : site.host;
	const heading: Partial<HomeRow> = { group: site.name, groupQuery: query, ...site.error ? { groupTone: 'warn' as const } : {} };
	const rows = [...groups.sprint, ...groups.other].map((issue, i): HomeRow => ({
		...ticketRow(issue, input.jiraCommentVisibility),
		...i === 0 ? heading : {},
		...site.error ? { dim: true } : {},
	}));
	if (rows.length) {
		return rows;
	}
	return [{ ...heading, icon: site.error ? 'warning' : 'check', title: site.error ? site.error : vscode.l10n.t("No open tickets assigned to you.") }];
}

function reviewInProgress(input: DashboardInput, mr: { readonly project: string; readonly iid: number }) {
	return input.reviewsInProgress?.find(r => r.project === mr.project && r.iid === mr.iid);
}

/** Review, or Continue Review when the user's review of it is in progress. */
function reviewButton(input: DashboardInput, mr: { readonly project: string; readonly iid: number }): HomeButton {
	return reviewInProgress(input, mr)
		? { label: vscode.l10n.t("Continue Review"), action: command('gemini.team.reviewMergeRequest', mr.project, mr.iid) }
		: { label: vscode.l10n.t("Review"), action: command('gemini.team.reviewMergeRequest', mr.project, mr.iid) };
}

function pipelinePill(mr: GitLabMr): HomeRow['pill'] {
	const status: PipelineState | undefined = mr.pipeline?.status;
	if (status === 'failed') {
		return { text: vscode.l10n.t("Pipeline failed"), tone: 'error' };
	}
	if (status === 'running' || status === 'pending' || status === 'created') {
		return { text: vscode.l10n.t("Pipeline running"), tone: 'info' };
	}
	if (mr.approvals) {
		return { text: vscode.l10n.t("{0} of {1} approvals", mr.approvals.given, Math.max(mr.approvals.required, mr.approvals.given)), tone: mr.approvals.given >= mr.approvals.required && mr.approvals.required > 0 ? 'ok' : 'muted' };
	}
	return status === 'success' ? { text: vscode.l10n.t("Pipeline passed"), tone: 'ok' } : undefined;
}

function mergeRequestsCard(input: DashboardInput, title: string): ListedCard | undefined {
	if (!input.connected.has('gitlab')) {
		return input.hideUnconnected ? undefined : fixed(notConnected('mergeRequests', title, 'gitlab', vscode.l10n.t("Merge requests waiting for your review or assigned to you, and yours with their pipeline, approvals and whether they can merge.")));
	}
	const reviews = input.data.reviews;
	const mine = input.data.mine;
	const { stale, note, asOf } = sourceState(input, 'gitlab', reviews?.error ? reviews : mine);
	const mineGroup = vscode.l10n.t("Mine");
	const account = input.state('gitlab').account;
	// The ones that need the user most first; drafts and reviews they already gave go after.
	const ranked = rankReviews({ reviews: reviews?.data, reviewing: new Set((input.reviewsInProgress ?? []).map(r => `${r.project}!${r.iid}`)), ...account ? { me: account } : {} });
	const forMe = [...ranked, ...(reviews?.data ?? []).filter(mr => !ranked.includes(mr))].map((mr): HomeRow => {
		const going = reviewInProgress(input, mr);
		return {
			key: `!${mr.iid}`, repo: mr.project, title: mr.title, detail: mr.author, open: { kind: 'link', url: mr.url },
			...going ? { pill: { text: vscode.l10n.t("Your draft: {0}", going.comments), tone: 'info' as const } } : mr.draft ? { pill: { text: vscode.l10n.t("Draft"), tone: 'muted' as const } } : {},
			button: reviewButton(input, mr),
			...going ? {
				menu: [
					...going.agentId ? [{ label: vscode.l10n.t("Open the Agent"), action: { kind: 'agent', id: going.agentId, do: 'open' } } as const] : [],
					{ label: vscode.l10n.t("Start a New Review..."), action: command('gemini.team.startNewReview', mr.project, mr.iid) },
					{ label: vscode.l10n.t("Discard Draft..."), action: command('gemini.team.discardReview', mr.project, mr.iid) },
				],
			} : {},
		};
	});
	const mineRows = (mine?.data ?? []).map((mr, i): HomeRow => {
		const action = mineAction(mr);
		// Its threads on the Review page, to fix, answer and resolve; with a failed pipeline too, where Fix takes them along.
		const address = { label: vscode.l10n.t("Address Comments"), action: command('gemini.team.addressComments', mr.project, mr.iid) };
		const unresolved = mr.unresolvedThreads ? vscode.l10n.t("{0} unresolved", mr.unresolvedThreads) : vscode.l10n.t("Unresolved threads");
		return {
			...i === 0 ? { group: mineGroup, groupQuery: 'author_id=me, state=opened' } : {},
			key: `!${mr.iid}`, repo: mr.project, title: mr.title, open: { kind: 'link', url: mr.url },
			...action === 'merge' ? { pill: { text: vscode.l10n.t("Ready to merge"), tone: 'ok' as const }, button: { label: vscode.l10n.t("Merge..."), action: command('gemini.team.mergeMergeRequest', mr.project, mr.iid) } }
				: action === 'address' ? { pill: { text: unresolved, tone: 'warn' as const }, button: address }
				: {
					...pipelinePill(mr) ? { pill: pipelinePill(mr) } : {},
					...action !== 'none' ? { button: { label: vscode.l10n.t("Fix"), action: command('gemini.team.fixMergeRequest', mr.project, mr.iid) } } : {},
					...action === 'fixAndAddress' ? { detail: unresolved, menu: [address] } : {},
				},
		};
	});
	const all = [...forMe, ...mineRows];
	return listed({
		id: 'mergeRequests', title, tool: 'gitlab', stale, ...asOf ? { asOf } : {}, query: 'reviewer_id=me OR assignee_id=me, state=opened',
		...input.gitlabUrl ? { link: { label: vscode.l10n.t("Open in GitLab"), action: { kind: 'link', url: `${input.gitlabUrl}/dashboard/merge_requests?reviewer_username=${encodeURIComponent(account ?? '')}` } } } : {},
		...note ? { note } : !all.length ? { note: !reviews || reviews.loading ? vscode.l10n.t("Loading merge requests...") : vscode.l10n.t("No open merge requests for you or waiting on you.") } : {},
	}, all, [...forMe.slice(0, 4), ...mineRows.slice(0, 4)]);
}

function qualityCard(input: DashboardInput, title: string): HomeCard | undefined {
	const sonar = input.connected.has('sonar');
	const snyk = input.connected.has('snyk');
	if (!sonar && !snyk) {
		return input.hideUnconnected ? undefined : notConnected('quality', title, 'sonar', vscode.l10n.t("The SonarQube quality gate and Snyk issues on your current release branch, each with Fix."));
	}
	const quality = input.data.quality;
	const snykData = input.data.snyk;
	const rows: HomeRow[] = [];
	const branch = quality?.data?.branch;
	if (sonar && quality?.data) {
		const gate = quality.data.gate;
		const passed = gate?.status === 'OK';
		rows.push({
			tool: 'sonar', title: vscode.l10n.t("Quality gate"),
			pill: {
				text: [gate?.status === 'OK' ? vscode.l10n.t("Passed") : gate?.status === 'ERROR' ? vscode.l10n.t("Failed") : gate?.status === 'WARN' ? vscode.l10n.t("Warning") : vscode.l10n.t("Not analysed"), gate?.coverage ? vscode.l10n.t("coverage {0}%", Math.round(Number(gate.coverage))) : ''].filter(Boolean).join(' · '),
				tone: passed ? 'ok' : gate?.status === 'ERROR' ? 'error' : 'muted',
			},
			...quality.data.url ? { open: { kind: 'link', url: quality.data.url } } : {},
		});
		if (quality.data.newIssues) {
			rows.push({
				tool: 'sonar', title: vscode.l10n.t("New issues"),
				detail: quality.data.major ? vscode.l10n.t("{0} · {1} major", quality.data.newIssues, quality.data.major) : String(quality.data.newIssues),
				button: { label: vscode.l10n.t("Fix"), action: command('gemini.team.runChecks') },
			});
		}
	}
	if (snyk && snykData?.data) {
		const s = snykData.data;
		const bad = s.high + s.critical;
		rows.push(s.problem
			? { tool: 'snyk', title: vscode.l10n.t("Snyk"), detail: s.problem }
			: bad
				? { tool: 'snyk', title: s.critical ? vscode.l10n.t("Snyk: {0} critical, {1} high in dependencies", s.critical, s.high) : vscode.l10n.t("Snyk: {0} high in dependencies", s.high), detail: s.packages.join(', '), button: { label: vscode.l10n.t("Fix"), action: command('gemini.team.runChecks') } }
				: { tool: 'snyk', title: vscode.l10n.t("Snyk: no high issues in dependencies"), pill: { text: vscode.l10n.t("Clean"), tone: 'ok' } });
	}
	const sonarState = sonar ? sourceState(input, 'sonar', quality) : { stale: false };
	const snykState = snyk ? sourceState(input, 'snyk', snykData) : { stale: false };
	const note = sonarState.note ?? snykState.note;
	const asOf = sonarState.asOf ?? snykState.asOf;
	return {
		id: 'quality',
		title: branch ? vscode.l10n.t("Quality on {0}", branch) : title,
		tool: sonar ? 'sonar' : 'snyk',
		query: [sonar ? 'sonar gate' : '', snyk ? 'snyk test' : ''].filter(Boolean).join(' · '),
		rows,
		stale: sonarState.stale || snykState.stale,
		...asOf ? { asOf } : {},
		...note ? { note } : !rows.length ? { note: vscode.l10n.t("Loading checks...") } : {},
	};
}

function geminiCard(input: DashboardInput, title: string): HomeCard {
	const rows: HomeRow[] = [];
	const used = input.usage?.length ? Math.max(...input.usage.map(q => q.used)) : undefined;
	if (used !== undefined) {
		rows.push({ title: vscode.l10n.t("Today: {0}% of daily requests", Math.round(used * 100)), bar: used, link: { label: vscode.l10n.t("Usage details"), action: command('gemini.showUsage') } });
	}
	// The CLI's own counts, for every chat on this Mac today; nothing while there has been no request.
	if (input.tokens?.requests) {
		const { requests, input: sent, cached, output } = input.tokens;
		rows.push({
			icon: 'pulse',
			title: cached
				? vscode.l10n.t("Today on this Mac: {0} requests, {1} tokens in ({2} from cache), {3} out", requests.toLocaleString('en-US'), shortCount(sent), shortCount(cached), shortCount(output))
				: vscode.l10n.t("Today on this Mac: {0} requests, {1} tokens in, {2} out", requests.toLocaleString('en-US'), shortCount(sent), shortCount(output)),
		});
	}
	const about = [
		vscode.l10n.t("GeminiCode {0}", input.versions.app),
		input.versions.cli ? vscode.l10n.t("CLI {0}", input.versions.cli) : '',
		input.projectId ? vscode.l10n.t("project {0}", input.projectId) : '',
	].filter(Boolean).join(' · ');
	rows.push({ icon: 'versions', title: about, link: { label: vscode.l10n.t("Audit log"), action: command('gemini.openAuditLog') } });
	return { id: 'gemini', title, tool: 'gemini', rows, query: 'retrieveUserQuota · chats/*.jsonl · audit/*.jsonl' };
}

