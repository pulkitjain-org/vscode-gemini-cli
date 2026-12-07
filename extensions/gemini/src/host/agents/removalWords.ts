/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The words the questions before a removal share: Remove Agent's
// (agentRemoval.ts, loaded with the first removal) and Remove Thread's
// (agentProjects.ts, in the extension's own bundle). Apart from both so the
// second does not load the first.

import * as vscode from 'vscode';

/** The button that removes an agent and keeps its branch: it says so when files are committed first. */
export function keepBranchLabel(uncommitted: number): string {
	return uncommitted ? vscode.l10n.t("Commit and Keep Branch") : vscode.l10n.t("Remove, Keep Branch");
}

/** What the question before a removal says of the work on `branch` (`AgentRemoval.copyWork`). */
export function removalDetail(branch: string, work: { readonly text: string; readonly uncommitted: number }): string {
	if (!work.text) {
		return vscode.l10n.t("Its branch {0} has no work of its own.", branch);
	}
	return work.uncommitted
		? vscode.l10n.t("Its branch {0} has {1}. Deleting the branch loses them. Keeping it commits the uncommitted files to the branch first, then leaves the branch in your repository.", branch, work.text)
		: vscode.l10n.t("Its branch {0} has {1}. Deleting the branch loses them; keeping it leaves the branch in your repository.", branch, work.text);
}
