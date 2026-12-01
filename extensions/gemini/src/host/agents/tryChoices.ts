/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { configSection } from '../configuration';
import type { TryChoice } from '../panelProtocol';
import type { TryChoiceStrings } from '../panelStrings';

/**
 * What the button does with the work of an agent on its own branch: preview
 * it in the user's checkout ('try'), which is temporary, or take it for good
 * by merging the branch ('merge') or opening a merge request from it ('mr').
 * A preview is taken with Take Changes (src/acp/take.ts). The button's
 * chevron offers the three in a menu of the page's own
 * (webview-src/tryChoiceMenu.ts), under a Preview and a Take heading; the
 * pick is remembered per repository, so the button then does what the user
 * last chose there, and says so in its label.
 */
export type { TryChoice };

const choicesKey = 'gemini.tries.choices';

export class TryChoices {

	constructor(private readonly state: vscode.Memento) { }

	/** The choice remembered for `repository`; until one is, Merge Back where the removed `gemini.agents.mergeBack` still says "commit", else Try. */
	get(repository: string): TryChoice {
		const remembered = this.state.get<Record<string, TryChoice>>(choicesKey)?.[repository];
		if (remembered) {
			return remembered;
		}
		return vscode.workspace.getConfiguration(configSection).get<string>('agents.mergeBack') === 'commit' ? 'merge' : 'try';
	}

	async set(repository: string, choice: TryChoice): Promise<void> {
		const all = { ...this.state.get<Record<string, TryChoice>>(choicesKey) };
		all[repository] = choice;
		await this.state.update(choicesKey, all);
	}
}

/** Whether a page's message names a choice. */
export function isTryChoice(value: unknown): value is TryChoice {
	return value === 'try' || value === 'merge' || value === 'mr';
}

/** The chevron menu's words, for each page that shows it. */
export function tryChoiceStrings(): TryChoiceStrings {
	return {
		title: vscode.l10n.t("Preview or take the agent's work"),
		preview: vscode.l10n.t("Preview, and stop any time"),
		take: vscode.l10n.t("Take, once"),
		tryIn: vscode.l10n.t("Preview in Workspace"),
		tryInDetail: vscode.l10n.t("Copy the changes into your workspace as uncommitted files, following the agent's later turns. From there, Take Changes makes them yours and Stop Preview removes them."),
		mergeBack: vscode.l10n.t("Merge into Your Branch"),
		mergeBackDetail: vscode.l10n.t("Commit the work on the agent's branch and merge that branch into the one your folder has checked out."),
		openMr: vscode.l10n.t("Open Merge Request..."),
		openMrDetail: vscode.l10n.t("Push the branch and open a merge request with a title and description Gemini drafts."),
	};
}
