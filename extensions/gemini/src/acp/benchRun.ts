/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A benchmark task taken as a Run (gemini/bench/README.md, a variant with
// `run`): run.ts decides each step, as it does for an agent in the app, and
// this does what it says with the task's own check in place of the
// repository's checks, a Plan mode session as the second reader, and a new
// session for each fix round. scripts/bench-run.mts hands `benchRunSteps` to
// benchmark.ts, which imports only its types: the reader's prompt and the
// Run's rules stay out of the bundle the benchmark's ACP client is in.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { BenchRun } from './benchmark';
import { evidenceLine } from './reviewDraft';
import { advance, findingLine, openFindings, runReport, sentFindings, sortFindings, type RunEvent, type RunState } from './run';
import { handoffNote } from './runPhase';
import { findingsForAgent, localReviewPrompt, parseReviewFindings, type ReviewFinding } from './teamFlowLogic';
import { failurePrompt, type CheckRun } from './verify';
import { snapshotTree } from './worktreeApply';

const run = promisify(execFile);

/** The task, where its clone is, and the run's limits. */
export interface BenchRunTask {
	readonly key: string;
	readonly prompt: string;
	readonly baseSha: string;
	readonly repo: string;
	/** Bounds the check's rounds and the fix rounds, as `gemini.verify.maxRounds` does. */
	readonly maxRounds: number;
	readonly signal?: AbortSignal;
	readonly log?: (line: string) => void;
}

/** What a task's Run asks of the benchmark: each turn resolves with what the agent said. */
export interface BenchRunSessions {
	/** A turn in the session that is building. */
	prompt(text: string): Promise<string>;
	/** A turn in a new session in Plan mode: the reader's. */
	read(text: string): Promise<string>;
	/** A turn in a new session that builds from here on: a fix round's. */
	fix(text: string): Promise<string>;
	/** Runs the task's check; undefined for a task that has none. */
	readonly check: (() => Promise<CheckRun>) | undefined;
	/** The Run as it stands, so a task that fails midway still says how far it got. */
	state(run: BenchRun): void;
}

export type BenchRunSteps = (task: BenchRunTask, sessions: BenchRunSessions) => Promise<void>;

/** The files changed in the clone, as a reader is told them. */
async function changedIn(repo: string): Promise<{ path: string; added?: boolean; deleted?: boolean }[]> {
	const status = await run('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all']).then(r => r.stdout, () => '');
	return status.split('\n').filter(Boolean).map(line => {
		const how = line.slice(0, 2);
		const file = line.slice(3).trim().replace(/^.* -> /, '').replace(/^"|"$/g, '');
		return { path: file, ...how === '??' || how.includes('A') ? { added: true } : {}, ...how.includes('D') ? { deleted: true } : {} };
	});
}

/** Whether the code a finding quotes is in the file it names, as the app checks a second reader's findings. */
async function quoted(repo: string, finding: ReviewFinding): Promise<boolean> {
	if (!finding.file || !finding.evidence) {
		return false;
	}
	const lines = await fs.readFile(path.join(repo, finding.file), 'utf8').then(text => text.split('\n'), () => undefined);
	return !!evidenceLine(lines, finding.evidence, finding.line);
}

/** A Run in the few numbers a results file keeps of it. */
function summed(state: RunState, raised: readonly string[]): BenchRun {
	return { ...raised.length ? { findings: raised } : {}, step: state.step, ...state.stopped ? { stopped: state.stopped.why } : {}, rounds: state.rounds, readings: state.readings?.length ?? 0, sent: sentFindings(state), open: openFindings(state).length };
}

/** Takes `task` as a Run from its first prompt to ready, or to where it stops. */
export const benchRunSteps: BenchRunSteps = async (task, sessions) => {
	const { repo, maxRounds } = task;
	let state: RunState = { step: 'implement', rounds: 0 };
	const raised: string[] = [];
	sessions.state(summed(state, raised));
	const before = await snapshotTree(repo);
	await sessions.prompt(task.prompt);
	let event: RunEvent = { type: 'turn', edited: await snapshotTree(repo) !== before, plan: false };
	let toFix: readonly ReviewFinding[] = [];
	while (!task.signal?.aborted) {
		const next = advance(state, event, maxRounds);
		state = next.run;
		sessions.state(summed(state, raised));
		if (next.action === 'check') {
			let status: 'passed' | 'failed' | 'none' = 'none';
			// Verify's rounds: the failure goes back until the check passes, the rounds are spent, or a round changes nothing.
			let command: string | undefined;
			for (let round = 0; sessions.check && !task.signal?.aborted; round++) {
				const check = await sessions.check();
				command = check.command;
				status = check.exitCode === 0 ? 'passed' : 'failed';
				if (status === 'passed' || round >= maxRounds) {
					break;
				}
				task.log?.(`${task.key}: the check failed (exit code ${check.exitCode}); round ${round + 1}`);
				const tree = await snapshotTree(repo);
				await sessions.prompt(failurePrompt({ status: 'failed', tree: '', at: 0, runs: [check], protectedChanged: [] }, repo) ?? '');
				if (await snapshotTree(repo) === tree) {
					break;
				}
			}
			event = { type: 'checks', checks: { status, ...command ? { commands: [command] } : {} } };
		} else if (next.action === 'read') {
			const files = await changedIn(repo);
			const [title] = task.prompt.split('\n');
			const findings = parseReviewFindings(await sessions.read(localReviewPrompt({ agent: task.key, goal: title, base: task.baseSha, files })));
			if (!findings) {
				event = { type: 'reading', reading: undefined };
				continue;
			}
			const sorted = sortFindings(await Promise.all(findings.map(async finding => ({ ...finding, checked: await quoted(repo, finding) }))));
			toFix = sorted.send;
			const reading = (state.readings?.length ?? 0) + 1;
			raised.push(...sorted.sendable.map(finding => `${reading} sent: ${findingLine(finding)}`), ...sorted.open.map(finding => `${reading} open: ${findingLine(finding)}`));
			task.log?.(`${task.key}: the reader raised ${findings.length} finding${findings.length === 1 ? '' : 's'}, ${sorted.send.length} to fix`);
			event = { type: 'reading', reading: { files: files.length, sendable: sorted.sendable, open: sorted.open } };
		} else if (next.action === 'fix') {
			const tree = await snapshotTree(repo);
			const handoff = handoffNote({
				phase: 'fix', ticket: { key: task.key }, changed: (await changedIn(repo)).map(file => file.path),
				...state.checks && state.checks.status !== 'none' ? { checks: `${state.checks.commands?.join(' && ') ?? 'The checks'}: ${state.checks.status}.` } : {},
			});
			await sessions.fix(`${handoff}\n\n${findingsForAgent(toFix)}`);
			event = { type: 'turn', edited: await snapshotTree(repo) !== tree, plan: false };
		} else {
			break;
		}
	}
	task.log?.(`${task.key}: ${runReport(state)}`);
};
