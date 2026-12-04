/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What containment (containment.ts) leaves in a repository's info/exclude,
// and taking it out again. On its own, so that removing an agent
// (dist/agentWork.js) does not carry the settings code along.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { git } from './worktrees';

/** The line above the one that names a contained copy's settings file. */
export const excludeNote = '# GeminiCode: the settings of a contained agent\'s copy';

/**
 * Takes what `applyContainment` added to the info/exclude of `repository`
 * out again, when its last contained copy is gone: the note and the line
 * under it, and nothing else of the file.
 */
export async function forgetContainment(repository: string): Promise<void> {
	const exclude = path.resolve(repository, (await git(repository, ['rev-parse', '--git-path', 'info/exclude'])).trim());
	const lines = (await fs.readFile(exclude, 'utf8').catch(() => '')).split('\n');
	const kept = lines.filter((line, at) => line !== excludeNote && lines[at - 1] !== excludeNote);
	if (kept.length !== lines.length) {
		await fs.writeFile(exclude, kept.join('\n'));
	}
}
