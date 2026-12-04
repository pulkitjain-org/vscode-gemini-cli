/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A Run: one agent taken from a ticket to a branch that has been checked,
// read by a second agent and fixed, with the evidence kept. This is the
// contract: the steps, what moves a Run from one to the next, where it stops,
// and what it keeps to show for itself. The agent's record carries the state
// (`AgentRecord.run`), so a Run is as durable as its agent. Editor-free, and
// free of I/O: agentRun.ts does what the decisions here say.
//
// The gates are the user's: the plan (Approve Plan) and, with Test First, the
// tests (Approve Tests). After them a Run goes on by itself: the repository's
// checks after each turn, with their failures sent back (Verify's own
// rounds), then a second reader, then a fix round for what it found, and the
// checks and the reader again. It stops where it needs someone: checks that
// still fail, the round limit, a round that changed nothing, a reader that
// could not read. Nothing here refuses anything: Preview, Take and Open Merge
// Request work whatever a Run says.

export type RunStep = 'plan' | 'tests' | 'implement' | 'verify' | 'review' | 'fix' | 'ready' | 'stopped';

/** Why a Run stopped short of ready. */
export type RunStop =
	/** The checks still fail after Verify's rounds, or pass only with the agent's changes to the tests. */
	| 'checks'
	/** The reader still finds faults after the last fix round allowed. */
	| 'limit'
	/** A fix round changed no file. */
	| 'unchanged'
	/** The reader could not start, or its reply could not be read. */
	| 'reader'
	/** The checks could not run, or were not allowed to. */
	| 'unchecked';

/** A reader's finding, as a Run keeps it: enough to name it on the card. */
export interface RunFinding {
	readonly kind: string;
	readonly title: string;
	readonly file?: string;
	readonly line?: number;
}

/** The repository's checks as a Run last saw them. `none`: the repository names no checks. */
export interface RunChecks {
	readonly status: 'passed' | 'failed' | 'weakened' | 'none';
	/** The git tree they ran on. */
	readonly tree?: string;
	readonly commands?: readonly string[];
	/** From the repository's test report, when it names one. */
	readonly tests?: { readonly passed: number; readonly failed: number };
	/** Test First: of the tests that failed when they were approved, how many pass now and how many still fail or are in no report. */
	readonly named?: { readonly passed: number; readonly failed: number };
	/** How many test files that were there before were changed with the user's word: accepted as changed, or named by the plan the user approved. */
	readonly accepted?: number;
	readonly planned?: number;
}

/** One pass of the second reader. */
export interface RunReading {
	/** The git tree it read. */
	readonly tree?: string;
	/** How many files the agent had changed when it read. */
	readonly files?: number;
	/** Findings sent to the agent to fix: bugs and should-fixes the reader's quoted code was found for. */
	readonly sent: number;
	/** Findings left for the user: questions, and faults whose quoted code is not in the file. Nits are not kept. */
	readonly open: readonly RunFinding[];
}

export interface RunState {
	/** The ticket the Run is for. */
	readonly key?: string;
	readonly step: RunStep;
	/** The step it stopped at, and why. */
	readonly stopped?: { readonly at: RunStep; readonly why: RunStop };
	/** Fix rounds started for the reader's findings. */
	readonly rounds: number;
	readonly checks?: RunChecks;
	/** The reader's passes, oldest first. */
	readonly readings?: readonly RunReading[];
	/** The findings the last reading would have sent, had a round been left: they are open too. */
	readonly unsent?: readonly RunFinding[];
	/** The agent's files changed after the Run ended: what it shows is of an earlier version. */
	readonly changedSince?: boolean;
}

export const runSteps: readonly RunStep[] = ['plan', 'tests', 'implement', 'verify', 'review', 'fix', 'ready', 'stopped'];
const runStops: readonly RunStop[] = ['checks', 'limit', 'unchanged', 'reader', 'unchecked'];

