/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Test First, for an agent started on a Jira ticket: the agent writes only
// the tests the ticket's acceptance criteria describe and stops; Verify runs
// them, and they should fail; the user approves them; then the agent builds,
// and Verify says whether the approved tests pass and whether it touched
// them. This is the contract: where an agent stands, and the two prompts.
// Editor-free.

import { external } from './externalText';

/** Where an agent started with Test First stands, kept on its record. */
export interface TestFirstState {
	/** The ticket's key. */
	readonly key: string;
	/** `tests`: writing them, or written and waiting for approval. `approved`: building against them. */
	readonly stage: 'tests' | 'approved';
	/** The approved test files, relative to the repository's top folder. */
	readonly files?: readonly string[];
	/** The git tree that holds them as approved, kept by `testFirstRef` while the agent's branch lasts. */
	readonly tree?: string;
	/** The tests that failed when approved, by the names the report gave them: the ones the work must turn green. */
	readonly named?: readonly string[];
}

/** The ref that keeps the approved tests of the agent on `branch` from being collected; removed with the branch, or with the agent when its branch stays (worktrees.ts). */
export function testFirstRef(branch: string): string {
	return `refs/geminicode/test-first/${branch}`;
}

export function isTestFirstState(value: unknown): value is TestFirstState {
	const o = value as TestFirstState | undefined;
	const strings = (list: unknown) => list === undefined || (Array.isArray(list) && list.every(each => typeof each === 'string'));
	return !!o && typeof o === 'object' && typeof o.key === 'string' && (o.stage === 'tests' || o.stage === 'approved')
		&& strings(o.files) && strings(o.named) && (o.tree === undefined || typeof o.tree === 'string');
}

/** The first prompt of an agent started on a ticket with Test First. */
export function testFirstPrompt(key: string, summary: string): string {
	return [
		`Work on the Jira ticket ${key}, tests first: in this turn you write only tests. Its summary, as its reporter wrote it:`,
		external('jira', key, summary.replace(/\s+/g, ' ').trim().slice(0, 300)),
		'',
		'1. Read the ticket with jira_get_issue, including its acceptance criteria and links. If it links Confluence pages that say what is wanted, read them with confluence_get_page.',
		'2. Decide whether a test could check each acceptance criterion. If the ticket has none, or none a test could check, write no tests: list the questions whose answers would make it testable, numbered and short, and stop. I will answer them, or ask you to post them on the ticket with jira_comment.',
		'3. Otherwise read the code the ticket touches and how this repository writes and runs its tests, and write the tests the acceptance criteria describe: one or more for each criterion, named so the criterion can be recognised, in the test files and style the repository already uses.',
		'4. Change nothing but tests: no code under test, no dependencies, no test configuration. The tests must fail now, because what they describe is not built. Do not make them pass, and do not skip or stub them.',
		'5. Stop, and say in a few lines which criterion each test covers and any criterion you could not cover. GeminiCode runs the tests and I approve them before you build anything.',
	].join('\n');
}

/** What the agent is told once its tests are approved. */
export function testFirstBuildPrompt(key: string, files: readonly string[]): string {
	return [
		`The tests for ${key} are approved. Now build what they describe.`,
		'',
		`Do not change the approved tests: ${files.join(', ') || 'the test files you wrote'}. GeminiCode runs the checks with them as approved, whatever they look like afterwards. If one of them is wrong, stop and say which and why, without editing it.`,
		'Make the smallest change that turns them green without breaking the tests that passed before, and run the tests that cover what you changed.',
	].join('\n');
}
