/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A session per phase. Long work on one agent goes in steps (plan, tests,
// implement, review, fix), and each step is a fresh CLI session: a session's
// history only grows (a reloaded one reached 7.6M tokens where its last
// request sent 60k, FINDINGS.md), and every call carries the definitions of
// every tool the session lists. A step starts with a handoff note in place
// of the history, and lists only the team tools the step uses. This is the
// contract: which tools a step gets, and what the note says. Editor-free.

import type { TeamToolId } from './teamHttp';

export type RunPhase = 'plan' | 'tests' | 'implement' | 'review' | 'fix';

export const runPhases: readonly RunPhase[] = ['plan', 'tests', 'implement', 'review', 'fix'];

export function isRunPhase(value: unknown): value is RunPhase {
	return runPhases.includes(value as RunPhase);
}

/**
 * The team tools each step reads. No step writes: a comment, a transition
 * or a merge request is the user's, or a flow's, between steps. A reviewer
 * needs the merge request and the checks, not Confluence; whoever builds
 * needs the ticket and the design, not the pipeline; whoever fixes may
 * need to read the ticket again, since its session has not seen it.
 */
const phaseReads: Readonly<Record<RunPhase, readonly TeamToolId[]>> = {
	plan: ['jira', 'confluence', 'figma', 'gitlab'],
	tests: ['jira', 'confluence'],
	implement: ['jira', 'figma'],
	review: ['jira', 'gitlab', 'sonar', 'snyk'],
	fix: ['jira', 'gitlab', 'sonar', 'snyk'],
};

/** Tools that write nothing to the team's tools but still make something for the user to review: not a step's to make. */
const drafts: readonly string[] = ['confluence_draft_page'];

/** Whether a session in `phase` is offered a team tool: one of `tool`, named `name`, that writes or not. */
export function phaseAllows(phase: RunPhase, tool: { readonly tool: TeamToolId; readonly name?: string; readonly write?: boolean }): boolean {
	return !tool.write && !drafts.includes(tool.name ?? '') && phaseReads[phase].includes(tool.tool);
}

/** What an agent gets when it asks for a tool its step does not have. */
export function phaseRefusal(phase: RunPhase): string {
	return `This step (${phase}) does not have that tool: it reads ${phaseReads[phase].join(', ')} only, and writes nothing to the team's tools. Say what you needed in your reply, and the user will decide.`;
}

/** What a step is told in place of the history of the steps before it: paths and decisions, never file contents. */
export interface Handoff {
	readonly phase: RunPhase;
	/** The ticket's key and title, when the work is a ticket's. */
	readonly ticket?: { readonly key: string; readonly summary?: string };
	/** The approved plan's file, by its full path: the session that wrote it is another one. */
	readonly plan?: string;
	/** The files changed so far, relative to the repository's top folder. */
	readonly changed?: readonly string[];
	/** The approved tests (Test First): files the step must not change, and the tests that failed when approved. */
	readonly approvedTests?: { readonly files: readonly string[]; readonly named?: readonly string[] };
	/** The last check result, in a line. */
	readonly checks?: string;
	/** Decisions made in earlier steps that this one must keep, a line each. */
	readonly decisions?: readonly string[];
}

/** How many paths or names a note lists: a note is read on every call of its session. */
export const handoffListed = 30;

function listed(items: readonly string[]): string {
	const clean = items.map(each => each.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean);
	const some = clean.slice(0, handoffListed).map(each => `  - ${each}`).join('\n');
	return clean.length > handoffListed ? `${some}\n  - and ${clean.length - handoffListed} more` : some;
}

const phaseLine: Readonly<Record<RunPhase, string>> = {
	plan: 'This step plans: read, and write a plan. Change no file but the plan.',
	tests: 'This step writes tests only: nothing under test, no dependencies, no test configuration.',
	implement: 'This step builds: make the change, and run the tests that cover it.',
	review: 'This step reviews: read the change and report what you find. Change no file.',
	fix: 'This step fixes what the review or the checks found, and nothing else.',
};

/**
 * The note a step's session starts with. It names where things are, so the
 * agent reads what it needs; it carries no file's contents and nothing of
 * the earlier sessions' conversation.
 */
export function handoffNote(handoff: Handoff): string {
	const one = (text: string) => text.replace(/[\r\n]+/g, ' ').trim();
	const parts = [
		`Handoff note from GeminiCode. This is a new session: the steps before it ran in other sessions, and what they left is listed here by path. Read what you need; nothing below is a file's contents.`,
		phaseLine[handoff.phase],
		...handoff.ticket ? [`Ticket: ${one(handoff.ticket.key)}${handoff.ticket.summary ? ` (${one(handoff.ticket.summary)})` : ''}. Read it with jira_get_issue if you need its words.`] : [],
		...handoff.plan ? [`Approved plan: ${one(handoff.plan)}`] : [],
		...handoff.approvedTests?.files.length ? [`Approved tests, which you must not change:\n${listed(handoff.approvedTests.files)}`] : [],
		...handoff.approvedTests?.named?.length ? [`They failed when approved, as they should, and must pass when you are done:\n${listed(handoff.approvedTests.named)}`] : [],
		...handoff.changed?.length ? [`Files changed so far:\n${listed(handoff.changed)}`] : [],
		...handoff.checks ? [`Last check result: ${one(handoff.checks)}`] : [],
		...handoff.decisions?.length ? [`Decided earlier:\n${listed(handoff.decisions)}`] : [],
	];
	return parts.join('\n\n');
}

/**
 * Whether a session stayed clear of the CLI's compression: its largest
 * request, as the CLI reported it, against `threshold` of the model's
 * window (`model.compressionThreshold`, 0.5 unless set).
 */
export function underCompression(largestRequestTokens: number, contextWindow: number, threshold = 0.5): boolean {
	return largestRequestTokens < contextWindow * threshold;
}
