/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** The folders under ~/.geminicode that hold the copies GeminiCode makes for an agent, a thread or a review. */
const copyFolders = ['worktrees', 'threads', 'reviews'];

/**
 * The home folder as the environment names it and, once read, as the disk does. Git reports a worktree by
 * its real path, so with a home reached through a link the first alone matched none of the copies. Read
 * once, when the extension loads; until it answers, the name alone is gone by.
 */
let homes: readonly string[] = [os.homedir()];
fs.promises.realpath(homes[0]).then(real => {
	if (real !== homes[0]) {
		homes = [homes[0], real];
	}
}, () => undefined);

/** Whether `folder` is, or is inside, a copy GeminiCode made for an agent, a thread or a review. */
export function isGeminiAgentCopy(folder: string, under: readonly string[] = homes): boolean {
	return under.some(home => copyFolders.some(name => folder.startsWith(path.join(home, '.geminicode', name) + path.sep)));
}
