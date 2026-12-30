/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The messages between the Lessons page (webview-src/lessons.ts) and its host (lessonsPage.ts).

import type { LessonTarget } from '../acp/lessons';
import type { HunkLine } from '../acp/lineDiff';

export interface LessonsView {
	readonly title: string;
	/** What recurred, and how often. */
	readonly about: string;
	/** evidence: before a draft; drafting: the request is out; draft: a rule to approve; failed: no rule came. */
	readonly state: 'evidence' | 'drafting' | 'draft' | 'failed';
	/** Why no rule came. */
	readonly note?: string;
	readonly targets: readonly { readonly id: LessonTarget; readonly label: string }[];
	readonly target: LessonTarget;
	/** The file a save writes, as the user reads paths. */
	readonly file?: string;
	readonly rule?: string;
	/** The change a save would make. */
	readonly diff?: readonly HunkLine[];
	/** One line for each time it happened, oldest first. */
	readonly evidence: readonly string[];
}

export type ToLessons = { readonly type: 'view'; readonly view: LessonsView };

export type FromLessons =
	| { readonly type: 'ready' }
	| { readonly type: 'draft' }
	| { readonly type: 'target'; readonly target: LessonTarget }
	/** The rule as the user edited it. */
	| { readonly type: 'rule'; readonly rule: string }
	| { readonly type: 'approve' }
	| { readonly type: 'notNow' }
	| { readonly type: 'never' };

export interface LessonsStrings {
	readonly saveTo: string;
	readonly evidence: string;
	readonly draft: string;
	readonly drafting: string;
	readonly tryAgain: string;
	readonly approve: string;
	readonly edit: string;
	readonly doneEditing: string;
	readonly rule: string;
	readonly notNow: string;
	readonly never: string;
	readonly change: string;
	readonly nothingSaved: string;
}
