/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { advance, findingLine, isRunState, newRun, openFindings, runActive, sentFindings, sortFindings, ticketReadiness, type RunEvent, type RunFinding, type RunState, runReport } from '../../src/acp/run';

const bug: RunFinding = { kind: 'bug', title: 'Leaks the timer', file: 'src/a.ts', line: 12 };
const question: RunFinding = { kind: 'question', title: 'Is the limit per user?' };

/** The Run after each event in turn, as `step action` lines, and where it ended. */
function play(run: RunState, events: readonly RunEvent[], maxRounds = 2): { readonly trail: string[]; readonly run: RunState } {
	const trail: string[] = [];
	for (const event of events) {
		const next = advance(run, event, maxRounds);
		run = next.run;
		trail.push(`${run.step} ${next.action}`);
	}
	return { trail, run };
}

const built: RunEvent = { type: 'turn', edited: true, plan: false };
const passed: RunEvent = { type: 'checks', checks: { status: 'passed', tree: 't1', commands: ['npm test'] } };
const reading = (sendable: readonly RunFinding[], open: readonly RunFinding[] = []): RunEvent => ({ type: 'reading', reading: { tree: 't1', sendable, open } });

describe('a Run', () => {
	it('waits at the plan, then checks, reads, fixes, checks and reads again, and is ready', () => {
		const { trail, run } = play(newRun('ACME-1', false), [
			{ type: 'turn', edited: false, plan: true },
			built, passed, reading([bug], [question]),
			built, passed, reading([], [question]),
		]);
		expect({ trail, run }).toEqual({
			trail: ['plan wait', 'verify check', 'review read', 'fix fix', 'verify check', 'review read', 'ready tell'],
			run: {
				key: 'ACME-1', step: 'ready', rounds: 1, checks: { status: 'passed', tree: 't1', commands: ['npm test'] },
				readings: [{ tree: 't1', sent: 1, open: [question] }, { tree: 't1', sent: 0, open: [question] }],
			},
		});
		expect({ open: openFindings(run), sent: sentFindings(run), active: runActive(run) }).toEqual({ open: [question], sent: 1, active: false });
	});

	it('waits at the tests with Test First until they are approved, and for a turn that builds', () => {
		expect(play(newRun('ACME-1', true), [
			{ type: 'turn', edited: true, plan: false },
			{ type: 'testsApproved' },
			{ type: 'turn', edited: false, plan: false },
			built,
		]).trail).toEqual(['tests wait', 'implement wait', 'implement wait', 'verify check']);
	});

	it('goes to the reader when the repository names no checks', () => {
		expect(play({ step: 'implement', rounds: 0 }, [built, { type: 'checks', checks: { status: 'none' } }]).trail).toEqual(['verify check', 'review read']);
	});

	it('stops where it needs someone, and says at which step', () => {
		const at = (run: RunState, events: readonly RunEvent[], maxRounds = 2) => {
			const end = play(run, events, maxRounds).run;
			return `${end.step} ${end.stopped?.at} ${end.stopped?.why}`;
		};
		const verify: RunState = { step: 'verify', rounds: 0 };
		const review: RunState = { step: 'review', rounds: 0 };
		expect({
			checksFail: at(verify, [{ type: 'checks', checks: { status: 'failed', tree: 't1' } }]),
			weakened: at(verify, [{ type: 'checks', checks: { status: 'weakened', tree: 't1' } }]),
			couldNotRun: at(verify, [{ type: 'checks', checks: undefined }]),
			noReader: at(review, [{ type: 'reading', reading: undefined }]),
			fixChangedNothing: at({ step: 'fix', rounds: 1 }, [{ type: 'turn', edited: false, plan: false }]),
			outOfRounds: at({ step: 'review', rounds: 2 }, [reading([bug])]),
			noRoundsAllowed: at(review, [reading([bug])], 0),
		}).toEqual({
			checksFail: 'stopped verify checks',
			weakened: 'stopped verify checks',
			couldNotRun: 'stopped verify unchecked',
			noReader: 'stopped review reader',
			fixChangedNothing: 'stopped fix unchanged',
			outOfRounds: 'stopped review limit',
			noRoundsAllowed: 'stopped review limit',
		});
		const limit = play({ step: 'review', rounds: 2 }, [reading([bug], [question])]).run;
		expect(openFindings(limit)).toEqual([bug, question]);
	});

	it('resumes from the checks with its rounds anew, and not while a turn or a gate is what it waits for', () => {
		const stopped: RunState = { step: 'stopped', stopped: { at: 'review', why: 'limit' }, rounds: 2, unsent: [bug], changedSince: true, readings: [{ sent: 0, open: [] }] };
		expect({
			stopped: advance(stopped, { type: 'resume' }, 2),
			ready: advance({ step: 'ready', rounds: 1 }, { type: 'resume' }, 2).action,
			plan: advance(newRun(undefined, false), { type: 'resume' }, 2).action,
			fix: advance({ step: 'fix', rounds: 1 }, { type: 'resume' }, 2).action,
		}).toEqual({
			stopped: { run: { step: 'verify', rounds: 0, readings: [{ sent: 0, open: [] }] }, action: 'check' },
			ready: 'check', plan: 'wait', fix: 'wait',
		});
	});

	it('ignores what does not belong to its step', () => {
		const ready: RunState = { step: 'ready', rounds: 0 };
		expect([built, passed, reading([bug]), { type: 'testsApproved' } as RunEvent].map(event => advance(ready, event, 2))).toEqual(Array(4).fill({ run: ready, action: 'wait' }));
	});
});

