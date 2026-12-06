/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: tests for common/geminiModeState.ts and common/geminiTitleTabKeys.ts.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { initialGeminiMode, isUsersViewOpen, userOpenWindowMs } from '../../common/geminiModeState.js';
import { nextTitleTab } from '../../common/geminiTitleTabKeys.js';

suite('GeminiModeState', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a window opens in the layout its workspace was left in, and a new folder in the one last chosen', () => {
		assert.deepStrictEqual({
			leftInEditor: initialGeminiMode('editor', 'agents'),
			leftInAgents: initialGeminiMode('agents', 'editor'),
			newFolderAfterEditor: initialGeminiMode(undefined, 'editor'),
			newFolderAfterAgents: initialGeminiMode(undefined, 'agents'),
			firstFolderEver: initialGeminiMode(undefined, undefined),
			unreadableWorkspace: initialGeminiMode('split', 'editor'),
			unreadableChoice: initialGeminiMode(undefined, 'split'),
		}, {
			leftInEditor: 'editor',
			leftInAgents: 'agents',
			newFolderAfterEditor: 'editor',
			newFolderAfterAgents: 'agents',
			firstFolderEver: 'agents',
			unreadableWorkspace: 'editor',
			unreadableChoice: 'agents',
		});
	});

	test('a view is the user\'s when it follows their input or takes the keyboard, not when it opens by itself', () => {
		assert.deepStrictEqual({
			shortcut: isUsersViewOpen(12, false),
			atTheEdge: isUsersViewOpen(userOpenWindowMs, false),
			viewMenu: isUsersViewOpen(60_000, true),
			breakpoint: isUsersViewOpen(userOpenWindowMs + 1, false),
			neverTouched: isUsersViewOpen(Number.POSITIVE_INFINITY, false),
			clockWentBack: isUsersViewOpen(-5, false),
		}, {
			shortcut: true,
			atTheEdge: true,
			viewMenu: true,
			breakpoint: false,
			neverTouched: false,
			clockWentBack: false,
		});
	});

	test('the title tabs\' keys move the focus and stop at the ends', () => {
		assert.deepStrictEqual({
			left: nextTitleTab(2, 4, 'left'),
			leftAtStart: nextTitleTab(0, 4, 'left'),
			right: nextTitleTab(2, 4, 'right'),
			rightAtEnd: nextTitleTab(3, 4, 'right'),
			home: nextTitleTab(2, 4, 'home'),
			end: nextTitleTab(1, 4, 'end'),
			noTabs: nextTitleTab(0, 0, 'right'),
		}, {
			left: 1,
			leftAtStart: 0,
			right: 3,
			rightAtEnd: 3,
			home: 0,
			end: 3,
			noTabs: -1,
		});
	});
});
