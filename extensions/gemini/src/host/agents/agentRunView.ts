/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A Run's card in the Changes panel, drawn as the checks' card is. Everything
// on it comes from the agent's record (run.ts), so it is there after a
// restart. In dist/agentWork.js with what drives a Run (agentRun.ts): only a
// window that shows a Run's agent loads it. The step's name on the agent's
// row is agentRunLabel.ts, in the extension's own bundle.

import * as vscode from 'vscode';
import { findingLine, openFindings, sentFindings, type RunState, type RunStop } from '../../acp/run';
import type { VerifyView } from '../panelProtocol';
import { testActions } from './testActions';

function stopText(why: RunStop, weakened: boolean): string {
	switch (why) {
		case 'checks': return weakened
			? vscode.l10n.t("Run stopped: the checks pass only with the agent's changes to tests that were there before. Review them, and accept them if the task asks for them.")
			: vscode.l10n.t("Run stopped: the checks still fail");
		case 'limit': return vscode.l10n.t("Run stopped: the reader still finds faults after the last fix round");
		case 'unchanged': return vscode.l10n.t("Run stopped: the fix round changed no file");
		case 'reader': return vscode.l10n.t("Run stopped: the second reader could not read the changes");
		case 'unchecked': return vscode.l10n.t("Run stopped: the checks did not run");
	}
}

/** What the Run has to show, a line each: the checks, the reader, and what is left for the user. */
function evidence(run: RunState): string[] {
	const lines: string[] = [];
	// While the checks run again, the last result is of files that have changed since.
	const checks = run.step === 'verify' ? undefined : run.checks;
	if (checks) {
		const commands = checks.commands?.join(' && ') ?? '';
		const tests = checks.tests ? ` ${vscode.l10n.t("({0} tests passed, {1} failed)", checks.tests.passed, checks.tests.failed)}` : '';
		lines.push((checks.status === 'none'
			? vscode.l10n.t("Checks: this repository names none, so none ran.")
			: checks.status === 'passed'
				? vscode.l10n.t("Checks passed: {0}", commands)
				: checks.status === 'weakened'
					? vscode.l10n.t("Checks pass only with the agent's changes to the tests: {0}", commands)
					: vscode.l10n.t("Checks failed: {0}", commands)) + tests);
	}
	if (checks?.accepted) {
		lines.push(vscode.l10n.t("Test files whose changes you accepted: {0}", checks.accepted));
	}
	if (checks?.planned) {
		lines.push(vscode.l10n.t("Test files it changed that the plan you approved named: {0}", checks.planned));
	}
	if (checks?.named) {
		lines.push(vscode.l10n.t("Of the tests that failed when you approved them: {0} pass now, {1} do not.", checks.named.passed, checks.named.failed));
	}
	const readings = run.readings?.length ?? 0;
	const files = run.readings?.at(-1)?.files;
	if (files !== undefined) {
		lines.push(vscode.l10n.t("Files changed: {0}", files));
	}
	if (readings) {
		const open = openFindings(run);
		lines.push(vscode.l10n.t("Second reader. Readings: {0}. Findings sent to the agent to fix: {1}. Left for you: {2}.", readings, sentFindings(run), open.length));
		lines.push(...open.slice(0, 8).map(finding => `- ${findingLine(finding)}`));
		if (open.length > 8) {
			lines.push(vscode.l10n.t("- and {0} more", open.length - 8));
		}
	}
	if (run.changedSince) {
		lines.push(vscode.l10n.t("The agent's files changed after this: run it again to check them."));
	}
	return lines;
}

/** The Run's card: its step while it goes, and what it has to show once it ended. */
export function runView(run: RunState, readerWaits = false): VerifyView {
	const end = { id: 'end' as const, label: vscode.l10n.t("End Run"), tip: vscode.l10n.t("Takes this card away and stops the steps that follow. The agent, its chat and its work stay.") };
	const findings = openFindings(run).length ? [{ id: 'findings' as const, label: vscode.l10n.t("Open Findings"), tip: vscode.l10n.t("The second reader's review of these changes; a new one when the last was closed") }] : [];
	const detail = evidence(run).join('\n');
	const more = detail ? { detail } : {};
	switch (run.step) {
		case 'plan':
			return { state: 'none', text: vscode.l10n.t("Run: approve the plan in the chat, and the agent builds. The checks and a second reader follow by themselves."), ...more, actions: [end] };
		case 'tests':
			return { state: 'none', text: vscode.l10n.t("Run: approve the tests below, and the agent builds. The checks and a second reader follow by themselves."), ...more, actions: [end] };
		case 'implement':
			return { state: 'none', text: vscode.l10n.t("Run: the agent builds. The checks run when its turn ends."), ...more, actions: [end] };
		case 'fix':
			return { state: 'running', text: vscode.l10n.t("Run: the agent fixes what the second reader found (round {0}).", run.rounds), ...more, actions: [end] };
		case 'verify':
		case 'review': {
			const again = { id: 'resume' as const, label: vscode.l10n.t("Start This Step Again"), tip: vscode.l10n.t("For a step that was cut off, by a restart or a closed chat") };
			return { state: run.step === 'review' && readerWaits ? 'none' : 'running', text: run.step === 'verify' ? vscode.l10n.t("Run: checking the agent's work.")
					: readerWaits ? vscode.l10n.t("Run: the second agent waits for your permission. Open its row, under this agent in the Agents pane, to answer.")
						: vscode.l10n.t("Run: a second agent reads the changes, in Plan mode."), ...more, actions: [again, end] };
		}
		case 'ready':
			return {
				state: 'passed', text: vscode.l10n.t("Run ready: checked and read by a second agent."), ...more,
				actions: [...findings, { id: 'resume', label: vscode.l10n.t("Run Again"), tip: vscode.l10n.t("The checks and the second reader again, on the files as they are now") }, end],
			};
		case 'stopped':
			return {
				state: 'failed', text: run.stopped ? stopText(run.stopped.why, run.checks?.status === 'weakened') : vscode.l10n.t("Run stopped"), ...more,
				actions: [...run.stopped?.why === 'checks' && run.checks?.status === 'weakened' ? testActions(true) : [], { id: 'resume', label: vscode.l10n.t("Resume"), tip: vscode.l10n.t("From the checks, with the fix rounds anew") }, ...findings, end],
			};
	}
}