/** A Run as it starts: at the plan, or at the tests with Test First. */
export function newRun(key: string | undefined, testFirst: boolean): RunState {
	return { ...key ? { key } : {}, step: testFirst ? 'tests' : 'plan', rounds: 0 };
}

/** Whether the Run is still going: neither ready nor stopped. */
export function runActive(run: RunState | undefined): boolean {
	return !!run && run.step !== 'ready' && run.step !== 'stopped';
}

/** What happened, as agentRun.ts reports it. */
export type RunEvent =
	/** A turn of the agent ended. `plan`: the chat is in Plan mode. `edited`: the turn changed files. */
	| { readonly type: 'turn'; readonly edited: boolean; readonly plan: boolean }
	/** Approve Tests. */
	| { readonly type: 'testsApproved' }
	/** The checks settled: passed, or failed for good (Verify's rounds are spent or changed nothing), or could not run. */
	| { readonly type: 'checks'; readonly checks: RunChecks | undefined }
	/** The reader read the changes; undefined when it could not. `sendable`: what a fix round would be sent. */
	| { readonly type: 'reading'; readonly reading: { readonly tree?: string; readonly files?: number; readonly sendable: readonly RunFinding[]; readonly open: readonly RunFinding[] } | undefined }
	/** Resume, or Run Again: from the checks, with the rounds anew. */
	| { readonly type: 'resume' };

/** What agentRun.ts does next. */
export type RunAction =
	/** Nothing: the Run waits for a turn, a gate or the checks. */
	| 'wait'
	/** Run the repository's checks on the agent's work, with their failures sent back; after a turn that changed nothing, Verify says what stands. */
	| 'check'
	/** Have a second reader read the changes. */
	| 'read'
	/** Start a fix round: a new session that is sent the reading's findings. */
	| 'fix'
	/** Tell the user the Run is ready, or where it stopped. */
	| 'tell';

function stop(run: RunState, why: RunStop): RunState {
	return { ...run, step: 'stopped', stopped: { at: run.step, why } };
}

/**
 * The Run after `event`, and what to do about it. `maxRounds` is Verify's
 * limit (`gemini.verify.maxRounds`), which bounds the fix rounds for the
 * reader's findings as it bounds the rounds for failed checks.
 */
export function advance(run: RunState, event: RunEvent, maxRounds: number): { readonly run: RunState; readonly action: RunAction } {
	const wait = { run, action: 'wait' as const };
	switch (event.type) {
		case 'turn':
			switch (run.step) {
				case 'plan':
					// Still in Plan mode: the plan waits for Approve Plan. Out of it, the turn that just ended built.
					return event.plan || !event.edited ? wait : { run: { ...run, step: 'verify' }, action: 'check' };
				case 'implement':
					// A turn that changed nothing asked something, or answered: the Run waits for the one that builds.
					return event.edited ? { run: { ...run, step: 'verify' }, action: 'check' } : wait;
				case 'fix':
					return event.edited ? { run: { ...run, step: 'verify' }, action: 'check' } : { run: stop(run, 'unchanged'), action: 'tell' };
				case 'verify':
					// A turn Verify itself asked for (its failures, sent back) ended: the checks decide, and stop when it changed nothing.
					return { run, action: 'check' };
				default:
					return wait;
			}
		case 'testsApproved':
			return run.step === 'tests' ? { run: { ...run, step: 'implement' }, action: 'wait' } : wait;
		case 'checks': {
			if (run.step !== 'verify') {
				return wait;
			}
			const checks = event.checks;
			if (!checks) {
				return { run: stop(run, 'unchecked'), action: 'tell' };
			}
			const next = { ...run, checks };
			return checks.status === 'passed' || checks.status === 'none'
				? { run: { ...next, step: 'review' }, action: 'read' }
				: { run: stop(next, 'checks'), action: 'tell' };
		}
		case 'reading': {
			if (run.step !== 'review') {
				return wait;
			}
			const reading = event.reading;
			if (!reading) {
				return { run: stop(run, 'reader'), action: 'tell' };
			}
			const readings = (sent: number) => [...run.readings ?? [], { ...reading.tree ? { tree: reading.tree } : {}, ...reading.files !== undefined ? { files: reading.files } : {}, sent, open: reading.open }];
			if (!reading.sendable.length) {
				return { run: { ...run, step: 'ready', readings: readings(0) }, action: 'tell' };
			}
			if (run.rounds >= maxRounds) {
				return { run: { ...stop(run, 'limit'), readings: readings(0), unsent: reading.sendable }, action: 'tell' };
			}
			return { run: { ...run, step: 'fix', rounds: run.rounds + 1, readings: readings(reading.sendable.length) }, action: 'fix' };
		}
		case 'resume': {
			if (run.step === 'plan' || run.step === 'tests' || run.step === 'implement' || run.step === 'fix') {
				return wait;
			}
			const { stopped: _stopped, unsent: _unsent, changedSince: _changedSince, ...rest } = run;
			// Stopped for the checks or at the reader: from the checks. The rounds start over: the user asked.
			return { run: { ...rest, step: 'verify', rounds: 0 }, action: 'check' };
		}
	}
}

