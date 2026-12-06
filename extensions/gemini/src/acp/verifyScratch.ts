/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The scratch copies Verify's second pass runs in (verifyRun.ts,
// `scratchWithOriginals`): how they are named, and the sweep that deletes the
// ones a window left behind. Apart from verifyRun.ts so a window's start can
// sweep without loading the checks. Editor-free.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isRunning } from './mcpDiagnostics';

/** What a scratch copy's folder in the temp folder starts with; the process that made it follows. */
export const scratchPrefix = 'geminicode-verify-';

/** How old a scratch copy with no process in its name must be before it is taken for abandoned: longer than any run of the checks. */
const unnamedScratchMs = 24 * 60 * 60 * 1000;

/**
 * Deletes the scratch copies in `tmp` that a window left when it ended or
 * reloaded mid-run: those named after a process that is gone, and, of the
 * ones made before copies were named so, those a day old. Each is a whole
 * copy of a checkout. Resolves with how many went.
 */
export async function sweepVerifyScratch(tmp: string = os.tmpdir(), running: (pid: number) => boolean = isRunning, now: number = Date.now()): Promise<number> {
	let removed = 0;
	for (const name of await fs.readdir(tmp).catch(() => [] as string[])) {
		if (!name.startsWith(scratchPrefix)) {
			continue;
		}
		const folder = path.join(tmp, name);
		const pid = /^(\d+)-/.exec(name.slice(scratchPrefix.length))?.[1];
		const abandoned = pid
			? Number(pid) !== process.pid && !running(Number(pid))
			: await fs.stat(folder).then(stat => now - stat.mtimeMs > unnamedScratchMs, () => false);
		if (abandoned) {
			await fs.rm(folder, { recursive: true, force: true }).then(() => removed++, () => undefined);
		}
	}
	return removed;
}
