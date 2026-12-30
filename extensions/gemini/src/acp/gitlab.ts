/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GitLab (self-managed, over the VPN) through REST API v4 with the user's
// personal access token (`api` scope). Answers are trimmed to what a panel or
// the model needs: an MR's state, pipeline, approvals and open threads, a
// failed job's log tail.

import { clip, countText, Fetch, listed, Listed, normalizeBaseUrl, teamRequest, teamRequestPage, TeamToolError } from './teamHttp';

export interface GitLabAuth {
	readonly url: string;
	readonly token: string;
}

export interface GitLabUser {
	readonly id: number;
	readonly username: string;
	readonly name: string;
}

export interface GitLabTokenInfo {
	readonly name?: string;
	readonly scopes: readonly string[];
	readonly expiresAt?: string;
}

export type PipelineState = 'success' | 'failed' | 'running' | 'pending' | 'canceled' | 'skipped' | 'manual' | 'created' | 'none';

export interface GitLabMrSummary {
	readonly projectId: number;
	/** `group/repo` */
	readonly project: string;
	readonly iid: number;
	readonly title: string;
	readonly author: string;
	readonly sourceBranch: string;
	readonly targetBranch: string;
	/** The source branch is in another project, a fork: the target project has no such branch, or one of the same name that is not this merge request. */
	readonly fromFork?: boolean;
	readonly draft: boolean;
	readonly url: string;
	readonly updatedAt: string;
	/** GitLab's `detailed_merge_status`, such as mergeable, ci_still_running, conflict. */
	readonly mergeStatus?: string;
	readonly reviewers: readonly string[];
	/** Discussions that must be resolved before it can merge are still open: someone is waiting on a reply. */
	readonly unresolved?: boolean;
	/** How many comments people have left, as GitLab counts them; none when absent. */
	readonly notes?: number;
	/** Where the user's own review stands, for an MR they review, as GitLab keeps it; unset when unknown. */
	readonly myReview?: ReviewState;
}

/** A reviewer's state on an MR, as GitLab's reviewers endpoint gives it. */
export type ReviewState = 'unreviewed' | 'review_started' | 'reviewed' | 'requested_changes' | 'approved' | 'unapproved';

export interface GitLabMr extends GitLabMrSummary {
	readonly description: string;
	readonly state: string;
	readonly pipeline?: { readonly id: number; readonly status: PipelineState; readonly url?: string };
	readonly approvals?: { readonly given: number; readonly required: number; readonly approvedByMe: boolean };
	readonly diffRefs?: DiffRefs;
	readonly changes?: string;
	/** How many threads are open, where the reader counted them (Home, for the user's own merge requests). */
	readonly unresolvedThreads?: number;
}

export interface GitLabNote {
	readonly id: number;
	readonly author: string;
	readonly body: string;
	readonly createdAt: string;
	readonly path?: string;
	readonly line?: number;
	/** The line in the old version, for a note on an unchanged or removed line. */
	readonly oldLine?: number;
	/** The merge request's head commit when the note was written on a line. */
	readonly headSha?: string;
}

export interface GitLabDiscussion {
	readonly id: string;
	readonly resolved: boolean;
	/** Whether it can be resolved: a thread, not a single general comment. */
	readonly resolvable?: boolean;
	readonly resolvedBy?: string;
	readonly notes: readonly GitLabNote[];
}

/** The commits a merge request's version is diffed between, as GitLab names them. */
export interface DiffRefs {
	readonly baseSha: string;
	readonly headSha: string;
	readonly startSha: string;
}

/** Pages of a list GitLab reads, at most; 100 items a page. */
const maxListPages = 10;
/** How much of a job's trace is asked for: its last 256 KB, which hold the failure and the steps before it. */
const traceTailBytes = 256 * 1024;

export interface GitLabJob {
	readonly id: number;
	readonly name: string;
	readonly stage: string;
	readonly status: string;
	readonly url: string;
}

export interface GitLabDiffFile {
	readonly oldPath: string;
	readonly newPath: string;
	readonly diff: string;
	readonly newFile: boolean;
	readonly deletedFile: boolean;
	/** GitLab left the diff out as too large: `diff` is empty though the file changed. */
	readonly tooLarge?: boolean;
}

export interface GitLabBranch {
	readonly name: string;
	readonly commitDate?: string;
	readonly protected: boolean;
}

export interface NewMergeRequest {
	readonly sourceBranch: string;
	readonly targetBranch: string;
	readonly title: string;
	readonly description: string;
	readonly draft?: boolean;
	readonly removeSourceBranch?: boolean;
	readonly reviewerIds?: readonly number[];
	readonly squash?: boolean;
}

/** A project's path from a git remote on the GitLab host: `git@host:group/repo.git`, `https://host/group/repo`. */
export function projectPathFromRemote(remote: string, gitlabUrl: string): string | undefined {
	const host = (() => {
		try {
			return new URL(normalizeBaseUrl(gitlabUrl)).hostname.toLowerCase();
		} catch {
			return '';
		}
	})();
	const trimmed = remote.trim();
	let remoteHost: string | undefined;
	let path: string | undefined;
	const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(trimmed);
	if (scp && !/^[a-z]+:\/\//i.test(trimmed)) {
		remoteHost = scp[1];
		path = scp[2];
	} else {
		try {
			const url = new URL(trimmed);
			remoteHost = url.hostname;
			path = url.pathname;
		} catch {
			return undefined;
		}
	}
	if (!remoteHost || remoteHost.toLowerCase() !== host) {
		return undefined;
	}
	const project = path.replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
	return project.includes('/') ? project : undefined;
}

