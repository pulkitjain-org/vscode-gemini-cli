/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: where the keyboard goes in the title bar's tabs (electron-browser/geminiTitleTabs.ts).

export type TitleTabKey = 'left' | 'right' | 'home' | 'end';

/**
 * The index of the tab that takes the focus when `key` is pressed on tab
 * `index` of `count`. Left and Right stop at the ends, as upstream's tabs do.
 */
export function nextTitleTab(index: number, count: number, key: TitleTabKey): number {
	if (count <= 0) {
		return -1;
	}
	switch (key) {
		case 'home': return 0;
		case 'end': return count - 1;
		case 'left': return Math.max(0, index - 1);
		case 'right': return Math.min(count - 1, index + 1);
	}
}
