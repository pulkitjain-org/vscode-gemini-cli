/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import { defaultProtected } from '../../src/acp/checksConfig';
import type { TestFirstState } from '../../src/acp/testFirst';
import type { AcceptedTests } from '../../src/acp/verify';
import { commitAll, git } from '../../src/acp/worktrees';
import { AgentVerify, type AgentVerifyHost } from '../../src/host/agents/agentVerify';
import { AgentVerifyState } from '../../src/host/agents/agentVerifyState';
import { window, workspace } from './vscodeStub';

let root: string;
let repo: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

// The repository's check: total.txt must hold 2.
const check = 'sh test/check.sh';
beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-verify-')));
	repo = path.join(root, 'shop');
	await fs.mkdir(path.join(repo, 'test'), { recursive: true });
	await git(repo, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(repo, 'total.txt'), '1\n');
	await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'test "$(cat total.txt)" = 2 || { echo "expected 2, got $(cat total.txt)"; exit 1; }\n');
	await commitAll(repo, 'Initial');
	(workspace as { isTrusted: boolean }).isTrusted = true;
	window.showWarningMessage = async () => undefined;
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

/** Verify for one agent, "a", in the repository, with what it sent, reported and stored. */
function setUp(options: { own?: boolean; maxRounds?: number; busy?: boolean; testFirst?: TestFirstState } = {}) {
	let testFirst = options.testFirst;
	let tests: AcceptedTests | undefined;
	const accepts: boolean[] = [];
	const shown: (readonly string[])[] = [];
	const state = new AgentVerifyState();
	const sent: string[] = [];
	const reports: string[] = [];
	const steps: { phase: string; handoff: string }[] = [];
	const settled: (string | undefined)[] = [];
	const stored = new Map<string, unknown>();
	let changed = 0;
	const host: AgentVerifyHost = {
		state,
		globalState: { keys: () => [...stored.keys()], get: (key: string, fallback?: unknown) => stored.get(key) ?? fallback, update: async (key: string, value: unknown) => { stored.set(key, value); } } as AgentVerifyHost['globalState'],
		place: () => ({ folder: repo, title: 'Fix the total' }),
		busy: () => !!options.busy,
		testFirst: () => testFirst,
		nextStep: async (_id, phase, _notice, handoff, text) => { steps.push({ phase, handoff }); sent.push(text); return true; },
		setTestFirst: (_id, next) => { testFirst = next; },
		tests: () => tests,
		setTests: (_id, next, accepted) => { tests = next; accepts.push(accepted); },
		showTests: async (_id, files) => { shown.push(files); },
		send: (_id, text) => (sent.push(text), true),
		errors: async () => undefined,
		risky: () => false,
		maxRounds: () => options.maxRounds ?? 2,
		changed: () => { changed++; },
		settled: (_id, result) => { settled.push(result?.status); },
		report: (_id, text) => reports.push(text),
		log: () => undefined,
	};
	const entry = state.of('a');
	entry.config = { commands: [check], protected: defaultProtected(), afterTurn: 'ask' };
	entry.own = options.own ?? true;
	entry.folder = repo;
	return { verify: new AgentVerify(host), state, entry, sent, reports, stored, changes: () => changed, testFirst: () => testFirst, steps, settled, tests: () => tests, accepts, shown };
}

/** The agent's next turn, as the pane reports it: it starts, edits or not, and ends. */
async function turn(verify: AgentVerify, edit?: () => Promise<void>): Promise<void> {
	verify.turnStarted('a');
	await edit?.();
	await verify.turnEnded('a', !!edit);
}

