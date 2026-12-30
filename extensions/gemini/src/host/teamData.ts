/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { GitLabMr, GitLabMrSummary } from '../acp/gitlab';
import type { JiraMyTickets } from '../acp/jira';
import { memoizeAsync } from '../acp/memoize';
import type { SnykFinding } from '../acp/snyk';
import { sonarProjectKeyIn, type SonarGate } from '../acp/sonar';
import { isReleaseBranch, sortReleaseBranches } from '../acp/teamDefaults';
import { TeamToolError, type TeamErrorKind, type TeamToolId } from '../acp/teamHttp';
import { snapshotFor } from '../acp/teamSnapshot';
import { gitlabProjectOf } from '../acp/teamTools';
import { foldersTrusted } from '../acp/trustedFolders';
import { getApprovalPolicy } from './configuration';
import type { TeamConnections } from './teamConnections';

/** One source's last answer: its data and when it came, or why the latest try failed (the data stays). */
export interface Fetched<T> {
	readonly data?: T;
	readonly at?: number;
	readonly error?: { readonly kind: TeamErrorKind; readonly message: string };
	readonly loading?: boolean;
}

export interface QualityData {
	readonly branch: string;
	readonly gate?: SonarGate;
	readonly newIssues?: number;
	readonly major?: number;
	readonly url?: string;
}

export interface SnykData {
	readonly high: number;
	readonly critical: number;
	/** The packages with high or critical issues, a few. */
	readonly packages: readonly string[];
	readonly problem?: string;
	readonly findings: readonly SnykFinding[];
}

export interface ReleasesData {
	readonly project: string;
	/** Release branches, oldest first. */
	readonly branches: readonly string[];
}

export interface TeamSnapshot {
	readonly tickets?: Fetched<JiraMyTickets>;
	readonly reviews?: Fetched<readonly GitLabMrSummary[]>;
	readonly mine?: Fetched<readonly GitLabMr[]>;
	readonly releases?: Fetched<ReleasesData>;
	readonly quality?: Fetched<QualityData>;
	readonly snyk?: Fetched<SnykData>;
}

type Source = keyof TeamSnapshot;

const sourceTool: Record<Source, TeamToolId> = { tickets: 'jira', reviews: 'gitlab', mine: 'gitlab', releases: 'gitlab', quality: 'sonar', snyk: 'snyk' };
const storageKey = 'gemini.home.teamData';
/** Beside the sources in the saved snapshot: the folder its repository's sources were read for. */
const repositoryKey = 'repository';
/** Snyk runs a full test, so it is refreshed at most this often. */
const snykMaxAgeMs = 6 * 60 * 60_000;
/** One source may take this long before the page stops waiting on it. */
const sourceTimeoutMs = 15_000;
/** How long a merge request's count of open threads answers while GitLab reports no change to it. Resolving a thread may leave that time as it was, so not for long. */
const threadCountMs = 10 * 60_000;

/**
 * The team tools' data Home's dashboard shows: the user's tickets, merge
 * requests, release branches and quality. Each source is fetched in
 * parallel with a timeout of its own, so a tool behind a VPN that is off
 * never holds the others; the last answers are kept in global state, so Home
 * shows them at once in a new window and keeps them (dimmed) while a tool
 * can't be reached. Fetches only when asked; never starts the Gemini CLI.
 */
export class TeamData implements vscode.Disposable {

	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.onDidChangeEmitter.event;
	private snapshotValue: { [K in Source]?: Fetched<unknown> };
	private running: Promise<void> | undefined;
	private lastRefresh = 0;
	/**
	 * The open threads of a merge request as it was at its last change, for `threadCountMs`; unset to read every one again.
	 * It reads with the sign-in it was made for, so one made for an earlier token is not used: GitLab would refuse every count.
	 */
	private openThreads: { readonly gitlab: object; readonly count: (key: string) => Promise<number> } | undefined;
	/** The folder the repository's sources (release branches, quality, Snyk) on the cards were read for. */
	private repository: string | undefined;

	constructor(private readonly state: vscode.Memento, private readonly connections: TeamConnections) {
		const saved: Record<string, Fetched<unknown> | undefined> = { ...state.get<Record<string, Fetched<unknown>>>(storageKey) };
		const savedFor: unknown = saved[repositoryKey];
		this.repository = typeof savedFor === 'string' ? savedFor : undefined;
		this.snapshotValue = {};
		// Sources an older version kept (such as `sprint`) are dropped; a fetch that was running when the window closed isn't any more.
		for (const key of Object.keys(sourceTool) as Source[]) {
			const value = saved[key];
			if (value) {
				this.snapshotValue[key] = value.loading ? { ...value, loading: false } : value;
			}
		}
	}

