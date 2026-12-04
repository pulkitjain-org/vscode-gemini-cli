/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What Verify knows about each agent in this window: the repository's checks,
// the last result and the tree it ran on, whether the agent's files changed
// since, and where "Keep going until checks pass" stands. It is state, so it
// lives in the bundle every window loads; what runs the checks
// (agentVerify.ts) loads the first time checks run, and writes here.
//
// A result lasts until the window reloads: it is seconds or minutes to make
// again, and what changed in a folder while the app was closed is unknown.

import * as vscode from 'vscode';
import type { ChecksConfig } from '../../acp/checksConfig';
import type { TestFirstState } from '../../acp/testFirst';
import type { TestSummary } from '../../acp/testReport';
import { failedRun, runSeconds, type GoalState, type VerifyResult } from '../../acp/verify';
import type { VerifyView } from '../panelProtocol';
import { testActions } from './testActions';

export interface VerifyEntry {
	/** The checks that run: the repository's, or the command the user gave as a goal. */
	config?: ChecksConfig;
	/** The user typed the commands (a goal from the composer): nothing to ask consent for. */
	own?: boolean;
	/** The folder `config` was read for. */
	folder?: string;
	result?: VerifyResult;
	/** The agent's files changed after `result`. */
	stale?: boolean;
	/** Stops the run in progress. */
	stop?: () => void;
	/** "Keep going until checks pass" is on. */
	goal?: GoalState;
	/** Why the goal stopped sending, or why nothing ran. */
	note?: string;
	/** The next turn is one Verify started, so it does not start the goal's rounds over. */
	sent?: boolean;
	/** The turn in progress edited files. */
	editedThisTurn?: boolean;
	/** The hash of the repository's commands the user allowed with Run Once. */
	allowedOnce?: string;
	/** "Keep going until checks pass" is on because a Run turned it on: End Run turns it off again. */
	byRun?: boolean;
	/** The user said Don't Run for the repository's commands: not asked again by a turn's end in this window. */
	declined?: boolean;
}

/** A few names in a line, and how many more there are. */
function names(list: readonly string[], total = list.length, shown = 5): string {
	const some = list.slice(0, shown).join(', ');
	return total > shown ? vscode.l10n.t("{0} and {1} more", some, total - shown) : some;
}

/** What a run's test report adds to the row: the failing tests' names and, after Test First's approval, where the approved tests stand. */
function testDetails(tests: TestSummary | undefined, failed: boolean): string[] {
	if (!tests) {
		return [];
	}
	const named = tests.named;
	if (!named) {
		return failed && tests.failedCount ? [vscode.l10n.t("Failing tests: {0}.", names(tests.failed, tests.failedCount))] : [];
	}
	const total = named.passed + named.failed.length + named.missing.length;
	const others = tests.failed.filter(name => !named.failed.includes(name));
	return [
		...total ? [vscode.l10n.t("Approved tests: {0} of {1} pass.", named.passed, total)] : [],
		...named.failed.length ? [vscode.l10n.t("Still failing: {0}.", names(named.failed))] : [],
		...named.missing.length ? [vscode.l10n.t("Not run, or not in the report: {0}.", names(named.missing))] : [],
		...others.length ? [vscode.l10n.t("Other failing tests: {0}.", names(others, tests.failedCount - named.failed.length))] : [],
	];
}

export class AgentVerifyState {

	private readonly entries = new Map<string, VerifyEntry>();

	/** The entry for agent `id`, made on first use. */
	of(id: string): VerifyEntry {
		let entry = this.entries.get(id);
		if (!entry) {
			entry = {};
			this.entries.set(id, entry);
		}
		return entry;
	}

	peek(id: string): VerifyEntry | undefined {
		return this.entries.get(id);
	}

	forget(id: string): void {
		this.entries.get(id)?.stop?.();
		this.entries.delete(id);
	}

	/** The agent edited files: a result no longer describes what is on disk. */
	edited(id: string): boolean {
		const entry = this.entries.get(id);
		if (entry?.result && !entry.stale) {
			entry.stale = true;
			return true;
		}
		return false;
	}

