/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What Lessons records as it happens (lessonStore.ts keeps it, lessons.ts
// counts it). Apart from lessons.ts so that the review, Verify and Undo, which
// call these, do not carry the draft and the page's logic with them.

import { maxCheckOutput, type LessonSignal } from './lessonStore';
import type { DraftComment, ReviewDraft } from './reviewDraft';
import { failedRun, type VerifyResult } from './verify';

const maxDetail = 400;
/** How many of a failed command's last lines go with its signal. */
const maxOutputLines = 20;

/**
 * The findings of a second reader's review the user turned down: those that
 * came ticked and that they unticked before Send to Agent, or every one that
 * was still ticked when they dismissed the review. Nits and findings whose
 * quoted code was not found start unticked, so they say nothing.
 */
export function rejectedFindings(draft: ReviewDraft, how: 'sent' | 'dismissed', about: { readonly source: string; readonly agent?: string; readonly at: number }): LessonSignal[] {
	const offered = (comment: DraftComment) => comment.by === 'gemini' && !!comment.kind && comment.kind !== 'nit' && !comment.unchecked && !!comment.title?.trim();
	return draft.comments
		.filter(comment => offered(comment) && (how === 'dismissed' ? comment.checked : !comment.checked))
		.map((comment): LessonSignal => ({
			kind: 'finding', at: about.at, title: comment.title!.trim(), sub: comment.kind, source: about.source,
			detail: comment.comment.trim().slice(0, maxDetail),
			...comment.file ? { file: comment.file } : {}, ...comment.line ? { line: comment.line } : {},
			...about.agent ? { agent: about.agent } : {},
		}));
}

/**
 * A failed Verify as signals: one per failing test when the report names them
 * (ten at most), else one for the command that failed, with the end of what
 * it printed: the command's name alone says nothing a rule could be drawn from.
 */
export function failedChecks(result: VerifyResult, about: { readonly agentId: string; readonly agent?: string }): LessonSignal[] {
	const run = result.status === 'failed' ? failedRun(result) : undefined;
	if (!run) {
		return [];
	}
	const tests = result.tests?.failed.slice(0, 10) ?? [];
	// The same tree failing again says nothing new: its source is the same.
	const base = { kind: 'check' as const, at: result.at, sub: run.command, source: `${about.agentId}:${result.tree}`, ...about.agent ? { agent: about.agent } : {} };
	if (tests.length) {
		return tests.map(test => ({ ...base, title: test }));
	}
	const output = run.lines.slice(-maxOutputLines).join('\n').slice(-maxCheckOutput).trim();
	return [{ ...base, title: run.command, ...output ? { detail: output } : {} }];
}