	dispose(): void {
		this.onDidChangeEmitter.dispose();
	}

	get snapshot(): TeamSnapshot {
		return this.snapshotValue as TeamSnapshot;
	}

	/** When the newest of `tool`'s data on the cards came, in ms since the epoch; unset when it has none. For Home's banners. */
	resultsAt(tool: TeamToolId): number | undefined {
		const times = (Object.keys(sourceTool) as Source[]).filter(source => sourceTool[source] === tool).map(source => this.snapshotValue[source]).flatMap(fetched => fetched?.data !== undefined && fetched.at ? [fetched.at] : []);
		return times.length ? Math.max(...times) : undefined;
	}

	/** Whether a refresh is running. */
	get busy(): boolean {
		return this.running !== undefined;
	}

	/** When the last refresh started, in ms since the epoch; 0 before the first. */
	get refreshedAt(): number {
		return this.lastRefresh;
	}

	/**
	 * Refetches every connected tool's data for the repository at `folder`;
	 * `qualityBranch` overrides the newest release branch. Concurrent calls
	 * share one refresh.
	 */
	refresh(folder: string | undefined, qualityBranch?: string): Promise<void> {
		// Asked for by the user, or after a post: nothing is answered from an earlier reading.
		if (!this.running) {
			this.openThreads = undefined;
		}
		return this.start(folder, qualityBranch);
	}

	private start(folder: string | undefined, qualityBranch?: string): Promise<void> {
		this.running ??= this.run(folder, qualityBranch).finally(() => this.running = undefined);
		return this.running;
	}

	/** Refreshes unless one ran in the last `ms`. */
	refreshIfOlder(ms: number, folder: string | undefined, qualityBranch?: string): Promise<void> {
		return Date.now() - this.lastRefresh > ms ? this.start(folder, qualityBranch) : this.running ?? Promise.resolve();
	}