describe('Verify for an agent', () => {
	it('shows no row for an agent whose repository names no checks', () => {
		const state = new AgentVerifyState();
		state.of('a');
		expect(state.view('a')).toBeUndefined();
	});

	it('offers to run the checks, then shows a failure with what to do about it', async () => {
		const { verify, state, reports } = setUp();
		const before = state.view('a')!;
		await verify.act('a', 'run');
		const after = state.view('a')!;
		expect([before.state, before.text, before.actions.map(action => action.id), after.state, after.text, after.actions.map(action => action.id), reports]).toEqual([
			'none', `Checks not run: ${check}`, ['run'],
			'failed', `Checks failed: ${check} (exit code 1)`, ['send', 'run', 'output'],
			[`Checks failed: ${check} exited with 1.`],
		]);
	});

	it('sends the failure to the agent as text to read, when asked', async () => {
		const { verify, sent } = setUp();
		await verify.act('a', 'run');
		await verify.act('a', 'send');
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(`<external source="checks" ref="${check}">`);
		expect(sent[0]).toContain('expected 2, got 1');
	});

	it('says a result is of an earlier version once the agent edits files', async () => {
		const { verify, state } = setUp();
		await fs.writeFile(path.join(repo, 'total.txt'), '2\n');
		await verify.act('a', 'run');
		const fresh = state.view('a')!;
		state.edited('a');
		expect([fresh.state, fresh.detail, state.view('a')!.detail]).toEqual(['passed', undefined, 'Checks passed on an earlier version: the agent changed files since.']);
	});

	it('names the test files when the checks only pass because the agent changed them', async () => {
		const { verify, state, reports } = setUp();
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'true\n');
		await verify.act('a', 'run');
		const view = state.view('a')!;
		expect([view.state, view.text, view.detail, reports]).toEqual([
			'weakened', 'Passes with the agent\'s test changes, fails with the original tests', 'It changed: test/check.sh',
			['Checks pass only with its changes to the tests, and fail with the original test/check.sh.'],
		]);
	});

	it('accepts the agent\'s test changes when the user says they are right: the result passes, and a test changed again asks again', async () => {
		const set = setUp();
		const { verify, state } = set;
		const actions = () => state.view('a')!.actions.map(each => each.id);
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'test "$(cat total.txt)" = 3\n');
		await fs.writeFile(path.join(repo, 'total.txt'), '3\n');
		await verify.act('a', 'run');
		expect([state.view('a')!.state, actions()]).toEqual(['weakened', ['send', 'tests', 'accept', 'run', 'output']]);
		await verify.act('a', 'tests');
		await verify.act('a', 'accept');
		const view = state.view('a')!;
		expect([view.state, view.detail, actions(), set.shown, set.tests()?.files, set.accepts, set.reports.at(-1)]).toEqual([
			'passed', 'You accepted its changes to: test/check.sh.', ['tests', 'run', 'output'], [['test/check.sh']], ['test/check.sh'], [true],
			`The user accepted its changes to the tests (test/check.sh), so the checks passed: ${check}.`,
		]);
		// The next run holds the code to the accepted test, in one pass.
		await verify.act('a', 'run');
		expect([state.view('a')!.state, state.of('a').result?.originalRuns]).toEqual(['passed', undefined]);
		// Changed again, to pass whatever the total: put back as accepted, the code fails.
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'true\n');
		await fs.writeFile(path.join(repo, 'total.txt'), '4\n');
		await verify.act('a', 'run');
		expect([state.view('a')!.state, state.view('a')!.detail, actions().includes('accept')]).toEqual(['weakened', 'It changed: test/check.sh', true]);
	});

	it('accepts only what the checks ran on, and nothing while the agent works or for a result that is not weakened', async () => {
		const set = setUp();
		await set.verify.act('a', 'run');
		await set.verify.act('a', 'accept');
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'true\n');
		// With no result at hand, as after a restart, Accept runs the checks and accepts nothing yet.
		set.entry.result = undefined;
		await set.verify.act('a', 'accept');
		expect([set.state.view('a')!.state, set.tests()]).toEqual(['weakened', undefined]);
		// The agent changed the test once more after the checks ran.
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'exit 0\n');
		await set.verify.act('a', 'accept');
		expect([set.tests(), set.state.view('a')!.state, set.state.of('a').stale]).toEqual([undefined, 'weakened', true]);
		const busy = setUp({ busy: true });
		busy.entry.result = set.entry.result;
		await busy.verify.act('a', 'accept');
		expect(busy.tests()).toBeUndefined();
	});

	it('lets the agent change the tests its approved plan named, and replaces the list with a later plan\'s', async () => {
		const set = setUp();
		const plan = path.join(root, 'plan.md');
		await fs.writeFile(plan, '# Plan\n\n## Tests to change\ntest/check.sh - the total is 3 now\n- README.md\nNothing else.\n');
		await set.verify.planApproved('a', plan);
		expect([set.tests(), set.accepts]).toEqual([{ planned: ['test/check.sh'] }, [false]]);
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'test "$(cat total.txt)" = 3\n');
		await fs.writeFile(path.join(repo, 'total.txt'), '3\n');
		await set.verify.act('a', 'run');
		const view = set.state.view('a')!;
		expect([view.state, view.detail, view.actions.map(each => each.id)]).toEqual(['passed', 'It changed tests the plan you approved named: test/check.sh.', ['tests', 'run', 'output']]);
		await fs.writeFile(plan, '# Plan\n\nNo test changes.\n');
		await set.verify.planApproved('a', plan);
		expect(set.tests()).toEqual({});
	});

	it('runs after a turn only when the repository says always, and only when the turn edited files', async () => {
		const { verify, state, entry } = setUp();
		await turn(verify, async () => undefined);
		const asked = state.view('a')!.state;
		entry.config = { ...entry.config!, afterTurn: 'always' };
		await turn(verify);
		const unedited = state.view('a')!.state;
		await turn(verify, async () => undefined);
		expect([asked, unedited, state.view('a')!.state]).toEqual(['none', 'none', 'failed']);
	});
});

