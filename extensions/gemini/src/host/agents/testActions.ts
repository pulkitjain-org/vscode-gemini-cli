/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Review Test Changes and Accept Test Changes: the two buttons the checks'
// card and a Run stopped for the checks share, so both say the same.

import * as vscode from 'vscode';
import type { VerifyView } from '../panelProtocol';

/** Review Test Changes and, where the checks pass only with them (`accept`), Accept Test Changes. */
export function testActions(accept: boolean): VerifyView['actions'] {
	return [
		{ id: 'tests', label: vscode.l10n.t("Review Test Changes"), tip: vscode.l10n.t("Opens the agent's changes to the tests that were there before it") },
		...accept ? [{ id: 'accept' as const, label: vscode.l10n.t("Accept Test Changes"), tip: vscode.l10n.t("Says these changes are right: the checks then hold the code to the tests as they are now. A test changed again afterwards asks again.") }] : [],
	];
}
