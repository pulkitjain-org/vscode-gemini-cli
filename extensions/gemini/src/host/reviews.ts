/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { type LocalChanges, localProject, newReview, reviewKey, type SavedReview } from '../acp/reviewStore';
import { draftCounts } from '../acp/reviewDraft';
import { ReviewComments } from './reviewComments';
import { ReviewDiffs } from './reviewDiffs';
import { extensionChunk } from './lazyFeature';
import type { ReviewDeps, ReviewSession } from './reviewSession';

/** How long after a review changes Home and the chat hear of it. */
const changedDelayMs = 400;

/** A review in progress, as Home, the reviewer's chat and the Command Palette show it. */
export interface ReviewInProgress {
	readonly project: string;
	readonly iid: number;
	readonly title: string;
	readonly agentId?: string;
	/** Comments and replies in the draft. */
	readonly comments: number;
	readonly updatedAt: string;
	/** The folder of the clone it reads from. */
	readonly repository: string;
	/** A second reader's review of an agent's changes or the user's own, not of a merge request. */
	readonly local?: boolean;
}

/**
 * The merge request reviews in progress: one ReviewSession per review that
 * is open (its page, or its threads in the diffs), and the saved ones, which
 * reopen where they were left. Home, the reviewer agent's chat and the
 * Command Palette read `inProgress` and open a review with `open`.
 */
export class Reviews implements vscode.Disposable {

	readonly diffs = new ReviewDiffs();
	readonly comments = new ReviewComments();
	private readonly sessions = new Map<string, ReviewSession>();
	/** Each review being opened, so a double click opens it once. */
	private readonly opening = new Map<string, Promise<void>>();
	/** The reviewer agents of reviews posted or discarded in this window, for Remove Reviewer and Checkout. */
	private readonly endedReviewers = new Map<string, string>();
	private saved: readonly SavedReview[] = [];
	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	/** A review started, changed, was posted or discarded. */
	readonly onDidChange = this.onDidChangeEmitter.event;
	private readonly onDidPostEmitter = new vscode.EventEmitter<void>();
	/** A review posted to GitLab: Home's merge request rows are read again, so a row never offers what was just done. */
	readonly onDidPost = this.onDidPostEmitter.event;
	private changedTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly disposables: vscode.Disposable[] = [this.diffs, this.comments, this.onDidChangeEmitter, this.onDidPostEmitter];
	private readonly deps: ReviewDeps;
	/** A review's page, threads and reviewer (reviewSession.ts), from dist/review.js the first time a review opens. */
	private readonly chunk = extensionChunk<typeof import('../review')>('review');

	constructor(deps: Omit<ReviewDeps, 'diffs' | 'comments' | 'changed' | 'posted' | 'ended' | 'removeReviewer' | 'removeReviewerNow'>) {
		this.deps = {
			...deps,
			diffs: this.diffs,
			comments: this.comments,
			changed: () => this.changed(),
			posted: () => this.onDidPostEmitter.fire(),
			ended: session => this.forget(session),
			removeReviewer: async session => {
				const { project, iid } = session.review;
				this.forget(session);
				if (await this.removeReviewer(project, iid)) {
					void vscode.window.showInformationMessage(vscode.l10n.t("Removed the reviewer of !{0} and its checkout.", iid));
				}
			},
			removeReviewerNow: async session => {
				const agentId = session.agentId;
				if (!agentId || !this.deps.agents.agentPlace(agentId)) {
					return false;
				}
				// Its checkout and review/ branch are GeminiCode's own copy of the merge request: nothing of the user's is in them.
				await this.deps.agents.removeTeamAgent(agentId, true);
				this.endedReviewers.delete(session.key);
				return true;
			},
		};
		this.disposables.push(deps.agents.onDidChangeAgents(() => {
			// A reviewer removed: its review offers Ask Gemini Again.
			for (const session of this.sessions.values()) {
				session.render();
			}
		}));
		void this.reload();
	}

	/** The reviews in progress, the last changed first. */
	get inProgress(): readonly ReviewInProgress[] {
		const live = new Map([...this.sessions.values()].map(s => [s.key, s]));
		// The user's reviews of others' merge requests: their own, opened with Address Comments, are found from Home's Mine rows.
		return this.all(live).filter(r => !r.mode && !r.local).map(r => this.inProgressOf(r, live));
	}

	private all(live = new Map([...this.sessions.values()].map(s => [s.key, s]))): SavedReview[] {
		return this.saved.map(r => live.get(reviewKey(r.project, r.iid))?.review ?? r);
	}

