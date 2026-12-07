/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: the decisions of the two window layouts (electron-browser/geminiModes.ts) that
// need no workbench: which layout a window opens in, and whether a view that opened in the side
// bar was opened by the user.

export type GeminiMode = 'agents' | 'editor';

/**
 * The layout a window opens in: the one its workspace was left in, else, for a
 * folder opened for the first time, the one the user last chose in this
 * profile, else Agents.
 */
export function initialGeminiMode(savedForWorkspace: string | undefined, lastChosen: string | undefined): GeminiMode {
	if (savedForWorkspace === 'agents' || savedForWorkspace === 'editor') {
		return savedForWorkspace;
	}
	return lastChosen === 'editor' ? 'editor' : 'agents';
}

/** How long after a key press or click in the window a view that opens counts as opened by it. */
export const userOpenWindowMs = 1000;

/**
 * Whether a view that opened in the side bar was opened by the user, not by
 * itself (Run and Debug on a breakpoint, Testing on a failure). The user's
 * open follows a key press or click in the window (a shortcut, the Command
 * Palette, a menu the workbench draws), or takes the keyboard, as the View
 * menu's commands do; a view that opens by itself does neither.
 */
export function isUsersViewOpen(msSinceInput: number, sideBarHasFocus: boolean): boolean {
	return sideBarHasFocus || (msSinceInput >= 0 && msSinceInput <= userOpenWindowMs);
}
