/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Lessons' words that Home's card and the Lessons page both show.

import * as vscode from 'vscode';
import type { LessonGroup } from '../acp/lessonGroups';
import type { LessonKind } from '../acp/lessonStore';

/** What recurred, and how often, in one sentence. */
export function lessonSummary(group: Pick<LessonGroup, 'kind' | 'count' | 'agents'>): string {
	switch (group.kind) {
		case 'finding':
			return vscode.l10n.t("A finding you left out of {0} reviews", group.count);
		case 'check':
			return group.agents.length > 1
				? vscode.l10n.t("Failed in Verify {0} times, for {1} agents", group.count, group.agents.length)
				: vscode.l10n.t("Failed in Verify {0} times", group.count);
		case 'undo':
			return vscode.l10n.t("You undid an agent's edits here {0} times", group.count);
	}
}

export function lessonKindName(kind: LessonKind): string {
	return { finding: vscode.l10n.t("Finding"), check: vscode.l10n.t("Check"), undo: vscode.l10n.t("Undo") }[kind];
}
