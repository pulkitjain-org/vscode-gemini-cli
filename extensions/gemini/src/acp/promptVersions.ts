/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A version per prompt GeminiCode writes for the model, bumped when its
// wording changes, so a benchmark result or a trace says which wording it
// measured and two runs can be compared. The benchmark records them
// (`BenchSummary.promptVersions`); nothing else reads them.

export const promptVersions = {
	/** The turn's content around the user's message (turnContent.ts) and the notes it carries. */
	turn: 3,
	/** The second reader, the merge request review, and the fixes of findings and review comments (teamFlowLogic.ts). */
	review: 7,
	/** A project's coordinator wake and its threads' briefs (projectHub.ts). */
	project: 2,
	/** Research's planner and workers (research.ts). */
	research: 1,
	/** Prompt enhancement (promptEnhancer.ts) and the quick edits (quickPrompts.ts). */
	enhance: 1,
	/** The first prompt of an agent started on a ticket, and Test First's two (teamFlowLogic.ts, testFirst.ts). */
	ticket: 1,
	/** The draft of a lesson from what recurred (lessons.ts). */
	lessons: 1,
} as const;

export type PromptVersions = typeof promptVersions;
