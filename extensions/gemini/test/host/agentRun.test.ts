/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import { newRun, type RunState } from '../../src/acp/run';
import type { VerifyResult } from '../../src/acp/verify';
import { AgentRun, type AgentRunHost, type RunReadingHost } from '../../src/host/agents/agentRun';
import { runLabel } from '../../src/host/agents/agentRunLabel';
import { runView } from '../../src/host/agents/agentRunView';
import { tempRepo } from '../helpers';

const result = (status: VerifyResult['status']): VerifyResult => ({ status, tree: 't1', at: 0, runs: [], protectedChanged: [] });
const finding = (kind: string, title: string, checked = true) => ({ kind, title, checked, comment: `${title}, in full`, file: 'src/a.ts', line: 3 });

/** A Run for one agent, "a", with what it did, in order. `readings`: what the reader finds, pass by pass. */
function setUp(run: RunState, options: { checks?: boolean; readings?: (RunReadingHost['findings'] | 'unread' | undefined)[]; chat?: boolean; maxRounds?: number; folder?: string } = {}) {
	const did: string[] = [];
	const reports: string[] = [];
	const readings = [...options.readings ?? []];
	const state: { run: RunState | undefined } = { run };
	const host: AgentRunHost = {
		run: () => state.run,
		setRun: (_id, next) => { state.run = next; },
		title: () => 'ACME-1 Gift message',
		place: () => options.folder ? { folder: options.folder, title: 'ACME-1 Gift message' } : undefined,
		maxRounds: () => options.maxRounds ?? 2,
		check: async (_id, edited) => { did.push(`check${edited ? '' : ' (nothing edited)'}`); return options.checks ?? true; },
		commands: () => ['npm test'],
		read: async () => {
			did.push('read');
			const found = readings.shift();
			return found === undefined ? undefined : { tree: 't1', read: found !== 'unread', findings: found === 'unread' ? [] : found, end: async () => { did.push('review ended'); } };
		},
		endReading: async () => { did.push('reading ended'); },
		showFindings: async () => { did.push('findings shown'); },
		changedFiles: () => ['src/a.ts'],
		nextStep: async (_id, phase, _notice, handoff, text) => {
			did.push(`${phase}: ${text.split('\n').filter(line => /^\d+\./.test(line)).length} findings, handoff names ${handoff.includes('src/a.ts') ? 'the changed files' : 'nothing'}`);
			return options.chat ?? true;
		},
		planMode: () => false,
		open: () => { did.push('opened'); },
		report: (_id, text) => { reports.push(text); },
		changed: () => undefined,
		log: message => { did.push(`log: ${message.split(':')[0]}`); },
	};
	return { runs: new AgentRun(host), did, state, reports };
}