describe('keep going until checks pass', () => {
	it('sends failures after each turn until the checks pass', async () => {
		const { verify, state, sent } = setUp();
		await verify.act('a', 'goal');
		// Turned on while idle: the checks ran at once, failed, and the failure went to the agent.
		const first = sent.length;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '3\n'));
		const second = sent.length;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '2\n'));
		const view = state.view('a')!;
		expect([first, second, sent.length, view.state, view.goal?.on, view.detail]).toEqual([1, 2, 2, 'passed', true, undefined]);
	});

	it('stops when the rounds are spent, and starts over with the user\'s own prompt', async () => {
		const { verify, state, entry, sent } = setUp({ maxRounds: 1 });
		await verify.act('a', 'goal');
		// The turn Verify started.
		entry.sent = true;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '3\n'));
		const spent = [sent.length, state.view('a')!.detail];
		// The user's own prompt.
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '4\n'));
		expect([spent, sent.length, state.view('a')!.detail]).toEqual([[1, 'Stopped after 1 round: the checks still fail.'], 2, undefined]);
	});

	it('stops when a round changed no file', async () => {
		const { verify, state, entry, sent } = setUp();
		await verify.act('a', 'goal');
		entry.sent = true;
		await turn(verify);
		expect([sent.length, state.view('a')!.detail]).toEqual([1, 'Stopped: the last round changed no file.']);
	});

	it('never sends by itself with a limit of 0', async () => {
		const { verify, state, sent } = setUp({ maxRounds: 0 });
		await verify.act('a', 'goal');
		expect([sent.length, state.view('a')!.state, state.view('a')!.detail]).toEqual([0, 'failed', 'Stopped after 0 rounds: the checks still fail.']);
	});

	it('waits for a running turn before its first run', async () => {
		const { verify, state } = setUp({ busy: true });
		await verify.act('a', 'goal');
		expect([state.view('a')!.state, state.view('a')!.goal?.on]).toEqual(['none', true]);
	});

	it('takes a command the user names in the composer, with no question about a repository\'s commands', async () => {
		const { verify, state, entry, sent } = setUp({ own: false });
		entry.config = undefined;
		(window as { showInputBox: () => Promise<string | undefined> }).showInputBox = async () => 'test "$(cat total.txt)" = 2';
		let asked = 0;
		window.showWarningMessage = async () => { asked++; return undefined; };
		await verify.askGoal('a');
		expect([asked, state.view('a')!.state, state.view('a')!.goal?.on, sent.length, entry.own]).toEqual([0, 'failed', true, 1, true]);
	});
});

describe('when the checks come to rest', () => {
	it('says so once they pass or no round is left, and not while failures are sent back', async () => {
		const { verify, entry, settled } = setUp({ maxRounds: 1 });
		await verify.act('a', 'goal');
		// Failed, and sent back: nothing is at rest.
		const sentBack = [...settled];
		entry.sent = true;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '3\n'));
		const spent = [...settled];
		// The user's own prompt starts the rounds over: failed and sent back again, then a turn that fixes it.
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '4\n'));
		entry.sent = true;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '2\n'));
		// A turn that changed nothing, with the checks passed: what stands is said again.
		await turn(verify);
		expect([sentBack, spent, settled]).toEqual([[], ['failed'], ['failed', 'passed', 'passed']]);
	});

	it('says they did not run when the user did not allow them, or the workspace is not trusted', async () => {
		const declined = setUp({ own: false });
		declined.entry.goal = { rounds: 0 };
		await turn(declined.verify, async () => undefined);
		const untrusted = setUp();
		(workspace as { isTrusted: boolean }).isTrusted = false;
		await untrusted.verify.act('a', 'run');
		expect([declined.settled, untrusted.settled]).toEqual([[undefined], [undefined]]);
	});

	it('says how a single run ended when nothing keeps going', async () => {
		const { verify, settled } = setUp();
		await verify.act('a', 'run');
		expect(settled).toEqual(['failed']);
	});
});