/** The findings still open when the Run ended: the last reading's, and the ones no round was left for. */
export function openFindings(run: RunState): readonly RunFinding[] {
	return [...run.unsent ?? [], ...run.readings?.at(-1)?.open ?? []];
}

/** How many findings the fix rounds were sent, over all readings. */
export function sentFindings(run: RunState): number {
	return (run.readings ?? []).reduce((sum, reading) => sum + reading.sent, 0);
}

/**
 * A Run that ended, in a line for a project's coordinator: what was checked and what is left, in place of the thread's own word
 * for its work. English, as everything a model reads is.
 */
export function runReport(run: RunState): string {
	const checks = run.checks;
	const checked = !checks ? 'The checks did not run.'
		: checks.status === 'none' ? 'The repository names no checks, so none ran.'
			: checks.status === 'passed' ? `Checks passed (${checks.commands?.join(' && ') ?? 'the repository\'s'}).`
				: checks.status === 'weakened' ? 'The checks pass only with the thread\'s own changes to the tests.'
					: `Checks failed (${checks.commands?.join(' && ') ?? 'the repository\'s'}).`;
	const count = (n: number) => `${n} test ${n === 1 ? 'file' : 'files'} that ${n === 1 ? 'was' : 'were'} there before`;
	const tests = `${checks?.accepted ? ` The user accepted its changes to ${count(checks.accepted)}.` : ''}${checks?.planned ? ` It changed ${count(checks.planned)}, as the plan the user approved said it would.` : ''}`;
	const open = openFindings(run);
	const sent = sentFindings(run);
	const read = run.readings?.length
		? ` A second agent read the changes ${run.readings.length === 1 ? 'once' : `${run.readings.length} times`}: ${sent ? `${sent} ${sent === 1 ? 'finding was' : 'findings were'} sent back and fixed` : 'it sent nothing back to fix'}${open.length ? `, and ${open.length} ${open.length === 1 ? 'is' : 'are'} left for the user: ${open.slice(0, 5).map(findingLine).join('; ')}` : sent ? ', none are left' : ''}.`
		: '';
	const why: Readonly<Record<RunStop, string>> = {
		checks: run.checks?.status === 'weakened' ? 'the checks pass only with changes to tests that were there before, which are the user\'s to accept' : 'the checks still fail', limit: 'the second reader still finds faults after the last fix round allowed', unchanged: 'the last fix round changed no file',
		reader: 'the second reader could not read the changes', unchecked: 'the checks could not run',
	};
	return run.step === 'ready'
		? `Run ready. ${checked}${tests}${read}`
		: `Run stopped and needs the user: ${run.stopped ? why[run.stopped.why] : 'it did not finish'}. ${checked}${tests}${read}`;
}