	/**
	 * Test First, while the agent's tests wait for approval: whether they were
	 * run, what failed (they should), and Approve Tests. Nothing here sends
	 * failures back, and approving is never refused.
	 */
	private testsView(entry: VerifyEntry | undefined): VerifyView {
		const approve = { id: 'approve' as const, label: vscode.l10n.t("Approve Tests"), tip: vscode.l10n.t("Keeps these tests as the ones the work must pass, and tells the agent to build. To change them first, ask the agent in its chat.") };
		const output = { id: 'output' as const, label: vscode.l10n.t("Show Output") };
		if (!entry?.config) {
			return {
				state: 'none', text: vscode.l10n.t("Test first: this repository names no checks, so the tests were not run"),
				detail: vscode.l10n.t("Name the commands in checks.commands of .gemini/geminicode-tools.json, or approve the tests as they are."), actions: [approve],
			};
		}
		const commands = entry.config.commands.join(' && ');
		if (entry.stop) {
			return { state: 'running', text: vscode.l10n.t("Running the new tests: {0}", commands), actions: [{ id: 'stop', label: vscode.l10n.t("Stop") }, output] };
		}
		const result = entry.result;
		if (!result || result.status === 'stopped') {
			return {
				state: 'none', text: vscode.l10n.t("Test first: the tests are not run yet: {0}", commands), ...entry.note ? { detail: entry.note } : {},
				actions: [{ id: 'run', label: vscode.l10n.t("Run Tests"), tip: vscode.l10n.t("Runs the repository's checks in the agent's folder. The new tests should fail: what they describe is not built.") }, approve],
			};
		}
		const tests = result.tests;
		const failing = result.status !== 'passed';
		const text = !failing
			? vscode.l10n.t("The checks pass with the new tests: nothing fails yet, so they do not describe the change")
			: tests?.failedCount
				? tests.failedCount === 1 ? vscode.l10n.t("1 test fails, as it should before anything is built") : vscode.l10n.t("{0} tests fail, as they should before anything is built", tests.failedCount)
				: vscode.l10n.t("The checks fail with the new tests, as they should (exit code {0})", failedRun(result)?.exitCode ?? -1);
		const details = [
			...entry.stale ? [vscode.l10n.t("This is an earlier version: the agent changed files since.")] : [],
			...tests?.failedCount ? [vscode.l10n.t("Failing: {0}.", names(tests.failed, tests.failedCount))] : [],
			...tests?.alreadyPass?.length ? [vscode.l10n.t("Already passing, so they do not describe the change: {0}.", names(tests.alreadyPass))] : [],
			...failing && !tests ? [vscode.l10n.t("Which tests failed is not known: only the exit code says so. Name the JUnit report in checks.report to see them.")] : [],
			...result.testFiles?.length ? [vscode.l10n.t("Test files: {0}.", names(result.testFiles))] : [vscode.l10n.t("It changed no test file.")],
			...result.outsideTests?.length ? [vscode.l10n.t("It also changed files that are not tests: {0}.", names(result.outsideTests))] : [],
			...entry.note ? [entry.note] : [],
		];
		return { state: failing ? 'none' : 'weakened', text, detail: details.join(' '), actions: [approve, { id: 'run', label: vscode.l10n.t("Run Again") }, output] };
	}

	/** The row the Changes panel shows, or undefined when the agent has no checks to run. `testFirst` is where an agent started with Test First stands. */
	view(id: string, testFirst?: TestFirstState): VerifyView | undefined {
		const entry = this.entries.get(id);
		if (testFirst?.stage === 'tests') {
			return this.testsView(entry);
		}
		if (!entry?.config) {
			return undefined;
		}
		const commands = entry.config.commands.join(' && ');
		const goal = {
			label: vscode.l10n.t("Keep going until checks pass"),
			tip: vscode.l10n.t("After each turn, runs the checks and sends their failures back to the agent, until they pass or the rounds in gemini.verify.maxRounds are spent."),
			on: !!entry.goal,
		};
		const output = { id: 'output' as const, label: vscode.l10n.t("Show Output") };
		if (entry.stop) {
			return { state: 'running', text: vscode.l10n.t("Running checks: {0}", commands), actions: [{ id: 'stop', label: vscode.l10n.t("Stop") }, output], goal };
		}
		const result = entry.result;
		if (!result || result.status === 'stopped') {
			return {
				state: 'none', text: vscode.l10n.t("Checks not run: {0}", commands), ...entry.note ? { detail: entry.note } : {},
				actions: [{ id: 'run', label: vscode.l10n.t("Run Checks"), tip: vscode.l10n.t("Runs the repository's checks in the agent's folder") }], goal,
			};
		}
		const seconds = runSeconds([...result.runs, ...result.originalRuns ?? []]);
		const failed = failedRun(result);
		const text = result.status === 'passed'
			// Under a second is not worth a number.
			? seconds ? vscode.l10n.t("Checks passed: {0} ({1} s)", commands, seconds) : vscode.l10n.t("Checks passed: {0}", commands)
			: result.status === 'weakened'
				? vscode.l10n.t("Passes with the agent's test changes, fails with the original tests")
				: vscode.l10n.t("Checks failed: {0} (exit code {1})", failed?.command ?? commands, failed?.exitCode ?? -1);
		const details = [
			...entry.stale ? [result.status === 'passed' ? vscode.l10n.t("Checks passed on an earlier version: the agent changed files since.") : vscode.l10n.t("This is an earlier version: the agent changed files since.")] : [],
			...result.status === 'weakened' ? [vscode.l10n.t("It changed: {0}", result.protectedChanged.join(', '))] : [],
			...result.accepted?.length ? [vscode.l10n.t("You accepted its changes to: {0}.", names(result.accepted))] : [],
			...result.plannedChanged?.length ? [vscode.l10n.t("It changed tests the plan you approved named: {0}.", names(result.plannedChanged))] : [],
			...result.status !== 'weakened' && result.approvedTouched?.length ? [vscode.l10n.t("It changed the approved tests: {0}.", names(result.approvedTouched))] : [],
			// Where the approved tests ran as approved, that pass is the one that counts.
			...testDetails(result.originalTests ?? result.tests, result.status !== 'passed'),
			...result.status === 'passed' && result.protectedChanged.length && result.originalRuns ? [vscode.l10n.t("Also passes with the original version of the {0} test files it changed.", result.protectedChanged.length)] : [],
			...result.overlaySkipped ? [vscode.l10n.t("Not run with the original tests: the copy could not be made ({0}).", result.overlaySkipped)] : [],
			...entry.note ? [entry.note] : [],
		];
		return {
			state: result.status, text, ...details.length ? { detail: details.join(' ') } : {},
			actions: [
				...result.status !== 'passed' ? [{ id: 'send' as const, label: vscode.l10n.t("Send Failures to Agent"), tip: vscode.l10n.t("Sends the failing command, its exit code and the end of its output to the agent") }] : [],
				...result.status === 'weakened' || result.accepted?.length || result.plannedChanged?.length ? testActions(result.status === 'weakened') : [],
				{ id: 'run', label: vscode.l10n.t("Run Again") }, output,
			],
			goal,
		};
	}
}