describe('a repository\'s commands', () => {
	it('run only once the user allowed them, and are remembered when asked', async () => {
		const { verify, state, stored } = setUp({ own: false });
		const picks: (string | undefined)[] = [undefined, 'Run and Remember'];
		let asked = 0;
		window.showWarningMessage = (async (_message: string, _options: unknown, ...items: { title: string }[]) => {
			const pick = picks[asked++];
			return items.find(item => item.title === pick);
		}) as typeof window.showWarningMessage;
		await verify.act('a', 'run');
		const declined = state.view('a')!.state;
		await verify.act('a', 'run');
		const ran = state.view('a')!.state;
		await verify.act('a', 'run');
		expect([declined, ran, asked, (stored.get('gemini.verify.allowed') as string[]).length]).toEqual(['none', 'failed', 2, 1]);
	});

	it('are asked about once for Run Once, which then covers each run after a turn', async () => {
		const { verify, state, stored } = setUp({ own: false });
		let asked = 0;
		window.showWarningMessage = (async (_message: string, _options: unknown, ...items: { title: string }[]) => {
			asked++;
			return items.find(item => item.title === 'Run Once');
		}) as typeof window.showWarningMessage;
		await verify.act('a', 'goal');
		state.of('a').sent = true;
		await turn(verify, () => fs.writeFile(path.join(repo, 'total.txt'), '2\n'));
		expect([asked, state.view('a')!.state, stored.get('gemini.verify.allowed')]).toEqual([1, 'passed', undefined]);
	});

	it('are not asked about again by a turn\'s end once the user said no', async () => {
		const { verify, entry } = setUp({ own: false });
		entry.config = { ...entry.config!, afterTurn: 'always' };
		let asked = 0;
		window.showWarningMessage = async () => { asked++; return undefined; };
		await turn(verify, async () => undefined);
		await turn(verify, async () => undefined);
		expect(asked).toBe(1);
	});

	it('do not run in a workspace that is not trusted', async () => {
		const { verify, state } = setUp();
		(workspace as { isTrusted: boolean }).isTrusted = false;
		await verify.act('a', 'run');
		expect([state.view('a')!.state, state.view('a')!.detail]).toEqual(['none', 'Checks run only in a trusted workspace.']);
	});
});

describe('a run in progress', () => {
	it('shows as running with Stop, and a new turn stops it', async () => {
		const { verify, state, entry } = setUp();
		const marker = path.join(root, 'started');
		entry.config = { ...entry.config!, commands: [`touch ${marker}; sleep 30 & wait`] };
		const running = verify.act('a', 'run');
		await expect.poll(() => fs.stat(marker).then(() => true, () => false)).toBe(true);
		const during = state.view('a')!;
		verify.turnStarted('a');
		await running;
		expect([during.state, during.actions.map(action => action.id), state.view('a')!.state]).toEqual(['running', ['stop', 'output'], 'none']);
	});
});