describe('a Run between turns', () => {
	it('checks after the build, has it read, sends the faults to a fix session, and is ready when the reader finds no more', async () => {
		const { runs, did, state } = setUp({ ...newRun('ACME-1', false), step: 'implement' }, {
			readings: [[finding('bug', 'Leaks the timer'), finding('question', 'Per user?'), finding('nit', 'Name')], [finding('question', 'Per user?')]],
		});
		await runs.turnEnded('a', true);
		await runs.checked('a', result('passed'));
		const afterFirst = state.run?.step;
		await runs.turnEnded('a', true);
		await runs.checked('a', result('passed'));
		expect({ did, afterFirst, run: state.run }).toEqual({
			did: ['check', 'read', 'fix: 1 findings, handoff names the changed files', 'review ended', 'check', 'read'],
			afterFirst: 'fix',
			run: {
				key: 'ACME-1', step: 'ready', rounds: 1, checks: { status: 'passed', tree: 't1', commands: ['npm test'], },
				readings: [
					{ tree: 't1', files: 1, sent: 1, open: [{ kind: 'question', title: 'Per user?', file: 'src/a.ts', line: 3 }] },
					{ tree: 't1', files: 1, sent: 0, open: [{ kind: 'question', title: 'Per user?', file: 'src/a.ts', line: 3 }] },
				],
			},
		});
	});

	it('goes straight to the reader in a repository that names no checks, and ends a review that found nothing', async () => {
		const { runs, did, state } = setUp({ step: 'implement', rounds: 0 }, { checks: false, readings: [[]] });
		await runs.turnEnded('a', true);
		expect([did, state.run?.step, state.run?.checks]).toEqual([['check', 'read', 'review ended'], 'ready', { status: 'none' }]);
	});

	it('stops where it needs someone', async () => {
		const stopAt = async (run: RunState, act: (runs: AgentRun) => Promise<void>, options: Parameters<typeof setUp>[1] = {}) => {
			const set = setUp(run, options);
			await act(set.runs);
			return `${set.state.run?.stopped?.at} ${set.state.run?.stopped?.why}`;
		};
		const verify: RunState = { step: 'verify', rounds: 0 };
		expect({
			checksFail: await stopAt(verify, runs => runs.checked('a', result('failed'))),
			notAllowed: await stopAt(verify, runs => runs.checked('a', undefined)),
			noReader: await stopAt(verify, runs => runs.checked('a', result('passed')), { readings: [undefined] }),
			unread: await stopAt(verify, runs => runs.checked('a', result('passed')), { readings: ['unread'] }),
			outOfRounds: await stopAt({ step: 'verify', rounds: 2 }, runs => runs.checked('a', result('passed')), { readings: [[finding('bug', 'Still leaks')]] }),
			fixChangedNothing: await stopAt({ step: 'fix', rounds: 1 }, runs => runs.turnEnded('a', false)),
		}).toEqual({
			checksFail: 'verify checks', notAllowed: 'verify unchecked', noReader: 'review reader', unread: 'review reader',
			outOfRounds: 'review limit', fixChangedNothing: 'fix unchanged',
		});
	});

	it('leaves a stopped check run where it is, and keeps the review when the agent has no chat to send its findings to', async () => {
		const stopped = setUp({ step: 'verify', rounds: 0 });
		await stopped.runs.checked('a', result('stopped'));
		const noChat = setUp({ step: 'verify', rounds: 0 }, { readings: [[finding('bug', 'Leaks')]], chat: false });
		await noChat.runs.checked('a', result('passed'));
		expect([stopped.state.run?.step, stopped.did, noChat.state.run?.step, noChat.did]).toEqual([
			'verify', [], 'fix', ['read', 'fix: 1 findings, handoff names the changed files', 'log: Run'],
		]);
	});

	it('counts a turn that changed files with shell commands alone: the folder says, where no file request did', async () => {
		const repo = tempRepo({ 'a.ts': 'one\n' });
		const built = setUp({ step: 'implement', rounds: 0 }, { folder: repo.root });
		await built.runs.turnEnded('a', false);
		const asked = [built.state.run?.step, built.did.length];
		writeFileSync(path.join(repo.root, 'b.ts'), 'two\n');
		await built.runs.turnEnded('a', false);
		// A fix round is measured from what the checks last ran on, not from where the branch started.
		const tree = repo.run('write-tree').trim();
		const fixed = setUp({ step: 'fix', rounds: 1, checks: { status: 'passed', tree } }, { folder: repo.root });
		await fixed.runs.turnEnded('a', false);
		expect([asked, built.state.run?.step, built.did, fixed.state.run?.step, fixed.did]).toEqual([['implement', 0], 'verify', ['check'], 'verify', ['check']]);
	});

	it('tells a project\'s coordinator once, when it ends, with what the checks and the reader showed', async () => {
		const ready = setUp({ step: 'verify', rounds: 0 }, { readings: [[finding('question', 'Per user?')]] });
		await ready.runs.checked('a', result('passed'));
		const stopped = setUp({ step: 'verify', rounds: 0 });
		await stopped.runs.checked('a', result('failed'));
		expect([ready.reports, stopped.reports]).toEqual([
			['Run ready. Checks passed (npm test). A second agent read the changes once: 0 findings were sent back and fixed, and 1 are left for the user: Question: Per user? (src/a.ts:3).'],
			['Run stopped and needs the user: the checks still fail. Checks failed (npm test).'],
		]);
	});

	it('ends a reading that is still going when the Run is ended: its reader read for the Run alone', async () => {
		let release: () => void = () => undefined;
		const set = setUp({ step: 'verify', rounds: 0 });
		const reads = new Promise<void>(resolve => { release = resolve; });
		const host = (set.runs as unknown as { host: AgentRunHost }).host;
		host.read = async () => { set.did.push('read'); await reads; return undefined; };
		const checked = set.runs.checked('a', result('passed'));
		await new Promise(resolve => setTimeout(resolve, 0));
		await set.runs.act('a', 'end');
		release();
		await checked;
		expect([set.did, set.state.run]).toEqual([['read', 'reading ended'], undefined]);
	});

	it('waits at its gates, and goes on once the tests are approved and a turn builds', async () => {
		const { runs, did, state } = setUp(newRun('ACME-1', true));
		await runs.turnEnded('a', true);
		const atTests = state.run?.step;
		await runs.testsApproved('a');
		await runs.turnEnded('a', false);
		const waiting = [state.run?.step, did.length];
		await runs.turnEnded('a', true);
		expect([atTests, waiting, state.run?.step, did]).toEqual(['tests', ['implement', 0], 'verify', ['check']]);
	});

	it('resumes from the checks, shows the findings, and ends', async () => {
		const { runs, did, state } = setUp({ step: 'stopped', stopped: { at: 'review', why: 'limit' }, rounds: 2, unsent: [{ kind: 'bug', title: 'Leaks' }] });
		await runs.act('a', 'findings');
		await runs.act('a', 'resume');
		const resumed = state.run;
		await runs.act('a', 'end');
		expect([did, resumed, state.run]).toEqual([['findings shown', 'check'], { step: 'verify', rounds: 0 }, undefined]);
	});
});

