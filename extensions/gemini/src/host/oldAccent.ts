/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run once as the extension starts, apart from the Make It Yours page
// (appearance.ts), which loads only when opened.

import * as vscode from 'vscode';
import { withoutOldAccents } from '../acp/appearance';

/**
 * Earlier versions offered an accent colour, written as colour customizations
 * for the GeminiCode themes. The themes now have one accent, so a picked accent
 * is removed once, with its setting.
 */
export async function removeOldAccent(): Promise<void> {
	const gemini = vscode.workspace.getConfiguration('gemini');
	if (gemini.inspect('appearance.accent')?.globalValue === undefined) {
		return;
	}
	const workbench = vscode.workspace.getConfiguration('workbench');
	const next = withoutOldAccents(workbench.inspect<Record<string, unknown>>('colorCustomizations')?.globalValue);
	if (next) {
		await workbench.update('colorCustomizations', Object.keys(next).length ? next : undefined, vscode.ConfigurationTarget.Global);
	}
	await gemini.update('appearance.accent', undefined, vscode.ConfigurationTarget.Global);
}