/** A finding in a line: "Bug: title (file:12)". */
export function findingLine(finding: RunFinding): string {
	const names: Readonly<Record<string, string>> = { bug: 'Bug', shouldFix: 'Should fix', question: 'Question' };
	const where = finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : '';
	return `${names[finding.kind] ?? 'Comment'}: ${finding.title.replace(/\s+/g, ' ').trim()}${where}`;
}

/**
 * Splits a reading's findings into what a fix round is sent and what stays
 * for the user. Sent: bugs and should-fixes the review ticked, which it does
 * when the code the reader quoted is in the file. Open: questions, and
 * faults it could not check. Nits are dropped: a Run does not polish.
 */
export function sortFindings<T extends { readonly kind?: string; readonly checked: boolean; readonly title?: string; readonly comment: string; readonly file?: string; readonly line?: number }>(findings: readonly T[]): { readonly send: readonly T[]; readonly sendable: readonly RunFinding[]; readonly open: readonly RunFinding[] } {
	const fault = (f: T) => f.kind === 'bug' || f.kind === 'shouldFix';
	const kept = (f: T): RunFinding => ({
		kind: f.kind ?? 'comment', title: (f.title || f.comment).replace(/\s+/g, ' ').trim().slice(0, 120),
		...f.file ? { file: f.file } : {}, ...f.line ? { line: f.line } : {},
	});
	const send = findings.filter(f => fault(f) && f.checked);
	return { send, sendable: send.map(kept), open: findings.filter(f => f.kind !== 'nit' && !(fault(f) && f.checked)).map(kept) };
}

/**
 * Whether a ticket says what done looks like, read from its description:
 * acceptance criteria under a heading of that name, Given/When/Then steps,
 * or a checklist. A Run on a ticket without them has nothing to be checked
 * against, so the start asks first.
 */
export function ticketReadiness(description: string): { readonly ready: boolean; readonly found?: 'criteria' | 'scenarios' | 'checklist' } {
	const text = description ?? '';
	if (/acceptance\s+criteri|definition\s+of\s+done|\bAC\s*[:\d]/i.test(text)) {
		return { ready: true, found: 'criteria' };
	}
	if (/\bgiven\b[\s\S]{0,400}\bwhen\b[\s\S]{0,400}\bthen\b/i.test(text)) {
		return { ready: true, found: 'scenarios' };
	}
	if ((text.match(/^\s*(?:[-*]\s*\[[ xX]\]|\(\/\)|\(x\))/gm) ?? []).length >= 2) {
		return { ready: true, found: 'checklist' };
	}
	return { ready: false };
}

function isFinding(value: unknown): value is RunFinding {
	const f = value as RunFinding;
	return !!f && typeof f === 'object' && typeof f.kind === 'string' && typeof f.title === 'string'
		&& (f.file === undefined || typeof f.file === 'string') && (f.line === undefined || typeof f.line === 'number');
}

/** Whether `value`, read from the agents' file, is a Run's state. */
export function isRunState(value: unknown): value is RunState {
	const run = value as RunState;
	return !!run && typeof run === 'object'
		&& runSteps.includes(run.step)
		&& typeof run.rounds === 'number'
		&& (run.key === undefined || typeof run.key === 'string')
		&& (run.stopped === undefined || (runSteps.includes(run.stopped.at) && runStops.includes(run.stopped.why)))
		&& (run.checks === undefined || ['passed', 'failed', 'weakened', 'none'].includes(run.checks.status))
		&& (run.readings === undefined || (Array.isArray(run.readings) && run.readings.every(r => typeof r.sent === 'number' && Array.isArray(r.open) && r.open.every(isFinding))))
		&& (run.unsent === undefined || (Array.isArray(run.unsent) && run.unsent.every(isFinding)));
}
