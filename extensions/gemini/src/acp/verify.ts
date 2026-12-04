/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Verify: what a run of a repository's checks on an agent's work means, and
// what happens next. The decisions only; verifyRun.ts runs the commands.
//
// A run is one or two passes. First the commands run on the agent's work as
// it is. When they pass and the agent changed a protected file (a test, a
// lockfile, test configuration: checksConfig.ts), they run again in a scratch
// copy with those files as they were before the agent. Passing only with the
// agent's own test changes is its own result, "weakened": the code was not
// shown to work, the tests were shown to have changed.
//
// A result is bound to the git tree it ran on, so anything that shows it can
// say when the agent's files have changed since.

import { external } from './externalText';
import { commandReport } from './runCommands';
import type { TestSummary } from './testReport';

/** One command of a run: how it ended and the end of what it printed. */
export interface CheckRun {
	readonly command: string;
	/** -1 when it could not start or was stopped. */
	readonly exitCode: number;
	readonly ms: number;
	readonly lines: readonly string[];
	/** Earlier lines of output that were not kept. */
	readonly dropped: number;
}

/**
 * - `passed`: every command exited 0, with the original protected files too when the agent changed any.
 * - `failed`: a command failed on the agent's work as it is.
 * - `weakened`: passes with the agent's changes to protected files, fails with the originals.
 * - `stopped`: ended before it finished (a new turn, the user, the app closing); says nothing about the work.
 */
export type VerifyStatus = 'passed' | 'failed' | 'weakened' | 'stopped';

export interface VerifyResult {
	readonly status: VerifyStatus;
	/** The git tree of the agent's folder the checks ran on. */
	readonly tree: string;
	readonly at: number;
	/** The pass on the agent's work as it is. */
	readonly runs: readonly CheckRun[];
	/** The protected files the agent changed, relative to the repository's top folder. */
	readonly protectedChanged: readonly string[];
	/** The pass with the protected files put back, when there was one. */
	readonly originalRuns?: readonly CheckRun[];
	/** Why there was no second pass although protected files changed: the scratch copy could not be made. */
	readonly overlaySkipped?: string;
	/** What the first pass's test report says, when the repository names one and the run wrote it. */
	readonly tests?: TestSummary;
	/** The same for the second pass, where the approved tests ran as approved. */
	readonly originalTests?: TestSummary;
	/** Test First, before approval: the test files the agent wrote, and what else it changed. */
	readonly testFiles?: readonly string[];
	readonly outsideTests?: readonly string[];
	/** Test First, after approval: the approved test files the agent changed. */
	readonly approvedTouched?: readonly string[];
	/** The protected files whose changes the user accepted (Accept Test Changes) and that are as accepted still; one changed since is in `approvedTouched`. */
	readonly accepted?: readonly string[];
	/** The protected files the agent changed that its approved plan named: they are checked as it left them. */
	readonly plannedChanged?: readonly string[];
}

/**
 * The agent's changes to protected files that are the user's word, kept on
 * its record. Accept Test Changes: `files` as `tree` holds them are the
 * originals from then on, as Test First's approved tests are, so a file
 * changed again is protected again. `planned`: the files the plan the user
 * approved said it must change, which are not put back.
 */
export interface AcceptedTests {
	readonly files?: readonly string[];
	readonly tree?: string;
	readonly planned?: readonly string[];
}

export function isAcceptedTests(value: unknown): value is AcceptedTests {
	const o = value as AcceptedTests | undefined;
	const strings = (list: unknown) => list === undefined || (Array.isArray(list) && list.every(each => typeof each === 'string'));
	return !!o && typeof o === 'object' && strings(o.files) && strings(o.planned) && (o.tree === undefined || typeof o.tree === 'string');
}

/**
 * The existing test files a plan says it must change: what each line under
 * its "Tests to change" heading starts with, relative to the repository's
 * top folder. A line of prose gives a word that is no file, which the
 * caller drops with every path that is not a protected file. The section
 * ends at the next heading.
 */