	private async run(folder: string | undefined, qualityBranch?: string): Promise<void> {
		this.lastRefresh = Date.now();
		// The saved snapshot is every window's: what it holds of another repository goes before anything is fetched.
		const own = snapshotFor(this.snapshotValue, this.repository, folder);
		this.repository = folder;
		if (own !== this.snapshotValue) {
			this.snapshotValue = own;
			this.save();
		}
		const connected = this.connections.connected;
		const { jira, gitlab, sonar, snyk } = this.connections.connectors;
		const defaults = folder ? await this.connections.defaults(folder).catch(() => ({})) : {};
		const local = folder && gitlab ? await gitlabProjectOf(folder, gitlab.url, defaults).catch(() => ({ project: undefined, branch: undefined })) : {};
		// Release branches first, as Quality looks at the newest one.
		const releases = gitlab && local.project ? this.fetch('releases', async () => {
			const pattern = (defaults as { gitlab?: { releaseBranches?: string } }).gitlab?.releaseBranches ?? 'release/*';
			const prefix = pattern.split('*')[0];
			const branches = sortReleaseBranches((await gitlab.branches(local.project!, prefix)).map(b => b.name).filter(name => isReleaseBranch(name, pattern)));
			return { project: local.project!, branches };
		}) : this.clear('releases', !connected.has('gitlab'));
		const tasks: Promise<unknown>[] = [
			jira ? this.fetch('tickets', () => jira.myTickets()) : this.clear('tickets', true),
			gitlab ? this.fetch('reviews', async () => {
				// Pending on me: asked to review, or assigned to finish; once each.
				const [reviews, assigned] = await Promise.all([gitlab.reviewRequests(), gitlab.assignedMergeRequests().catch(() => [])]);
				const seen = new Set(reviews.map(mr => mr.url));
				return [...reviews, ...assigned.filter(mr => !seen.has(mr.url))];
			}) : this.clear('reviews', true),
			gitlab ? this.fetch('mine', async () => {
				const list = await gitlab.myMergeRequests();
				return Promise.all(list.slice(0, 6).map(async summary => {
					const mr = await gitlab.mr(summary.projectId, summary.iid);
					// GitLab's own flag is only set in a project that makes threads block a merge, so the
					// threads are counted wherever a merge request has comments at all.
					// Every thread of a merge request is several pages: one that has not changed since it was counted is not read again on the timed refreshes.
					if (this.openThreads?.gitlab !== gitlab) {
						this.openThreads = {
							gitlab, count: memoizeAsync(key => {
								const [project, iid] = JSON.parse(key) as [string, number];
								return gitlab.discussions(project, iid).then(all => all.filter(d => !d.resolved && d.resolvable).length);
							}, { ttlMs: threadCountMs, maxEntries: 50 }),
						};
					}
					const count = this.openThreads.count;
					const open = !mr.draft && (mr.unresolved || mr.notes) ? await count(JSON.stringify([mr.project, mr.iid, mr.updatedAt])).catch(() => undefined) : undefined;
					return open ? { ...mr, unresolved: true, unresolvedThreads: open } : mr;
				}));
			}) : this.clear('mine', true),
			releases,
		];
		if (sonar && folder) {
			tasks.push(releases.then(async () => {
				const project = (defaults as { sonar?: { projectKey?: string } }).sonar?.projectKey ?? await sonarProjectKeyIn(folder);
				if (!project) {
					return this.clear('quality', true);
				}
				const branches = this.snapshot.releases?.data?.branches ?? [];
				const branch = qualityBranch && branches.includes(qualityBranch) ? qualityBranch : branches[branches.length - 1] ?? (defaults as { gitlab?: { defaultTarget?: string } }).gitlab?.defaultTarget ?? local.branch ?? 'main';
				return this.fetch('quality', async () => {
					const [gate, issues] = await Promise.all([sonar.gate({ project, branch }), sonar.issues({ project, branch }, 100)]);
					// Sonar's own count: the list is a page of at most 100.
					return { branch, gate, newIssues: issues.total ?? issues.length, major: issues.filter(i => /BLOCKER|CRITICAL|MAJOR|HIGH/i.test(i.severity)).length, url: `${sonar.url}/dashboard?id=${encodeURIComponent(project)}&branch=${encodeURIComponent(branch)}` };
				});
			}));
		} else {
			tasks.push(this.clear('quality', !connected.has('sonar')));
		}
		const snykAge = Date.now() - (this.snapshotValue.snyk?.at ?? 0);
		// A Snyk test runs the project's own build tools to resolve its dependencies, so Home runs it
		// unasked only where the agent could run them too: shell commands allowed, and a folder both
		// the editor and the Gemini CLI trust. Elsewhere the card waits for Snyk to be run from a chat.
		if (snyk && folder && (snykAge > snykMaxAgeMs || this.snapshotValue.snyk?.error) && await mayRunBuildTools(folder)) {
			// A full test takes a while; it runs on its own and lands when it lands.
			void this.fetch('snyk', async () => {
				const result = await snyk.testDependencies(folder);
				const bad = result.findings.filter(f => f.severity === 'high' || f.severity === 'critical');
				return {
					high: bad.filter(f => f.severity === 'high').length,
					critical: bad.filter(f => f.severity === 'critical').length,
					packages: [...new Set(bad.map(f => f.where.split('@')[0]))].slice(0, 3),
					...result.problem ? { problem: result.problem } : {},
					findings: result.findings.slice(0, 50),
				};
			}, 10 * 60_000);
		} else if (!snyk) {
			void this.clear('snyk', true);
		}
		await Promise.all(tasks);
	}

	private async clear(source: Source, drop: boolean): Promise<void> {
		if (drop && this.snapshotValue[source]) {
			delete this.snapshotValue[source];
			this.save();
		}
	}

	private async fetch<K extends Source>(source: K, get: () => Promise<NonNullable<TeamSnapshot[K]>['data']>, timeoutMs = sourceTimeoutMs): Promise<void> {
		const previous = this.snapshotValue[source];
		this.snapshotValue[source] = { ...previous, loading: true };
		this.onDidChangeEmitter.fire();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const data = await Promise.race([
				get(),
				new Promise<never>((_, reject) => timer = setTimeout(() => reject(new TeamToolError('unreachable', vscode.l10n.t("{0} didn't answer in time.", sourceTool[source]))), timeoutMs)),
			]);
			this.snapshotValue[source] = { data, at: Date.now() };
		} catch (err) {
			const kind: TeamErrorKind = err instanceof TeamToolError ? err.kind : 'failed';
			this.snapshotValue[source] = { ...previous, loading: false, error: { kind, message: err instanceof Error ? err.message : String(err) } };
		} finally {
			clearTimeout(timer);
		}
		this.save();
	}

	private save(): void {
		void this.state.update(storageKey, { ...this.snapshotValue, ...this.repository === undefined ? {} : { [repositoryKey]: this.repository } });
		this.onDidChangeEmitter.fire();
	}
}

/** Whether GeminiCode may run `folder`'s build tools without asking: shell commands allowed, and the folder trusted by the editor and the Gemini CLI. */
async function mayRunBuildTools(folder: string): Promise<boolean> {
	return getApprovalPolicy().allowShell && vscode.workspace.isTrusted && foldersTrusted([folder], process.env);
}
