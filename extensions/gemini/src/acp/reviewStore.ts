/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The merge request reviews in progress (src/host/teamFlows.ts): one file per
// review, written as the draft changes, so closing the Review page or
// quitting the app loses nothing. Home, the reviewer's chat and the Command
// Palette reopen a review from here. A review goes when it is posted or
// discarded, or after two weeks untouched.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isCommitId, type DiffRefs, type GitLabMr } from './gitlab';
import type { ReviewDraft } from './reviewDraft';
import type { AgentWorktree } from './worktrees';
import { quarantine, writeJsonAtomic } from './fsUtil';

export interface SavedReview {
	readonly project: string;
	readonly iid: number;
	readonly title: string;
	readonly url: string;
	readonly author: string;
	readonly source: string;
	readonly target: string;
	/** The source branch is in a fork: it is read through the merge request's own head, never by its name. */
	readonly fork?: boolean;
	/** The clone the diffs read commits from, and its remote. */
	readonly repository: string;
	readonly remote: string;
	/** The reviewer agent's checkout, kept for Ask Gemini Again. */
	readonly worktree?: AgentWorktree;
	readonly agentId?: string;
	/** Address Comments: the user's own merge request, read as its author. No reviewer runs, and nothing but replies is posted. */
	readonly mode?: 'author';
	/** Address Comments: the agent that fixes threads, in the checkout that has the branch. Never `agentId`: a reviewer only reads. */
	readonly fixAgentId?: string;
	/**
	 * A second reader's review of changes that are not a merge request: an
	 * agent's (`agent`, its id), or the user's own uncommitted ones, in
	 * `folder`. Nothing is posted: the findings go to an agent, or are dismissed.
	 */
	readonly local?: { readonly agent?: string; readonly folder: string };
	/** The changed files the reader said it left unread. */
	readonly notReviewed?: readonly string[];
	/** The version the diffs show and comments are posted against. */
	readonly refs?: DiffRefs;
	readonly summary: string;
	readonly state: 'reviewing' | 'ready' | 'unparsed';
	readonly draft: ReviewDraft;
	/** Bumped each time Gemini's findings are read, for new ids. */
	readonly rev: number;
	readonly createdAt: string;
	readonly updatedAt: string;
}

/** The review's key: project and number. */
export function reviewKey(project: string, iid: number): string {
	return `${project}!${iid}`;
}

/** A review that just started: what it is about, before its first save. */
export function newReview(mr: GitLabMr, clone: { readonly folder: string; readonly remote: string }, mode?: 'author'): Omit<SavedReview, 'createdAt' | 'updatedAt'> & { readonly createdAt?: string } {
	return {
		project: mr.project, iid: mr.iid, title: mr.title, url: mr.url, author: mr.author, source: mr.sourceBranch, target: mr.targetBranch, ...mr.fromFork ? { fork: true } : {},
		repository: clone.folder, remote: clone.remote, ...mr.diffRefs ? { refs: mr.diffRefs } : {},
		summary: '', state: mode ? 'ready' : 'reviewing', draft: { comments: [], replies: [] }, rev: 0, ...mode ? { mode } : {},
	};
}

/** The project a local review is saved under: no GitLab project has a colon in its path. */
export function localProject(of: LocalChanges): string {
	return of.agent !== undefined ? `local:${of.agent}` : `local:mine:${of.folder}`;
}

/** Whose changes a second reader reads: an agent's, by its id, or the uncommitted ones in a repository's folder. */
export type LocalChanges = { readonly agent: string; readonly folder?: undefined } | { readonly folder: string; readonly agent?: undefined };

/** A second reader's review that just started. `refs.headSha` is a tree: the folder as it was, committed or not. */
export function newLocalReview(of: { readonly agent?: string; readonly folder: string; readonly repository: string; readonly title: string; readonly branch?: string }, refs: { readonly baseSha: string; readonly headSha: string }): Omit<SavedReview, 'createdAt' | 'updatedAt'> {
	return {
		project: localProject(of.agent ? { agent: of.agent } : { folder: of.folder }), iid: 1, title: of.title, url: '', author: '', source: of.branch ?? '', target: refs.baseSha.slice(0, 7),
		repository: of.repository, remote: 'origin', local: { folder: of.folder, ...of.agent ? { agent: of.agent } : {} },
		refs: { ...refs, startSha: refs.baseSha }, summary: '', state: 'reviewing', draft: { comments: [], replies: [] }, rev: 0,
	};
}

/** How long an untouched review is kept. */
export const reviewKeepMs = 14 * 24 * 60 * 60 * 1000;

/** A review as read from its file, without commit ids that are not ids: the file can be edited, and its ids go to git. */
function checked(review: SavedReview): SavedReview {
	const { refs, ...rest } = review;
	return refs && ![refs.baseSha, refs.headSha, refs.startSha].every(isCommitId) ? rest : review;
}

export class ReviewStore {

	constructor(readonly dir: string, private readonly now: () => Date = () => new Date()) { }

	async get(project: string, iid: number): Promise<SavedReview | undefined> {
		try {
			const review = checked(JSON.parse(await fs.readFile(this.file(project, iid), 'utf8')) as SavedReview);
			return review.project === project && review.iid === iid ? review : undefined;
		} catch {
			return undefined;
		}
	}

	/** Writes the review, stamped with the time. */
	async save(review: Omit<SavedReview, 'createdAt' | 'updatedAt'> & { readonly createdAt?: string }): Promise<SavedReview> {
		const now = this.now().toISOString();
		const saved: SavedReview = { ...review, createdAt: review.createdAt ?? now, updatedAt: now };
		// Written beside it and renamed over it, so a quit mid-write leaves the last good draft.
		await writeJsonAtomic(this.file(review.project, review.iid), saved, { indent: '\t', newline: false });
		return saved;
	}

	async remove(project: string, iid: number): Promise<void> {
		await fs.rm(this.file(project, iid), { force: true });
	}

	/** The reviews in progress, the last changed first; those untouched for two weeks are removed. */
	async list(): Promise<SavedReview[]> {
		let names: string[];
		try {
			names = await fs.readdir(this.dir);
		} catch {
			return [];
		}
		const cutoff = this.now().getTime() - reviewKeepMs;
		const reviews: SavedReview[] = [];
		for (const name of names.filter(n => n.endsWith('.json'))) {
			const file = path.join(this.dir, name);
			try {
				const review = checked(JSON.parse(await fs.readFile(file, 'utf8')) as SavedReview);
				if (Date.parse(review.updatedAt) < cutoff) {
					await fs.rm(file, { force: true });
				} else if (review.project && review.iid) {
					reviews.push(review);
				}
			} catch {
				// An unreadable review is moved aside, for whoever wants to look, and the list goes on without it.
				await quarantine(file).catch(() => undefined);
			}
		}
		return reviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	private file(project: string, iid: number): string {
		return path.join(this.dir, `${project.replace(/[^\w.-]+/g, '_')}-${iid}.json`);
	}
}