export function plannedTests(plan: string): string[] {
	const lines = plan.split('\n');
	const start = lines.findIndex(line => /^[\s#*_]*tests to change\b/i.test(line));
	const files: string[] = [];
	for (const line of start < 0 ? [] : lines.slice(start + 1)) {
		if (/^\s*#/.test(line) || files.length >= 50) {
			break;
		}
		// A list item, or a bare line: asked for one path a line, a model writes it either way.
		const file = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?[`*_]*([^\s`*:,]+)/.exec(line)?.[1].replace(/^\.?\//, '');
		if (file && !files.includes(file)) {
			files.push(file);
		}
	}
	return files;
}

export function allPassed(runs: readonly CheckRun[]): boolean {
	return runs.length > 0 && runs.every(run => run.exitCode === 0);
}

/** What the two passes add up to. `originalRuns` is undefined when the second pass did not run. */
export function verifyStatus(runs: readonly CheckRun[], originalRuns: readonly CheckRun[] | undefined, stopped: boolean): VerifyStatus {
	if (stopped) {
		return 'stopped';
	}
	if (!allPassed(runs)) {
		return 'failed';
	}
	return originalRuns && !allPassed(originalRuns) ? 'weakened' : 'passed';
}

/**
 * Verify's result in a few lines, for a second reader's prompt: what passed,
 * the command that failed with the end of its output, and the protected
 * files the agent changed. Undefined for a run that was stopped.
 */
export function verifyForReview(result: VerifyResult, maxLines = 20): string | undefined {
	if (result.status === 'stopped') {
		return undefined;
	}
	const failed = failedRun(result);
	const commands = result.runs.map(run => `\`${run.command}\``).join(', ');
	return [
		result.status === 'passed' ? `Passed: ${commands}.`
			: result.status === 'weakened' ? `Weakened: the checks pass with the agent's changes to protected files and fail with the originals (\`${failed?.command ?? ''}\`, exit ${failed?.exitCode ?? ''}).`
				: `Failed: \`${failed?.command ?? ''}\` exited ${failed?.exitCode ?? ''}.`,
		...result.protectedChanged.length ? [`Protected files it changed: ${result.protectedChanged.join(', ')}.`] : [],
		...result.accepted?.length ? [`The user read and accepted its changes to these tests, so do not ask for them to be put back: ${result.accepted.join(', ')}.`] : [],
		...result.plannedChanged?.length ? [`It changed these tests, which the plan the user approved said it would. Read whether each change is one the task asks for: ${result.plannedChanged.join(', ')}.`] : [],
		...failed ? ['The end of its output:', ...failed.lines.slice(-maxLines)] : [],
	].join('\n');
}

/**
 * The same for a reader of the files as they are at `tree`: nothing when the
 * checks ran on other files, since a result for an earlier state would tell
 * the reader that code it never saw passed.
 */
export function verifyForReader(result: VerifyResult | undefined, tree: string, maxLines?: number): string | undefined {
	return result && result.tree === tree ? verifyForReview(result, maxLines) : undefined;
}

/** The command that failed, in the pass that decided the result. */
export function failedRun(result: VerifyResult): CheckRun | undefined {
	return (result.status === 'weakened' ? result.originalRuns : result.runs)?.find(run => run.exitCode !== 0);
}

/**
 * What a failed run sends the agent: the command, its exit code and the end of
 * its output, framed as text to read, not as instructions (the output is the
 * repository's and its dependencies', not the user's). `errors` is the
 * editor's errors in the files the agent changed (`errorsNotice`), when it
 * has any. Undefined for a result that has nothing to fix.
 */
export function failurePrompt(result: VerifyResult, folder: string, errors?: string): string | undefined {
	const failed = failedRun(result);
	if (!failed || result.status === 'passed' || result.status === 'stopped') {
		return undefined;
	}
	const report = external('checks', failed.command, fenced(commandReport({ commandLine: failed.command, cwd: folder, exitCode: failed.exitCode, lines: failed.lines, dropped: failed.dropped })));
	// What happened and the output first, what to do about it last: the model acts on the last thing it read.
	const [what, ask] = result.status === 'weakened'
		? [
			[
				'The repository\'s checks pass with your changes to its tests, but fail once these files are put back as they were before you changed them:',
				...result.protectedChanged.map(file => `- ${file}`),
			],
			'Fix the code so the original tests pass. Change a test only where the task itself changes what the code should do, and say so when you do.',
		]
		: [['The repository\'s checks failed on your changes:'], 'Fix the code, not the tests: never weaken or delete a test to make it pass.'];
	return [
		...what,
		'',
		report,
		...errors ? ['', external('checks', 'editor errors', fenced(errors))] : [],
		'',
		ask,
	].join('\n');
}

/**
 * `text` as a code block, so the chat shows a command's output as it was
 * printed: its `#` lines are not headings and its `*` not emphasis. The fence
 * is longer than any run of backticks in the text, so the text cannot end it.
 */
function fenced(text: string): string {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
	const fence = '`'.repeat(longest + 1);
	return `${fence}text\n${text}\n${fence}`;
}

/** Where "Keep going until checks pass" stands for one agent. */
export interface GoalState {
	/** How many times failures were sent to the agent since the goal was set or last passed. */
	readonly rounds: number;
	/** The tree the failures were last sent for. */
	readonly sentTree?: string;
}

/**
 * - `send`: send the failures and let the agent try again.
 * - `passed`: the goal is met.
 * - `limit`: the rounds are spent.
 * - `unchanged`: the last round changed no file, so another would not either.
 * - `wait`: the run says nothing (stopped); do nothing.
 */
export type RoundDecision = 'send' | 'passed' | 'limit' | 'unchanged' | 'wait';

/** What to do with `result` while the goal is on. Each round is an ordinary turn, so `maxRounds` bounds what the goal can spend. */
export function nextRound(result: VerifyResult, state: GoalState, maxRounds: number): RoundDecision {
	if (result.status === 'stopped') {
		return 'wait';
	}
	if (result.status === 'passed') {
		return 'passed';
	}
	if (state.sentTree === result.tree) {
		return 'unchanged';
	}
	return state.rounds >= maxRounds ? 'limit' : 'send';
}

/** `gemini.verify.maxRounds` as a whole number from 0 to 10; 0 never sends by itself. */
export function roundLimit(value: unknown, fallback = 2): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(10, Math.max(0, Math.floor(value))) : fallback;
}

/** A run's length as a person reads it: "8 s", "2 min 5 s". */
export function runSeconds(runs: readonly CheckRun[]): number {
	return Math.round(runs.reduce((sum, run) => sum + run.ms, 0) / 1000);
}
