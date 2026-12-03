/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A Run's step on its agent's row. Its card is agentRunView.ts, loaded with dist/agentWork.js.

import * as vscode from 'vscode';
import type { RunState } from '../../acp/run';

/** The Run's step in a word or two, for the agent's row: "Run: checking". */
export function runLabel(run: RunState): string {
	switch (run.step) {
		case 'plan': return vscode.l10n.t("Run: plan to approve");
		case 'tests': return vscode.l10n.t("Run: tests to approve");
		case 'implement': return vscode.l10n.t("Run: building");
		case 'verify': return vscode.l10n.t("Run: checking");
		case 'review': return vscode.l10n.t("Run: being read");
		case 'fix': return vscode.l10n.t("Run: fixing");
		case 'ready': return vscode.l10n.t("Run: ready");
		case 'stopped': return vscode.l10n.t("Run: stopped");
	}
}