/**
 * The project and number in a GitLab link such as `https://host/group/repo/-/jobs/12`, for the
 * `kinds` of page given (`jobs`, `issues`, `merge_requests`). With `baseUrl`, the connected server,
 * a link to another host answers `otherHost`: its project path would be asked of the wrong server.
 * A server under a path (`https://host/gitlab`) has that path left out of the project.
 */
export function parseProjectLink(ref: string, kinds: readonly string[], baseUrl?: string): { readonly project: string; readonly id: number; readonly otherHost?: undefined } | { readonly otherHost: string; readonly project?: undefined } | undefined {
	const page = new RegExp(`^/*(.+?)/-/(?:${kinds.join('|')})/(\\d+)`);
	let path = ref.trim();
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
		let url: URL;
		try {
			url = new URL(path);
		} catch {
			return undefined;
		}
		path = url.pathname;
		if (baseUrl) {
			let base: URL | undefined;
			try {
				base = new URL(baseUrl);
			} catch {
				// A server address that does not parse compares with nothing.
			}
			if (base) {
				if (base.host !== url.host) {
					return page.test(path) ? { otherHost: url.host } : undefined;
				}
				const under = base.pathname.replace(/\/+$/, '');
				if (under && (path === under || path.startsWith(`${under}/`))) {
					path = path.slice(under.length);
				}
			}
		}
	}
	const link = page.exec(path);
	if (!link) {
		return undefined;
	}
	let project = link[1];
	try {
		project = decodeURIComponent(project);
	} catch {
		// Not percent-encoded after all.
	}
	return { project, id: Number(link[2]) };
}

/** The project and iid of an MR link such as `https://host/group/repo/-/merge_requests/12`, or `!12` with a default project. A link to another host than `baseUrl` throws. */
export function parseMrRef(ref: string, baseUrl?: string): { readonly project?: string; readonly iid: number } | undefined {
	const link = parseProjectLink(ref, ['merge_requests'], baseUrl);
	if (link) {
		if (link.otherHost !== undefined) {
			throw new Error(otherServer(link.otherHost, baseUrl));
		}
		return { project: link.project, iid: link.id };
	}
	const bang = /^\s*!?(\d+)\s*$/.exec(ref);
	return bang ? { iid: Number(bang[1]) } : undefined;
}

/** What a tool answers for a link to a GitLab that is not the connected one. */
export function otherServer(host: string, baseUrl: string | undefined): string {
	let connected = baseUrl ?? '';
	try {
		connected = new URL(connected).host;
	} catch {
		// Shown as it was given.
	}
	return `That link is on ${host}, not the connected GitLab (${connected}). Only the connected server can be read.`;
}

/** The most merge requests whose review state is kept: a few loads of Home's 20. */
const maxReviewStates = 100;
/** How long the user's review state on a merge request is kept. */
const reviewStateMs = 3 * 60_000;

export class GitLabClient {

	readonly url: string;
	private me: Promise<GitLabUser> | undefined;
	private readonly projectIds = new Map<string, Promise<number>>();
	/** The user's review state on each MR (`project!iid`), with the MR's `updated_at` and the time it was read at; kept until the MR changes, for `reviewStateMs` at most. */
	private readonly reviewStates = new Map<string, { readonly updated: string; readonly at: number; readonly state: Promise<ReviewState | undefined> }>();

	constructor(private readonly auth: GitLabAuth, private readonly fetcher: Fetch = fetch) {
		this.url = normalizeBaseUrl(auth.url);
	}

	private request<T>(path: string, init: Parameters<typeof teamRequest>[2] = {}): Promise<T> {
		return teamRequest<T>('gitlab', `${this.url}/api/v4${path}`, { ...init, headers: { 'PRIVATE-TOKEN': this.auth.token, ...init.headers } }, this.fetcher);
	}

	/** One page of a list, with the total GitLab reports. */
	private async list<T>(path: string): Promise<Listed<T>> {
		const page = await teamRequestPage<T[]>('gitlab', `${this.url}/api/v4${path}`, { headers: { 'PRIVATE-TOKEN': this.auth.token } }, this.fetcher);
		return listed(page.body ?? [], page.total);
	}