	private inProgressOf(r: SavedReview, live = new Map([...this.sessions.values()].map(s => [s.key, s]))): ReviewInProgress {
		{
			const counts = draftCounts(live.get(reviewKey(r.project, r.iid))?.draft ?? r.draft);
			return {
				project: r.project, iid: r.iid, title: r.title, comments: counts.comments + counts.replies, updatedAt: r.updatedAt, repository: r.repository,
				...r.agentId ? { agentId: r.agentId } : {},
				...r.local ? { local: true } : {},
			};
		}
	}

	/** The review agent `agentId` works on, when it is a reviewer: of a merge request, or a second reader of local changes. */
	forAgent(agentId: string): ReviewInProgress | undefined {
		const review = this.all().find(r => !r.mode && r.agentId === agentId);
		return review && this.inProgressOf(review);
	}

	/**
	 * A second reader's review of an agent's changes, or of the uncommitted
	 * changes in a repository's folder: the one in progress where it was
	 * left, else a new one, whose reader starts in Plan mode.
	 */
	async openLocal(of: LocalChanges, quiet = false): Promise<void> {
		const project = localProject(of);
		const store = this.deps.tools.reviews;
		if (this.sessions.has(reviewKey(project, 1)) || await store.get(project, 1)) {
			return this.open(project, 1);
		}
		let start;
		try {
			start = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t("Reading the changes...") }, () => this.chunk().localReviewStart(of, this.deps.agents));
		} catch (err) {
			void vscode.window.showErrorMessage(vscode.l10n.t("Could not read the changes: {0}", err instanceof Error ? err.message : String(err)));
			return;
		}
		if (!start) {
			void vscode.window.showInformationMessage(vscode.l10n.t("There are no changes to review."));
			return;
		}
		const session = this.add(new (this.chunk().ReviewSession)(await store.save(start), this.deps));
		session.quiet = quiet;
		this.changed();
		if (!quiet) {
			await session.show();
		}
		try {
			await session.load();
			await session.startReviewer();
		} catch (err) {
			session.fail(err);
		}
	}

	/**
	 * For a Run (agentRun.ts): a second reader reads agent `agent`'s changes anew, and what it found comes back once it has.
	 * Undefined when nothing is changed or no reader could start. `end` closes the review and removes its reader, without a word.
	 */
	async readFor(agent: string): Promise<{ readonly tree?: string; readonly read: boolean; readonly findings: SavedReview['draft']['comments']; end(): Promise<void> } | undefined> {
		const project = localProject({ agent });
		const key = reviewKey(project, 1);
		const end = () => this.endReadingFor(agent);
		// An earlier reading is of an earlier version of the files.
		if (this.sessions.has(key) || await this.deps.tools.reviews.get(project, 1)) {
			await end();
		}
		// In the background: the Run's card offers the findings, and the reader's row is under the agent's.
		await this.openLocal({ agent }, true);
		const review = this.sessions.get(key)?.review;
		return review && { ...review.refs ? { tree: review.refs.headSha } : {}, read: review.state === 'ready', findings: review.draft.comments, end };
	}

	/** Ends the review of agent `agent`'s changes, read or still being read, and removes its reader, without a word: End Run, and a Run's next reading. */
	async endReadingFor(agent: string): Promise<void> {
		const project = localProject({ agent });
		const key = reviewKey(project, 1);
		const live = this.sessions.get(key);
		const reader = live?.agentId ?? this.saved.find(r => r.project === project && r.iid === 1)?.agentId;
		if (reader) {
			this.endedReviewers.set(key, reader);
		}
		this.sessions.delete(key);
		await (live ? live.end(true) : this.deps.tools.reviews.remove(project, 1));
		await this.reload();
		await this.removeReviewer(project, 1).catch(() => false);
	}

	/** The review of merge request `iid` in progress, if any. */
	find(project: string, iid: number): ReviewInProgress | undefined {
		return this.inProgress.find(r => r.project === project && r.iid === iid);
	}

	/**
	 * Opens the review of merge request `iid`: the one in progress where it
	 * was left, else a new one that Gemini starts. `fresh` starts over,
	 * replacing a draft in progress. In mode `author` (Address Comments) a
	 * new one is the user's own merge request, which no reviewer reads.
	 */
	open(project: string, iid: number, fresh = false, mode?: 'author'): Promise<void> {
		const key = reviewKey(project, iid);
		const pending = this.opening.get(key);
		if (pending) {
			return pending;
		}
		const opening = this.openNow(project, iid, fresh, mode).finally(() => this.opening.delete(key));
		this.opening.set(key, opening);
		return opening;
	}

	/**
	 * The reviewer agent of merge request `iid`'s review, when the review was
	 * posted or discarded in this window and the agent is still there: what
	 * Remove Reviewer and Checkout offers to remove.
	 */
	endedReviewer(project: string, iid: number): string | undefined {
		const agentId = this.endedReviewers.get(reviewKey(project, iid));
		return agentId && this.deps.agents.agentPlace(agentId) ? agentId : undefined;
	}

	/**
	 * Remove Reviewer and Checkout, after Post or Discard: removes the
	 * reviewer agent with its worktree and its review/ branch, which are
	 * GeminiCode's own. Resolves whether there was one to remove.
	 */
	async removeReviewer(project: string, iid: number): Promise<boolean> {
		const key = reviewKey(project, iid);
		const agentId = this.endedReviewer(project, iid);
		this.endedReviewers.delete(key);
		if (!agentId || this.sessions.has(key)) {
			return false;
		}
		await this.deps.agents.removeTeamAgent(agentId, true);
		return true;
	}

	private async openNow(project: string, iid: number, fresh: boolean, mode?: 'author'): Promise<void> {
		const key = reviewKey(project, iid);
		const live = this.sessions.get(key);
		if (live && !fresh) {
			return live.show();
		}
		if (live) {
			this.sessions.delete(key);
			await live.end(true);
		}
		const store = this.deps.tools.reviews;
		const saved = fresh ? undefined : await store.get(project, iid);
		if (fresh) {
			await store.remove(project, iid);
		}
		if (saved) {
			const session = this.add(new (this.chunk().ReviewSession)(saved, this.deps));
			await session.show();
			try {
				await session.load();
				await session.resume();
			} catch (err) {
				session.fail(err);
			}
			return;
		}
		const gitlab = this.deps.gitlab();
		const mr = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t("Reading !{0}...", iid) }, () => gitlab.mr(project, iid));
		const clone = await this.deps.cloneOf(project, gitlab, iid, mode);
		if (!clone) {
			// The user cancelled the question where their clone is: no review, and nothing to report.
			return;
		}
		const session = this.add(new (this.chunk().ReviewSession)(await store.save(newReview(mr, clone, mode)), this.deps));
		this.changed();
		await session.show();
		try {
			await session.load();
			// The author of a merge request answers its threads: nobody reviews it for them.
			if (!mode) {
				await session.startReviewer();
			}
		} catch (err) {
			session.fail(err);
		}
	}

	/** Throws away the review's draft, after the user confirmed. */
	async discard(project: string, iid: number): Promise<void> {
		const key = reviewKey(project, iid);
		const live = this.sessions.get(key);
		const agentId = live?.agentId ?? this.saved.find(r => r.project === project && r.iid === iid)?.agentId;
		if (agentId) {
			this.endedReviewers.set(key, agentId);
		}
		this.sessions.delete(key);
		if (live) {
			await live.end(true);
		} else {
			await this.deps.tools.reviews.remove(project, iid);
		}
		await this.reload();
		void this.removeAfterDiscard(project, iid);
	}

	/** After Discard: the review is thrown away, so its reviewer and checkout go with it, and the user is told. */
	private async removeAfterDiscard(project: string, iid: number): Promise<void> {
		if (await this.removeReviewer(project, iid)) {
			void vscode.window.showInformationMessage(vscode.l10n.t("Discarded your review of !{0}, and removed its reviewer agent and checkout.", iid));
		}
	}

	dispose(): void {
		clearTimeout(this.changedTimer);
		for (const session of this.sessions.values()) {
			session.dispose();
		}
		this.sessions.clear();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	private add(session: ReviewSession): ReviewSession {
		this.sessions.set(session.key, session);
		return session;
	}

	private forget(session: ReviewSession): void {
		if (session.agentId) {
			this.endedReviewers.set(session.key, session.agentId);
		}
		if (this.sessions.get(session.key) === session) {
			this.sessions.delete(session.key);
		}
		session.dispose();
		this.changed();
	}

	private changed(): void {
		clearTimeout(this.changedTimer);
		this.changedTimer = setTimeout(() => void this.reload(), changedDelayMs);
	}

	private async reload(): Promise<void> {
		this.saved = await this.deps.tools.reviews.list();
		this.onDidChangeEmitter.fire();
	}
}
