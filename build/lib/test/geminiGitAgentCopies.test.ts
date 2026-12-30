/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
import { isGeminiAgentCopy } from '../../../extensions/git/src/geminiAgentCopies.ts';

// The fork's edits to the git extension (model.ts, commands.ts): a copy GeminiCode made for an agent, a thread
// or a review is not a repository of the window, and its branch is left out of the checkout list.
suite('isGeminiAgentCopy', () => {
	let root: string;

	beforeEach(() => {
		root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-agent-copies-test-')));
	});

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	test('tells the copies from the folders beside them', () => {
		const home = path.join(root, 'home');
		const at = (...parts: string[]) => path.join(home, '.geminicode', ...parts);
		assert.deepStrictEqual([
			at('worktrees', 'shop', 'fix-total'),
			at('threads', 'shop', '12', 'src'),
			at('reviews', 'shop', '7'),
			// The folder itself, a name that only starts like one, another folder of GeminiCode's, the home.
			at('worktrees'),
			at('worktrees-old', 'shop'),
			at('setups.json'),
			path.join(home, 'work', 'shop'),
		].map(folder => isGeminiAgentCopy(folder, [home])), [true, true, true, false, false, false, false]);
	});

	test('knows a copy by the real path git reports, with a home reached through a link', () => {
		const real = path.join(root, 'volumes', 'home');
		const link = path.join(root, 'home');
		fs.mkdirSync(real, { recursive: true });
		fs.symlinkSync(real, link);
		const copy = path.join(real, '.geminicode', 'worktrees', 'shop', 'fix-total');
		assert.deepStrictEqual([isGeminiAgentCopy(copy, [link]), isGeminiAgentCopy(copy, [link, real])], [false, true]);
	});
});
