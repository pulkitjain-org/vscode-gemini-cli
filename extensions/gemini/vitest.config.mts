/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { defineConfig } from 'vitest/config';

// GEMINI_NO_REAL_CLI=1 leaves the real-CLI tests out, for a CI leg that has no CLI to run them against
// (Gemini CI's macOS leg): in CI they fail without one rather than skip (test/realCli.ts).
const withoutRealCli = process.env.GEMINI_NO_REAL_CLI === '1' ? ['test/acp/real*.test.ts'] : [];

export default defineConfig({
	test: {
		testTimeout: 20_000,
		// Two projects, one after the other. The time budgets (test/perf) measure wall-clock time and
		// some wait real seconds, so they run alone, a file at a time, once the unit tests have let go
		// of the cores: beside a hundred test files' git processes a budget measures the machine's load.
		projects: [
			{
				extends: true,
				test: { name: 'unit', include: ['test/**/*.test.ts'], exclude: ['test/perf/**', ...withoutRealCli], sequence: { groupOrder: 0 } },
			},
			{
				extends: true,
				test: { name: 'perf', include: ['test/perf/**/*.test.ts'], fileParallelism: false, sequence: { groupOrder: 1 } },
			},
		],
		// The tests' throwaway repositories commit unsigned, whatever the user's global git config
		// asks for: signing through an agent such as 1Password slows every test commit, or fails it
		// when the agent is locked.
		env: {
			GIT_CONFIG_COUNT: '2',
			GIT_CONFIG_KEY_0: 'commit.gpgsign',
			GIT_CONFIG_VALUE_0: 'false',
			GIT_CONFIG_KEY_1: 'tag.gpgsign',
			GIT_CONFIG_VALUE_1: 'false',
		},
	},
});