	/** A list read page by page, 100 a page and `maxListPages` pages at most, with the total GitLab reports when it is longer. */
	private async allPages<T>(path: string): Promise<Listed<T>> {
		const items: T[] = [];
		let total: number | undefined;
		for (let page = 1; page <= maxListPages; page++) {
			const answer = await teamRequestPage<T[]>('gitlab', `${this.url}/api/v4${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, { headers: { 'PRIVATE-TOKEN': this.auth.token } }, this.fetcher);
			const list = answer.body ?? [];
			items.push(...list);
			total = answer.total ?? total;
			if (list.length < 100 || (answer.total === undefined ? false : items.length >= answer.total)) {
				break;
			}
		}
		return listed(items, total);
	}

	user(): Promise<GitLabUser> {
		this.me ??= this.request<GitLabUser>('/user').then(u => ({ id: u.id, username: u.username, name: u.name }), err => {
			this.me = undefined;
			throw err;
		});
		return this.me;
	}

	async version(): Promise<string | undefined> {
		return (await this.request<{ version?: string }>('/version'))?.version;
	}

	async token(): Promise<GitLabTokenInfo | undefined> {
		try {
			const t = await this.request<{ name?: string; scopes?: string[]; expires_at?: string | null }>('/personal_access_tokens/self');
			return { name: t.name, scopes: t.scopes ?? [], expiresAt: t.expires_at ?? undefined };
		} catch {
			return undefined;
		}
	}

	/** The numeric id of `project` (`group/repo`, or an id). */
	projectId(project: string | number): Promise<number> {
		if (typeof project === 'number' || /^\d+$/.test(project)) {
			return Promise.resolve(Number(project));
		}
		let id = this.projectIds.get(project);
		if (!id) {
			id = this.request<{ id: number }>(`/projects/${encodeURIComponent(project)}`).then(p => p.id);
			id.catch(() => this.projectIds.delete(project));
			this.projectIds.set(project, id);
		}
		return id;
	}

	/** The URLs `git clone` takes for `project`, over HTTPS and SSH, as GitLab gives them. */
	async cloneUrls(project: string | number): Promise<{ readonly http?: string; readonly ssh?: string }> {
		const p = await this.request<{ http_url_to_repo?: string; ssh_url_to_repo?: string }>(`/projects/${encodeURIComponent(String(project))}`);
		return { http: p.http_url_to_repo || undefined, ssh: p.ssh_url_to_repo || undefined };
	}

	mrUrl(project: string, iid: number): string {
		return `${this.url}/${project}/-/merge_requests/${iid}`;
	}

	/** Open MRs where the user is a reviewer. */
	async reviewRequests(): Promise<Listed<GitLabMrSummary>> {
		const me = await this.user();
		const list = await this.list<RawMr>(`/merge_requests?scope=all&state=opened&reviewer_id=${me.id}&per_page=20&order_by=updated_at`);
		// Where the user's review of each stands, so Home leaves out the ones they already approved or reviewed.
		const states = await Promise.all(list.map(raw => this.reviewState(raw, me.id)));
		return listed(list.map((raw, i) => ({ ...mrSummary(raw), ...states[i] ? { myReview: states[i] } : {} })), list.total);
	}

	/** The user's review state on `raw`, from GitLab's reviewers endpoint; undefined when GitLab doesn't say (older versions). */
	private reviewState(raw: RawMr, userId: number): Promise<ReviewState | undefined> {
		const key = `${raw.project_id}!${raw.iid}`;
		const updated = raw.updated_at ?? '';
		const cached = this.reviewStates.get(key);
		// An approval on GitLab's own pages may leave `updated_at` as it was: the state is read again after a while all the same.
		if (cached?.updated === updated && Date.now() - cached.at < reviewStateMs) {
			return cached.state;
		}
		const state = this.request<readonly { readonly user?: { readonly id?: number }; readonly state?: string }[]>(`/projects/${raw.project_id}/merge_requests/${raw.iid}/reviewers`)
			.then(reviewers => reviewers.find(r => r.user?.id === userId)?.state as ReviewState | undefined, () => {
				// A failure isn't kept: the next load asks again.
				if (this.reviewStates.get(key) === entry) {
					this.reviewStates.delete(key);
				}
				return undefined;
			});
		const entry = { updated, at: Date.now(), state };
		this.reviewStates.delete(key);
		this.reviewStates.set(key, entry);
		for (const oldest of this.reviewStates.keys()) {
			if (this.reviewStates.size <= maxReviewStates) {
				break;
			}
			this.reviewStates.delete(oldest);
		}
		return state;
	}

	/** Forgets the user's review state on a merge request after they approved it or asked for changes, so Home reads it again. */
	forgetReviewState(project: string | number, iid: number): void {
		void this.projectId(project).then(id => this.reviewStates.delete(`${id}!${iid}`), () => undefined);
	}

	/** Open MRs assigned to the user (as the one to finish them), which may not be theirs. */
	async assignedMergeRequests(): Promise<Listed<GitLabMrSummary>> {
		const me = await this.user();
		const list = await this.list<RawMr>(`/merge_requests?scope=all&state=opened&assignee_id=${me.id}&per_page=20&order_by=updated_at`);
		return listed(list.map(mrSummary), list.total);
	}

	/** The user's own open MRs. */
	async myMergeRequests(): Promise<Listed<GitLabMrSummary>> {
		const list = await this.list<RawMr>('/merge_requests?scope=created_by_me&state=opened&per_page=20&order_by=updated_at');
		return listed(list.map(mrSummary), list.total);
	}

	/**
	 * The open MR from `branch` in `project`, if any. Throws, listing them,
	 * when several are open from it (to different targets): which one is
	 * meant has to be said.
	 */
	async mrForBranch(project: string | number, branch: string): Promise<GitLabMrSummary | undefined> {
		const id = await this.projectId(project);
		const list = (await this.request<RawMr[]>(`/projects/${id}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&per_page=20`)).map(mrSummary);
		if (list.length > 1) {
			throw new Error(`${list.length} merge requests are open from ${branch}; name the one you mean:\n${list.map(mr => `- !${mr.iid} ${mr.title} → ${mr.targetBranch} (${mr.url})`).join('\n')}`);
		}
		return list[0];
	}

	/**
	 * The merge request last merged from `branch`, with the commit of the
	 * branch it merged (GitLab's `sha`), or undefined when none was. For an
	 * agent whose branch has no open merge request any more: its work may be
	 * in the target already, merged in GitLab.
	 */
	async mergedMrForBranch(project: string | number, branch: string): Promise<(GitLabMrSummary & { readonly sha?: string }) | undefined> {
		const id = await this.projectId(project);
		const [raw] = await this.request<RawMr[]>(`/projects/${id}/merge_requests?state=merged&source_branch=${encodeURIComponent(branch)}&order_by=updated_at&sort=desc&per_page=1`);
		return raw && { ...mrSummary(raw), ...isCommitId(raw.sha) ? { sha: raw.sha } : {} };
	}

	async mr(project: string | number, iid: number, withApprovals = true): Promise<GitLabMr> {
		const id = await this.projectId(project);
		const [raw, approvals, me] = await Promise.all([
			this.request<RawMr>(`/projects/${id}/merge_requests/${iid}`),
			withApprovals ? this.request<{ approved_by?: { user?: { id: number } }[]; approvals_required?: number; approvals_left?: number }>(`/projects/${id}/merge_requests/${iid}/approvals`).catch(() => undefined) : undefined,
			this.user(),
		]);
		const given = approvals?.approved_by?.length ?? 0;
		return {
			...mrSummary(raw),
			description: raw.description ?? '',
			state: raw.state ?? 'opened',
			...raw.head_pipeline ? { pipeline: { id: raw.head_pipeline.id, status: pipelineState(raw.head_pipeline.status), url: raw.head_pipeline.web_url } } : {},
			...approvals ? { approvals: { given, required: approvals.approvals_required ?? given + (approvals.approvals_left ?? 0), approvedByMe: !!approvals.approved_by?.some(a => a.user?.id === me.id) } } : {},
			...raw.diff_refs && [raw.diff_refs.base_sha, raw.diff_refs.head_sha, raw.diff_refs.start_sha].every(isCommitId) ? { diffRefs: { baseSha: raw.diff_refs.base_sha, headSha: raw.diff_refs.head_sha, startSha: raw.diff_refs.start_sha } } : {},
			...raw.changes_count ? { changes: String(raw.changes_count) } : {},
		};
	}

	/** The MR's changed files, read page by page up to `maxListPages` pages; `total` says how many there are when there are more. */
	async diffs(project: string | number, iid: number): Promise<Listed<GitLabDiffFile>> {
		const id = await this.projectId(project);
		const files = await this.allPages<{ old_path: string; new_path: string; diff: string; new_file: boolean; deleted_file: boolean; too_large?: boolean; collapsed?: boolean }>(`/projects/${id}/merge_requests/${iid}/diffs`);
		return listed(files.map(f => ({ oldPath: f.old_path, newPath: f.new_path, diff: f.diff, newFile: f.new_file, deletedFile: f.deleted_file, ...(f.too_large || f.collapsed) && !f.diff ? { tooLarge: true } : {} })), files.total);
	}

	/** The MR's threads that people wrote (not system notes), oldest first, read page by page. */
	async discussions(project: string | number, iid: number): Promise<GitLabDiscussion[]> {
		const id = await this.projectId(project);
		const raw: RawDiscussion[] = [];
		for (let page = 1; page <= maxListPages; page++) {
			const list = await this.request<RawDiscussion[]>(`/projects/${id}/merge_requests/${iid}/discussions?per_page=100&page=${page}`);
			raw.push(...list);
			if (list.length < 100) {
				break;
			}
		}
		return raw.flatMap(d => {
			const notes = (d.notes ?? []).filter(n => !n.system);
			if (!notes.length) {
				return [];
			}
			const resolvable = notes.some(n => n.resolvable);
			const resolvedBy = notes.find(n => n.resolved_by?.username)?.resolved_by?.username;
			return [{
				id: d.id,
				resolved: notes.every(n => !n.resolvable || n.resolved),
				...resolvable ? { resolvable } : {},
				...resolvedBy ? { resolvedBy } : {},
				notes: notes.map(n => {
					const at = n.position;
					const path = at?.new_path ?? at?.old_path;
					return {
						id: n.id,
						author: n.author?.username ?? '',
						body: n.body ?? '',
						createdAt: n.created_at ?? '',
						...path ? { path } : {},
						...at?.new_line ? { line: at.new_line } : {},
						...at?.old_line ? { oldLine: at.old_line } : {},
						...isCommitId(at?.head_sha) ? { headSha: at.head_sha } : {},
					};
				}),
			}];
		});
	}

	async jobs(project: string | number, pipeline: number, failedOnly = false): Promise<Listed<GitLabJob>> {
		const id = await this.projectId(project);
		// Page by page: a pipeline of more than 100 jobs has its failed ones anywhere in the list.
		const jobs = await this.allPages<{ id: number; name: string; stage: string; status: string; web_url: string }>(`/projects/${id}/pipelines/${pipeline}/jobs${failedOnly ? '?scope[]=failed' : ''}`);
		return listed(jobs.map(j => ({ id: j.id, name: j.name, stage: j.stage, status: j.status, url: j.web_url })), jobs.total);
	}

	/**
	 * The end of a job's log, where the failure usually is, without terminal colour codes. A trace
	 * can run to tens of megabytes, so only its last `traceTailBytes` are asked for (GitLab honours
	 * `Range` on a trace); a server that refuses the range (416) sends the whole log on a second
	 * request, and one that ignores it answers with the whole log, which is cut here as before.
	 */
	async jobLogTail(project: string | number, job: number, maxChars = 12_000): Promise<string> {
		const id = await this.projectId(project);
		const trace = `/projects/${id}/jobs/${job}/trace`;
		const log = await this.request<string>(trace, { text: true, timeoutMs: 15_000, headers: { Range: `bytes=-${traceTailBytes}` } })
			.catch((err: unknown) => err instanceof TeamToolError && err.status === 416 ? this.request<string>(trace, { text: true, timeoutMs: 15_000 }) : Promise.reject(err));
		// As long as the range asked for: the server sent the end of a longer log.
		const partial = (log ?? '').length >= traceTailBytes;
		const clean = stripAnsi(log ?? '');
		if (clean.length > maxChars) {
			return `… (${clean.length - maxChars} earlier characters cut${partial ? ', and more before them' : ''})\n${clean.slice(-maxChars)}`;
		}
		return partial ? `… (earlier output cut)\n${clean}` : clean;
	}

	async issue(project: string | number, iid: number): Promise<{ title: string; description: string; state: string; url: string; labels: readonly string[] }> {
		const id = await this.projectId(project);
		const i = await this.request<{ title: string; description?: string; state: string; web_url: string; labels?: string[] }>(`/projects/${id}/issues/${iid}`);
		return { title: i.title, description: i.description ?? '', state: i.state, url: i.web_url, labels: i.labels ?? [] };
	}

	async branches(project: string | number, search = ''): Promise<Listed<GitLabBranch>> {
		const id = await this.projectId(project);
		const list = await this.list<{ name: string; protected?: boolean; commit?: { committed_date?: string } }>(`/projects/${id}/repository/branches?per_page=100${search ? `&search=${encodeURIComponent(search)}` : ''}`);
		return listed(list.map(b => ({ name: b.name, protected: !!b.protected, commitDate: b.commit?.committed_date })), list.total);
	}

	/** The project's people who could review, other than the user and bots; `total` is GitLab's count before those are left out. */
	async members(project: string | number, query = ''): Promise<Listed<GitLabUser>> {
		const id = await this.projectId(project);
		const list = await this.list<{ id: number; username: string; name: string; state?: string }>(`/projects/${id}/members/all?per_page=50${query ? `&query=${encodeURIComponent(query)}` : ''}`);
		const me = await this.user().catch(() => undefined);
		return listed(list.filter(u => u.state !== 'blocked' && u.id !== me?.id && !/bot$/i.test(u.username)).map(u => ({ id: u.id, username: u.username, name: u.name })), list.total);
	}

	async createMergeRequest(project: string | number, mr: NewMergeRequest): Promise<GitLabMrSummary> {
		const id = await this.projectId(project);
		const title = mr.draft && !/^draft:/i.test(mr.title) ? `Draft: ${mr.title}` : mr.title;
		const raw = await this.request<RawMr>(`/projects/${id}/merge_requests`, {
			method: 'POST',
			body: {
				source_branch: mr.sourceBranch,
				target_branch: mr.targetBranch,
				title,
				description: mr.description,
				remove_source_branch: mr.removeSourceBranch ?? true,
				...mr.reviewerIds?.length ? { reviewer_ids: mr.reviewerIds } : {},
				...mr.squash !== undefined ? { squash: mr.squash } : {},
			},
		});
		return mrSummary(raw);
	}

	/** Uploads a file to the project and returns the Markdown that shows it. */
	async upload(project: string | number, name: string, data: Uint8Array, type = 'application/octet-stream'): Promise<string> {
		const id = await this.projectId(project);
		const form = new FormData();
		form.append('file', new Blob([data], { type }), name);
		const result = await this.request<{ markdown: string }>(`/projects/${id}/uploads`, { method: 'POST', body: form, timeoutMs: 60_000 });
		return result.markdown;
	}

	async comment(project: string | number, iid: number, body: string): Promise<{ readonly id?: number }> {
		const id = await this.projectId(project);
		const note = await this.request<{ id?: number }>(`/projects/${id}/merge_requests/${iid}/notes`, { method: 'POST', body: { body } });
		return { ...note?.id ? { id: note.id } : {} };
	}

	async replyToDiscussion(project: string | number, iid: number, discussion: string, body: string): Promise<{ readonly id?: number }> {
		const id = await this.projectId(project);
		const note = await this.request<{ id?: number }>(`/projects/${id}/merge_requests/${iid}/discussions/${encodeURIComponent(discussion)}/notes`, { method: 'POST', body: { body } });
		return { ...note?.id ? { id: note.id } : {} };
	}

	async resolveDiscussion(project: string | number, iid: number, discussion: string, resolved = true): Promise<void> {
		const id = await this.projectId(project);
		await this.request(`/projects/${id}/merge_requests/${iid}/discussions/${encodeURIComponent(discussion)}?resolved=${resolved}`, { method: 'PUT' });
	}

	/**
	 * A comment on a line of the MR's new version; a general comment only when
	 * GitLab refuses the line as not in the diff (any other failure, such as no
	 * answer in time, is thrown, since the line comment may have been made). `options.oldLine` places it on an unchanged line,
	 * `options.oldPath` names a renamed file's old path, and `options.refs` the
	 * version the line was read in (else the latest).
	 */
	async commentOnLine(project: string | number, iid: number, path: string, line: number, body: string, options: { readonly oldLine?: number; readonly oldPath?: string; readonly refs?: DiffRefs } = {}): Promise<'line' | 'general'> {
		const id = await this.projectId(project);
		const refs = options.refs ?? (await this.mr(id, iid, false)).diffRefs;
		if (refs) {
			try {
				await this.request(`/projects/${id}/merge_requests/${iid}/discussions`, {
					method: 'POST',
					body: {
						body,
						position: {
							position_type: 'text', base_sha: refs.baseSha, start_sha: refs.startSha, head_sha: refs.headSha,
							new_path: path, old_path: options.oldPath ?? path, new_line: line,
							...options.oldLine ? { old_line: options.oldLine } : {},
						},
					},
				});
				return 'line';
			} catch (err) {
				if (!isLineNotInDiff(err)) {
					throw err;
				}
				// The line isn't part of the diff; fall through to a general comment that names it.
			}
		}
		await this.comment(id, iid, `**${path}:${line}**\n\n${body}`);
		return 'general';
	}

	/** The merge request's approval rules as GitLab applies them to it, with who approved each. */
	async approvalState(project: string | number, iid: number): Promise<ApprovalRule[]> {
		const id = await this.projectId(project);
		const state = await this.request<{ rules?: { name?: string; rule_type?: string; approvals_required?: number; approved?: boolean; approved_by?: { username?: string }[]; eligible_approvers?: { username?: string }[] }[] }>(`/projects/${id}/merge_requests/${iid}/approval_state`);
		return (state?.rules ?? []).map(rule => ({
			name: rule.name || (rule.rule_type === 'code_owner' ? 'Code owners' : rule.rule_type === 'any_approver' ? 'Any eligible approver' : 'Approval rule'),
			required: rule.approvals_required ?? 0,
			approvedBy: (rule.approved_by ?? []).flatMap(u => u.username ? [u.username] : []),
			eligible: (rule.eligible_approvers ?? []).flatMap(u => u.username ? [u.username] : []),
			met: rule.approved ?? (rule.approved_by?.length ?? 0) >= (rule.approvals_required ?? 0),
		}));
	}

	/** The project's merge settings that gate a merge. */
	async mergeSettings(project: string | number): Promise<MergeSettings> {
		const id = await this.projectId(project);
		const p = await this.request<{ only_allow_merge_if_pipeline_succeeds?: boolean; only_allow_merge_if_all_discussions_are_resolved?: boolean; squash_option?: string; remove_source_branch_after_merge?: boolean }>(`/projects/${id}`);
		return {
			pipelineMustSucceed: !!p.only_allow_merge_if_pipeline_succeeds,
			threadsMustBeResolved: !!p.only_allow_merge_if_all_discussions_are_resolved,
			squash: p.squash_option === 'always' || p.squash_option === 'default_on',
			removeSourceBranch: p.remove_source_branch_after_merge !== false,
		};
	}

	/**
	 * Whether the merge request can be merged now, check by check, read live.
	 * An approvals or threads check that couldn't be read counts as pending,
	 * never as passed.
	 */
	async mergeReadiness(project: string | number, iid: number, threads?: Promise<readonly GitLabDiscussion[] | undefined>): Promise<MergeReadiness> {
		const id = await this.projectId(project);
		const [raw, rules, settings, discussions] = await Promise.all([
			this.request<RawMr>(`/projects/${id}/merge_requests/${iid}`),
			this.approvalState(id, iid).catch(() => undefined),
			this.mergeSettings(id),
			// A caller that reads the threads itself passes its read along, so they are asked for once.
			threads ?? this.discussions(id, iid).catch(() => undefined),
		]);
		return mergeReadiness(raw, rules, settings, discussions?.filter(d => !d.resolved).length);
	}

	/** Merges the merge request at `sha`, the head the user saw; GitLab refuses if it moved. */
	async merge(project: string | number, iid: number, options: { readonly sha: string; readonly squash?: boolean; readonly removeSourceBranch?: boolean }): Promise<{ readonly sha?: string }> {
		const id = await this.projectId(project);
		const result = await this.request<{ merge_commit_sha?: string; sha?: string }>(`/projects/${id}/merge_requests/${iid}/merge`, {
			method: 'PUT',
			body: { sha: options.sha, ...options.squash === undefined ? {} : { squash: options.squash }, should_remove_source_branch: options.removeSourceBranch ?? true },
			timeoutMs: 30_000,
		});
		return { sha: result?.merge_commit_sha ?? result?.sha };
	}

	/** Approves the merge request; with `sha`, the head that was reviewed, GitLab refuses when commits were pushed since. */
	async approve(project: string | number, iid: number, sha?: string): Promise<void> {
		const id = await this.projectId(project);
		try {
			await this.request(`/projects/${id}/merge_requests/${iid}/approve`, { method: 'POST', ...sha ? { body: { sha } } : {} });
		} catch (err) {
			if (sha && err instanceof TeamToolError && err.status === 409) {
				throw new TeamToolError('failed', `!${iid} has new commits since it was reviewed, so it was not approved. Look at them, then approve again.`, 409);
			}
			throw err;
		}
	}

	/**
	 * Requests changes: GitLab 17.2 and later record it as the reviewer's
	 * state; older ones get the user's approval withdrawn and a note.
	 */
	async requestChanges(project: string | number, iid: number, summary: string): Promise<void> {
		const id = await this.projectId(project);
		const me = await this.user();
		await this.request(`/projects/${id}/merge_requests/${iid}/unapprove`, { method: 'POST' }).catch(() => undefined);
		try {
			await this.request(`/projects/${id}/merge_requests/${iid}/reviewers/${me.id}`, { method: 'PUT', body: { state: 'requested_changes' } });
		} catch {
			// Not supported here; the note below says it.
		}
		await this.comment(id, iid, summary.trim() || 'Requesting changes, see the comments above.');
	}
}

export interface ApprovalRule {
	readonly name: string;
	readonly required: number;
	readonly approvedBy: readonly string[];
	readonly eligible: readonly string[];
	readonly met: boolean;
}

export interface MergeSettings {
	readonly pipelineMustSucceed: boolean;
	readonly threadsMustBeResolved: boolean;
	readonly squash: boolean;
	readonly removeSourceBranch: boolean;
}

export interface MergeCheck {
	readonly name: string;
	readonly ok: boolean;
	/** Not met yet because GitLab is still at it: a pipeline running, a merge status still being worked out. */
	readonly pending?: boolean;
	readonly detail: string;
	/** Where the rule comes from, for the panel's small print. */
	readonly source: string;
	/** GitLab didn't answer for this check, so it counts as pending: "couldn't read". */
	readonly unreadable?: boolean;
	/** The pipeline's and the review threads' checks, which the Changes panel shows their jobs and threads under. */
	readonly kind?: 'pipeline' | 'threads';
}

export interface MergeReadiness {
	readonly ready: boolean;
	readonly checks: readonly MergeCheck[];
	/** The head commit the checks were read for; the merge names it so a later push can't slip in. */
	readonly sha: string;
	readonly squash: boolean;
	readonly removeSourceBranch: boolean;
}

/**
 * The merge checks from what GitLab reports: its own verdict first, then
 * each rule the project applies. GitLab enforces the same rules when the
 * merge is requested, so this decides what the button says, not what is allowed.
 */
export function mergeReadiness(mr: Pick<RawMr, 'state' | 'detailed_merge_status' | 'has_conflicts' | 'draft' | 'work_in_progress' | 'head_pipeline' | 'sha' | 'diff_refs'>, rules: readonly ApprovalRule[] | undefined, settings: MergeSettings, unresolvedThreads: number | undefined): MergeReadiness {
	const checks: MergeCheck[] = [];
	const status = mr.detailed_merge_status ?? '';
	checks.push({ name: 'Open and not a draft', ok: mr.state === 'opened' && !(mr.draft ?? mr.work_in_progress), detail: mr.state !== 'opened' ? `the merge request is ${mr.state}` : (mr.draft ?? mr.work_in_progress) ? 'still a draft' : 'open', source: 'state, draft' });
	const pipeline = mr.head_pipeline?.status;
	const pipelineRunning = pipeline === 'running' || pipeline === 'pending' || pipeline === 'created';
	checks.push({
		name: settings.pipelineMustSucceed ? 'Pipeline must succeed' : 'Pipeline',
		ok: !settings.pipelineMustSucceed || pipeline === 'success' || pipeline === 'skipped',
		...settings.pipelineMustSucceed && pipelineRunning ? { pending: true } : {},
		detail: pipeline ? `head pipeline ${pipeline}` : 'no pipeline',
		source: settings.pipelineMustSucceed ? 'only_allow_merge_if_pipeline_succeeds' : 'head_pipeline.status',
		kind: 'pipeline',
	});
	for (const rule of rules ?? []) {
		checks.push({ name: `Approvals: ${rule.name}`, ok: rule.met, detail: `${rule.approvedBy.length} of ${rule.required}${rule.approvedBy.length ? ` (${rule.approvedBy.join(', ')})` : ''}${!rule.met && rule.eligible.length ? `; eligible: ${rule.eligible.slice(0, 6).join(', ')}` : ''}`, source: 'approval_state' });
	}
	if (!rules) {
		checks.push({ name: 'Approvals', ok: false, pending: true, unreadable: true, detail: 'couldn\'t read', source: 'approval_state' });
	} else if (!rules.length) {
		checks.push({ name: 'Approvals', ok: true, detail: 'no approval rules apply', source: 'approval_state' });
	}
	const threadsName = settings.threadsMustBeResolved ? 'All threads resolved' : 'Review threads';
	const threadsSource = settings.threadsMustBeResolved ? 'only_allow_merge_if_all_discussions_are_resolved' : 'discussions';
	checks.push(unresolvedThreads === undefined
		? { name: threadsName, ok: !settings.threadsMustBeResolved, ...settings.threadsMustBeResolved ? { pending: true } : {}, unreadable: true, detail: 'couldn\'t read', source: threadsSource, kind: 'threads' }
		: { name: threadsName, ok: !settings.threadsMustBeResolved || unresolvedThreads === 0, detail: unresolvedThreads ? `${unresolvedThreads} unresolved` : 'none open', source: threadsSource, kind: 'threads' });
	checks.push({ name: 'No conflicts with the target', ok: !mr.has_conflicts && status !== 'conflict', detail: mr.has_conflicts || status === 'conflict' ? 'conflicts' : 'clean', source: 'has_conflicts' });
	const gitlabSaysNo = status && status !== 'mergeable' && status !== 'ci_still_running' && status !== 'ci_must_pass';
	checks.push({ name: 'GitLab says mergeable', ok: status === 'mergeable', ...status === 'ci_still_running' || status === 'ci_must_pass' || status === 'checking' ? { pending: true } : {}, detail: status || 'unknown', source: 'detailed_merge_status' });
	const sha = mr.sha ?? mr.diff_refs?.head_sha ?? '';
	return {
		ready: checks.every(c => c.ok) && !gitlabSaysNo && !!sha,
		checks,
		sha,
		squash: settings.squash,
		removeSourceBranch: settings.removeSourceBranch,
	};
}

interface RawMr {
	readonly iid: number;
	readonly project_id: number;
	readonly source_project_id?: number;
	readonly target_project_id?: number;
	readonly title: string;
	readonly description?: string;
	readonly state?: string;
	readonly draft?: boolean;
	readonly work_in_progress?: boolean;
	readonly web_url: string;
	readonly source_branch: string;
	readonly target_branch: string;
	readonly author?: { readonly username?: string };
	readonly reviewers?: readonly { readonly username?: string }[];
	readonly updated_at?: string;
	readonly detailed_merge_status?: string;
	readonly has_conflicts?: boolean;
	readonly sha?: string;
	readonly references?: { readonly full?: string };
	readonly head_pipeline?: { readonly id: number; readonly status: string; readonly web_url?: string };
	readonly diff_refs?: { readonly base_sha: string; readonly head_sha: string; readonly start_sha: string };
	readonly changes_count?: string;
	readonly blocking_discussions_resolved?: boolean;
	readonly user_notes_count?: number;
}

interface RawDiscussion {
	readonly id: string;
	readonly notes?: readonly {
		readonly id: number;
		readonly body?: string;
		readonly system?: boolean;
		readonly resolvable?: boolean;
		readonly resolved?: boolean;
		readonly resolved_by?: { readonly username?: string } | null;
		readonly created_at?: string;
		readonly author?: { readonly username?: string };
		readonly position?: { readonly new_path?: string; readonly old_path?: string; readonly new_line?: number | null; readonly old_line?: number | null; readonly head_sha?: string };
	}[];
}

/**
 * Whether `value` is a commit or tree id as git prints one. Ids from the server, or from a saved review, are
 * given to git as arguments: anything else (`--output=...`, a ref with a path) is never passed on.
 */
export function isCommitId(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value);
}

function mrSummary(raw: RawMr): GitLabMrSummary {
	const project = raw.references?.full?.replace(/!\d+$/, '') ?? raw.web_url.replace(/^https?:\/\/[^/]+\//, '').replace(/\/-\/merge_requests\/.*$/, '');
	return {
		projectId: raw.project_id,
		project,
		iid: raw.iid,
		title: raw.title,
		author: raw.author?.username ?? '',
		sourceBranch: raw.source_branch,
		targetBranch: raw.target_branch,
		...typeof raw.source_project_id === 'number' && raw.source_project_id !== (raw.target_project_id ?? raw.project_id) ? { fromFork: true } : {},
		draft: !!(raw.draft ?? raw.work_in_progress),
		url: raw.web_url,
		updatedAt: raw.updated_at ?? '',
		...raw.detailed_merge_status ? { mergeStatus: raw.detailed_merge_status } : {},
		reviewers: (raw.reviewers ?? []).flatMap(r => r.username ? [r.username] : []),
		...raw.blocking_discussions_resolved === false ? { unresolved: true } : {},
		...raw.user_notes_count ? { notes: raw.user_notes_count } : {},
	};
}

function pipelineState(status: string): PipelineState {
	return (['success', 'failed', 'running', 'pending', 'canceled', 'skipped', 'manual', 'created'] as const).find(s => s === status) ?? (status === 'waiting_for_resource' || status === 'preparing' || status === 'scheduled' ? 'pending' : 'none');
}

/**
 * Whether GitLab refused a line comment because the line isn't part of the
 * diff (a 400 about the note's position or line code), the one failure a
 * general comment may stand in for.
 */
function isLineNotInDiff(err: unknown): boolean {
	return err instanceof TeamToolError && err.status === 400 && /line[ _]?code|position/i.test(err.message);
}

export function stripAnsi(text: string): string {
	return text.replace(/\u001b\[[0-9;]*[A-Za-z]|\u001b\]8;;[^\u0007]*\u0007|section_(start|end):\d+:[\w.-]+\r?\u001b\[0K/g, '').replace(/\r(?!\n)/g, '\n');
}

/** An MR as text for the model: state, pipeline, approvals, open threads and the diff, cut to size. */
export function describeMr(mr: GitLabMr, discussions: readonly GitLabDiscussion[], diffs: Listed<GitLabDiffFile> | readonly GitLabDiffFile[], failedJobs: readonly GitLabJob[] = []): string {
	const lines = [
		`!${mr.iid} ${mr.title} (${mr.url})`,
		`${mr.sourceBranch} → ${mr.targetBranch} · by ${mr.author}${mr.draft ? ' · draft' : ''} · ${mr.state}${mr.mergeStatus ? ` · ${mr.mergeStatus}` : ''}`,
		mr.pipeline ? `Pipeline: ${mr.pipeline.status}${failedJobs.length ? ` (failed: ${failedJobs.map(j => `${j.name} [job ${j.id}]`).join(', ')})` : ''}` : 'Pipeline: none',
		...mr.approvals ? [`Approvals: ${mr.approvals.given} of ${mr.approvals.required}`] : [],
		...mr.reviewers.length ? [`Reviewers: ${mr.reviewers.join(', ')}`] : [],
		'',
		'Description:',
		clip(mr.description.trim() || '(none)', 4000),
	];
	const open = discussions.filter(d => !d.resolved);
	if (open.length) {
		lines.push('', `Open threads (${open.length}):`);
		for (const d of open.slice(0, 20)) {
			const first = d.notes[0];
			lines.push(`- [discussion ${d.id}]${first.path ? ` ${first.path}${first.line ? `:${first.line}` : ''}` : ''}`);
			for (const note of d.notes) {
				lines.push(`  ${note.author}: ${clip(note.body.trim(), 800).replace(/\n/g, '\n  ')}`);
			}
		}
	}
	if (diffs.length) {
		lines.push('', `Changed files (${countText(diffs)}):`);
		let budget = 30_000;
		for (const file of diffs) {
			const header = `--- ${file.newFile ? '(new) ' : file.deletedFile ? '(deleted) ' : ''}${file.newPath}`;
			if (budget <= 0) {
				lines.push(header);
				continue;
			}
			const body = clip(file.diff, Math.min(budget, 6000));
			budget -= body.length;
			lines.push(header, body);
		}
	}
	return lines.join('\n');
}