describe('a reading\'s findings', () => {
	it('sends the faults the review could check, keeps questions and unchecked faults open, and drops nits', () => {
		const findings = [
			{ kind: 'bug', checked: true, title: 'Leaks the timer', comment: 'x', file: 'src/a.ts', line: 12 },
			{ kind: 'shouldFix', checked: true, comment: 'No  test\nfor the empty list' },
			{ kind: 'bug', checked: false, title: 'Off by one', comment: 'x', file: 'src/b.ts' },
			{ kind: 'question', checked: true, title: 'Is the limit per user?', comment: 'x' },
			{ kind: 'nit', checked: false, title: 'Name', comment: 'x' },
		];
		const sorted = sortFindings(findings);
		expect({ send: sorted.send.length, sendable: sorted.sendable, open: sorted.open, lines: [...sorted.sendable, ...sorted.open].map(findingLine) }).toEqual({
			send: 2,
			sendable: [bug, { kind: 'shouldFix', title: 'No test for the empty list' }],
			open: [{ kind: 'bug', title: 'Off by one', file: 'src/b.ts' }, question],
			lines: ['Bug: Leaks the timer (src/a.ts:12)', 'Should fix: No test for the empty list', 'Bug: Off by one (src/b.ts)', 'Question: Is the limit per user?'],
		});
	});
});

describe('a Run\'s report for a coordinator', () => {
	it('says what was sent back in plain words, and why weakened tests stop it', () => {
		const passed = { status: 'passed' as const, commands: ['npm test'] };
		expect([
			runReport({ step: 'ready', rounds: 0, checks: passed, readings: [{ sent: 0, open: [] }] }),
			runReport({ step: 'ready', rounds: 1, checks: passed, readings: [{ sent: 1, open: [] }, { sent: 0, open: [] }] }),
			runReport({ step: 'stopped', rounds: 0, stopped: { at: 'verify', why: 'checks' }, checks: { status: 'weakened', commands: ['npm test'] } }),
		]).toEqual([
			'Run ready. Checks passed (npm test). A second agent read the changes once: it sent nothing back to fix.',
			'Run ready. Checks passed (npm test). A second agent read the changes 2 times: 1 finding was sent back and fixed, none are left.',
			'Run stopped and needs the user: the checks pass only with changes to tests that were there before, which are the user\'s to accept. The checks pass only with the thread\'s own changes to the tests.',
		]);
	});

	it('says which test changes had the user\'s word', () => {
		expect(runReport({ step: 'ready', rounds: 0, checks: { status: 'passed', commands: ['npm test'], accepted: 1, planned: 2 }, readings: [{ sent: 0, open: [] }] })).toBe(
			'Run ready. Checks passed (npm test). The user accepted its changes to 1 test file that was there before. It changed 2 test files that were there before, as the plan the user approved said it would. A second agent read the changes once: it sent nothing back to fix.');
	});
});

describe('ticketReadiness', () => {
	it('finds acceptance criteria, scenarios or a checklist, and says when a ticket has none', () => {
		expect([
			'h3. Acceptance Criteria\n* The total updates',
			'Given a cart\nWhen I add a gift message\nThen it is saved',
			'- [ ] saves\n- [x] loads',
			'Make checkout better.',
			'',
		].map(text => ticketReadiness(text))).toEqual([
			{ ready: true, found: 'criteria' }, { ready: true, found: 'scenarios' }, { ready: true, found: 'checklist' }, { ready: false }, { ready: false },
		]);
	});
});

describe('isRunState', () => {
	it('accepts a Run as it is saved and refuses anything else', () => {
		const end = play(newRun('ACME-1', false), [built, passed, reading([bug], [question])]).run;
		expect([
			isRunState(end), isRunState(newRun(undefined, true)), isRunState({ step: 'stopped', rounds: 2, stopped: { at: 'review', why: 'limit' }, unsent: [bug] }),
			isRunState({ step: 'later', rounds: 0 }), isRunState({ step: 'plan' }), isRunState({ step: 'stopped', rounds: 0, stopped: { at: 'plan', why: 'bored' } }),
			isRunState({ step: 'ready', rounds: 0, readings: [{ sent: 1, open: [{ kind: 'bug' }] }] }), isRunState(undefined),
		]).toEqual([true, true, true, false, false, false, false, false]);
	});
});