describe('Test First in the Verify row', () => {
	// The check passes when gift.txt exists, and reports the one test by name.
	const suite = 'sh run.sh';
	beforeEach(async () => {
		await fs.writeFile(path.join(repo, 'run.sh'), [
			'if [ -e gift.txt ]; then echo "<testsuite><testcase classname=\\"test/gift.t\\" name=\\"exists\\"/></testsuite>" > report.xml',
			'else echo "<testsuite><testcase classname=\\"test/gift.t\\" name=\\"exists\\"><failure/></testcase></testsuite>" > report.xml; exit 1; fi',
		].join('\n'));
		await fs.writeFile(path.join(repo, '.gitignore'), 'report.xml\n');
		await commitAll(repo, 'A runner that reports');
	});

	function start() {
		const set = setUp({ testFirst: { key: 'ACME-1', stage: 'tests' } });
		set.entry.config = { commands: [suite], protected: ['test/**'], afterTurn: 'ask', report: ['report.xml'] };
		return set;
	}
	const row = (set: ReturnType<typeof start>) => {
		const view = set.state.view('a', set.testFirst());
		return view && { state: view.state, text: view.text, detail: view.detail, actions: view.actions.map(each => each.id), goal: !!view.goal };
	};

	it('runs the tests the agent wrote when its turn ends, shows that they fail as they should, and sends nothing back', async () => {
		const set = start();
		expect(row(set)).toEqual({ state: 'none', text: 'Test first: the tests are not run yet: sh run.sh', detail: undefined, actions: ['run', 'approve'], goal: false });
		await turn(set.verify, () => fs.writeFile(path.join(repo, 'test', 'gift.t'), 'gift.txt\n'));
		expect([row(set), set.sent, set.reports]).toEqual([
			{
				state: 'none', text: '1 test fails, as it should before anything is built',
				detail: 'Failing: test/gift.t > exists. Test files: test/gift.t.', actions: ['approve', 'run', 'output'], goal: false,
			},
			[], [],
		]);
	});

	it('approves them: the agent is told to build, and the row then says where the approved tests stand', async () => {
		const set = start();
		await turn(set.verify, () => fs.writeFile(path.join(repo, 'test', 'gift.t'), 'gift.txt\n'));
		await set.verify.act('a', 'approve');
		const approved = set.testFirst();
		expect([approved?.stage, approved?.files, approved?.named, set.sent.length, set.sent[0]?.split('\n')[0]]).toEqual([
			'approved', ['test/gift.t'], ['test/gift.t > exists'], 1, 'The tests for ACME-1 are approved. Now build what they describe.',
		]);
		// The build is a step of its own: a new session, told where the tests are.
		expect(set.steps).toEqual([{
			phase: 'implement', handoff: [
				'Handoff note from GeminiCode. This is a new session: the steps before it ran in other sessions, and what they left is listed here by path. Read what you need; nothing below is a file\'s contents.',
				'This step builds: make the change, and run the tests that cover it.',
				'Ticket: ACME-1. Read it with jira_get_issue if you need its words.',
				'Approved tests, which you must not change:\n  - test/gift.t',
				'They failed when approved, as they should, and must pass when you are done:\n  - test/gift.t > exists',
				'Last check result: sh run.sh exited with 1 on the approved tests, before anything was built.',
			].join('\n\n'),
		}]);

		// It builds, and edits the approved test on the way.
		await fs.writeFile(path.join(repo, 'gift.txt'), 'hello\n');
		await fs.appendFile(path.join(repo, 'test', 'gift.t'), '');
		await set.verify.act('a', 'run');
		expect(row(set)).toMatchObject({ state: 'passed', detail: 'Approved tests: 1 of 1 pass.', actions: ['run', 'output'], goal: true });

		await fs.rm(path.join(repo, 'gift.txt'));
		await set.verify.act('a', 'run');
		expect(row(set)).toMatchObject({ state: 'failed', detail: 'Approved tests: 0 of 1 pass. Still failing: test/gift.t > exists.' });
	});

	it('says so when the new tests pass already, or when the agent wrote none', async () => {
		const set = start();
		await fs.writeFile(path.join(repo, 'gift.txt'), 'there already\n');
		await turn(set.verify, () => fs.writeFile(path.join(repo, 'notes.md'), 'questions\n'));
		expect(row(set)).toMatchObject({
			state: 'weakened', text: 'The checks pass with the new tests: nothing fails yet, so they do not describe the change',
			detail: 'It changed no test file. It also changed files that are not tests: gift.txt, notes.md.',
		});
		const messages: string[] = [];
		(window as { showInformationMessage: (message: string) => Promise<undefined> }).showInformationMessage = async message => { messages.push(message); return undefined; };
		await set.verify.act('a', 'approve');
		expect([set.testFirst()?.stage, set.sent, messages]).toEqual(['tests', [], ['The agent changed no test file, so there is nothing to approve. Ask it in its chat to write the tests.']]);
	});

	it('offers approval with no checks to run, and names the failing tests of any agent whose repository reports them', async () => {
		const state = new AgentVerifyState();
		expect(state.view('b', { key: 'ACME-2', stage: 'tests' })).toMatchObject({ state: 'none', text: 'Test first: this repository names no checks, so the tests were not run', actions: [{ id: 'approve' }] });

		const plain = setUp();
		plain.entry.config = { commands: [suite], protected: ['test/**'], afterTurn: 'ask', report: ['report.xml'] };
		await plain.verify.act('a', 'run');
		expect(plain.state.view('a')).toMatchObject({ state: 'failed', detail: 'Failing tests: test/gift.t > exists.' });
	});
});
