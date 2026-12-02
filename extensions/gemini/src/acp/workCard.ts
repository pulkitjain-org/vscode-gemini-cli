/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a thread's or a fork's card says of an agent's work: its try, the
// work Discard Changes saved, and a fork's standing. Apart from
// `tryState.ts`, which loads with Preview in Workspace: the cards are drawn
// from the start.

import type { AgentRecord, DiscardedRepo } from './agents';
import type { ForkCard, TriedCard } from './chatTranscript';

/**
 * How a thread card offers the work Discard Changes saved: as its main
 * button while the folder still holds what Discard left, from its ⋯ menu
 * once a later turn changed it (Restore then saves that newer work first).
 */
export function discardOffer(discarded: readonly DiscardedRepo[] | undefined): 'restore' | 'menu' | undefined {
	if (!discarded?.length) {
		return undefined;
	}
	return discarded.some(repo => repo.superseded) ? 'menu' : 'restore';
}

/** A card's view of an agent's try: its file count, how often it followed, and what holds it back. */
export function triedCard(record: Pick<AgentRecord, 'tried'>, edits: readonly string[] | undefined): TriedCard | undefined {
	const tried = record.tried;
	if (!tried) {
		return undefined;
	}
	const conflicts = tried.repos.flatMap(repo => repo.conflicts ?? []);
	const unmerged = tried.state === 'trying' ? tried.repos.flatMap(repo => repo.unmerged ?? []) : [];
	return {
		state: tried.state === 'applying' ? 'trying' : tried.state,
		files: tried.repos.reduce((sum, repo) => sum + repo.files.length, 0),
		...tried.updates ? { updates: tried.updates } : {},
		...conflicts.length ? { conflicts } : {},
		...unmerged.length ? { unmerged } : {},
		...tried.state === 'trying' && edits?.length ? { edits } : {},
	};
}

/** What a fork's card needs beyond the fork's record: how its agent is doing, and what the window knows of its repository. */
export interface ForkStanding {
	readonly state: ForkCard['state'];
	/** What it is doing or waiting on. */
	readonly detail?: string;
	/** Previewed files the user edited and hasn't sent to it. */
	readonly edits?: readonly string[];
	/** What its main button does with its work: the choice remembered for the repository. */
	readonly tryChoice: 'try' | 'merge' | 'mr';
	/** The branch a merge goes into. */
	readonly into?: string;
	readonly mergeRequests: boolean;
	readonly guideSeen: boolean;
}

/**
 * A fork's card in its parent's chat, with what a thread's card shows. A
 * fork in its parent's folder has no work of its own to take: its card
 * says how it is doing. One on its own branch whose work was kept or merged
 * offers that work no more.
 */
export function forkCard(record: Pick<AgentRecord, 'title' | 'createdAt' | 'worktree' | 'changes' | 'tried' | 'discarded' | 'resolved' | 'project'>, at: ForkStanding): ForkCard {
	const card = { title: record.title, state: at.state, ...at.detail ? { detail: at.detail } : {}, startedAt: record.createdAt };
	if (!record.worktree) {
		return card;
	}
	const merged = record.resolved?.kind === 'merged' || (record.project?.role === 'thread' && !!record.project.resolved);
	const taken = merged || record.resolved?.kind === 'kept';
	const offer = discardOffer(record.discarded);
	const tried = merged ? undefined : triedCard(record, at.edits);
	return {
		...card,
		...record.changes?.files && !taken ? { changes: record.changes } : {},
		...merged ? { merged: true } : {},
		...tried ? { tried } : {},
		...offer === 'restore' ? { discarded: true } : {},
		...offer === 'menu' ? { restorable: true } : {},
		...record.tried?.state === 'trying' && !at.guideSeen ? { guide: true } : {},
		...at.tryChoice !== 'try' ? { tryChoice: at.tryChoice } : {},
		...at.into ? { into: at.into } : {},
		...at.mergeRequests ? { mergeRequests: true } : {},
	};
}
