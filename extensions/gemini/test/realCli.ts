/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Gemini CLI the real-CLI tests (test/acp/real*.test.ts) run against.

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'vitest';

const extensionDir = path.join(import.meta.dirname, '..');

/** The copy `pnpm run bundle-cli` placed in `cli/<bundledCli.version>/`, if it is there. */
function bundledCliPath(): string | undefined {
	const { version } = JSON.parse(readFileSync(path.join(extensionDir, 'package.json'), 'utf8')).bundledCli as { version: string };
	const entry = path.join(extensionDir, 'cli', version, 'bundle', 'gemini.js');
	return existsSync(entry) ? entry : undefined;
}

/**
 * `GEMINI_CLI_PATH` (the CLI's executable or its `bundle/gemini.js`; `bundled` for the bundled copy);
 * in CI, the bundled copy by default. Locally they are opt-in: the real CLI adds a minute or more
 * to a run that takes well under one. `GEMINI_NO_REAL_CLI=1` leaves them out of a run altogether
 * (vitest.config.mts).
 */
export const realCliPath: string | undefined = process.env.GEMINI_CLI_PATH === 'bundled'
	? bundledCliPath()
	: process.env.GEMINI_CLI_PATH || (process.env.CI ? bundledCliPath() : undefined);

/**
 * `describe` for tests that run a real CLI. Without one they are skipped,
 * except in CI, where a missing CLI fails, so a green run always ran them.
 */
export function describeRealCli(name: string, body: () => void): void {
	if (realCliPath) {
		describe(name, body);
	} else if (process.env.CI || process.env.GEMINI_CLI_PATH) {
		// Asked for and not found (`bundled` after a CLI bump, before `bundle-cli` ran): a failure, never a green run that ran none.
		describe(name, () => {
			it('has a Gemini CLI to run', () => {
				throw new Error('No Gemini CLI: run `pnpm run bundle-cli` in extensions/gemini, or set GEMINI_CLI_PATH.');
			});
		});
	} else {
		describe.skip(name, body);
	}
}