describe('a Run in words', () => {
	it('says its step on the agent\'s row', () => {
		expect((['plan', 'tests', 'implement', 'verify', 'review', 'fix', 'ready', 'stopped'] as const).map(step => runLabel({ step, rounds: 0 }))).toEqual([
			'Run: plan to approve', 'Run: tests to approve', 'Run: building', 'Run: checking', 'Run: being read', 'Run: fixing', 'Run: ready', 'Run: stopped',
		]);
	});

	it('shows what it has once it is ready: the checks, the reader, and what is left', () => {
		const view = runView({
			key: 'ACME-1', step: 'ready', rounds: 1, changedSince: true,
			checks: { status: 'passed', tree: 't1', commands: ['npm ci', 'npm test'], tests: { passed: 12, failed: 0 }, named: { passed: 3, failed: 1 } },
			readings: [{ sent: 2, open: [] }, { files: 4, sent: 0, open: [{ kind: 'question', title: 'Per user?', file: 'src/a.ts', line: 3 }] }],
		});
		expect([view.state, view.text, view.detail?.split('\n'), view.actions.map(action => action.id)]).toEqual([
			'passed', 'Run ready: checked and read by a second agent.',
			[
				'Checks passed: npm ci && npm test (12 tests passed, 0 failed)',
				'Of the tests that failed when you approved them: 3 pass now, 1 do not.',
				'Files changed: 4',
				'Second reader: read 2 times, 2 findings sent to the agent to fix, 1 left for you.',
				'- Question: Per user? (src/a.ts:3)',
				'The agent\'s files changed after this: run it again to check them.',
			],
			['findings', 'resume', 'end'],
		]);
	});

	it('says why it stopped, with Resume first, and what each step waits for', () => {
		const stopped = (why: NonNullable<RunState['stopped']>['why']) => runView({ step: 'stopped', stopped: { at: 'verify', why }, rounds: 0 });
		expect({
			stops: (['checks', 'limit', 'unchanged', 'reader', 'unchecked'] as const).map(why => stopped(why).text),
			stoppedActions: stopped('checks').actions.map(action => action.id),
			noChecks: runView({ step: 'ready', rounds: 0, checks: { status: 'none' }, readings: [{ sent: 0, open: [] }] }).detail?.split('\n')[0],
			steps: (['plan', 'tests', 'implement', 'verify', 'review', 'fix'] as const).map(step => { const view = runView({ step, rounds: 1 }); return `${view.state}: ${view.actions.map(action => action.id).join(' ')}`; }),
		}).toEqual({
			stops: [
				'Run stopped: the checks still fail', 'Run stopped: the reader still finds faults after the last fix round', 'Run stopped: the fix round changed no file',
				'Run stopped: the second reader could not read the changes', 'Run stopped: the checks did not run',
			],
			stoppedActions: ['resume', 'end'],
			noChecks: 'Checks: this repository names none, so none ran.',
			steps: ['none: end', 'none: end', 'none: end', 'running: resume end', 'running: resume end', 'running: end'],
		});
	});
});
