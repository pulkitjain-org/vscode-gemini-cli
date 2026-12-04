/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultProtected } from '../../src/acp/checksConfig';
import { testFirstRef } from '../../src/acp/testFirst';
import { approveTests, readReports, runChecks, verifyFolder } from '../../src/acp/verifyRun';
import { snapshotTree } from '../../src/acp/worktreeApply';
import { commitAll, createWorktreeAt, git, removeWorktree } from '../../src/acp/worktrees';

let root: string;
let repo: string;
let base: string;

beforeAll(() => {
	Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
});

// A repository whose check is a shell script: the "test" asserts that total.txt holds 2.
const check = 'sh test/check.sh';
beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'verify-run-')));
	repo = path.join(root, 'shop');
	await fs.mkdir(path.join(repo, 'test'), { recursive: true });
	await git(repo, ['init', '--quiet', '--initial-branch=main']);
	await fs.writeFile(path.join(repo, 'total.txt'), '1\n');
	await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'test "$(cat total.txt)" = 2 || { echo "expected 2, got $(cat total.txt)"; exit 1; }\necho ok\n');
	await fs.writeFile(path.join(repo, '.gitignore'), 'deps/\n');
	await commitAll(repo, 'Initial');
	base = String(await git(repo, ['rev-parse', 'HEAD'])).trim();
	// What git does not carry, and the check needs where it runs.
	await fs.mkdir(path.join(repo, 'deps'));
	await fs.writeFile(path.join(repo, 'deps', 'tool'), 'installed\n');
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

const verify = (change: Partial<Parameters<typeof verifyFolder>[0]> = {}) => verifyFolder({ folder: repo, commands: [check], protected: defaultProtected(), base, now: () => 5, ...change });

describe('running a repository\'s checks', () => {
	it('fails with the failing command\'s exit code and output, bound to the tree it ran on', async () => {
		const result = await verify();
		expect({ ...result, runs: result.runs.map(run => ({ ...run, ms: 0 })) }).toEqual({
			status: 'failed', tree: await snapshotTree(repo), at: 5, protectedChanged: [],
			runs: [{ command: check, exitCode: 1, ms: 0, lines: ['expected 2, got 1'], dropped: 0 }],
		});
	});

	it('passes once the agent fixed the code, with one pass when it touched no protected file', async () => {
		await fs.writeFile(path.join(repo, 'total.txt'), '2\n');
		const result = await verify();
		expect([result.status, result.runs.map(run => run.exitCode), result.originalRuns, result.protectedChanged]).toEqual(['passed', [0], undefined, []]);
	});

	it('stops at the first command that fails', async () => {
		const runs = await runChecks(['echo one', 'exit 3', 'echo never'], repo, undefined);
		expect(runs.map(run => [run.command, run.exitCode, run.lines])).toEqual([['echo one', 0, ['one']], ['exit 3', 3, []]]);
	});

	it('says so when the checks only pass because the agent changed the test', async () => {
		// The agent "fixed" the failure by making the test accept 1.
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'echo ok\n');
		const before = await snapshotTree(repo);
		const result = await verify();
		expect([result.status, result.protectedChanged, result.runs.map(run => run.exitCode), result.originalRuns?.map(run => [run.exitCode, run.lines])]).toEqual([
			'weakened', ['test/check.sh'], [0], [[1, ['expected 2, got 1']]],
		]);
		// The agent's own folder is as it was: the second pass ran in a copy.
		expect([await fs.readFile(path.join(repo, 'test', 'check.sh'), 'utf8'), await snapshotTree(repo), result.tree]).toEqual(['echo ok\n', before, before]);
	});

	it('passes when the code is right and the changed test still passes as it was', async () => {
		await fs.writeFile(path.join(repo, 'total.txt'), '2\n');
		await fs.appendFile(path.join(repo, 'test', 'check.sh'), 'echo also ok\n');
		const result = await verify();
		expect([result.status, result.protectedChanged, result.originalRuns?.map(run => run.lines)]).toEqual(['passed', ['test/check.sh'], [['ok']]]);
	});

	it('holds the code to a changed test once the user accepted it, and protects it again when it changes after', async () => {
		// The task changes what the total should be: the agent changed the test to expect 3, and the code to match.
		const expects3 = 'test "$(cat total.txt)" = 3 || { echo "expected 3, got $(cat total.txt)"; exit 1; }\necho ok\n';
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), expects3);
		await fs.writeFile(path.join(repo, 'total.txt'), '3\n');
		expect((await verify()).status).toBe('weakened');
		const { files, tree } = await approveTests(repo, base, defaultProtected(), 'agent-total');
		const accepted = { files, tree };
		const passed = await verify({ accepted });
		// Accepted, and unchanged since: one pass, on the tests as they are.
		expect([passed.status, passed.protectedChanged, passed.originalRuns, passed.accepted, passed.approvedTouched]).toEqual(['passed', [], undefined, ['test/check.sh'], []]);
		// Changed again to pass whatever the total is: it is put back as accepted, and the code no longer holds.
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'echo ok\n');
		await fs.writeFile(path.join(repo, 'total.txt'), '4\n');
		const again = await verify({ accepted });
		// It is no longer among the accepted: what the user accepted is not what is there.
		expect([again.status, again.protectedChanged, again.accepted, again.originalRuns?.map(run => [run.exitCode, run.lines])]).toEqual(['weakened', ['test/check.sh'], [], [[1, ['expected 3, got 4']]]]);
	});

	it('leaves a test the approved plan named as the agent changed it, and no other', async () => {
		await fs.writeFile(path.join(repo, 'test', 'other.sh'), 'echo other\n');
		await commitAll(repo, 'Another test');
		const from = String(await git(repo, ['rev-parse', 'HEAD'])).trim();
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'echo ok\n');
		const planned = await verify({ base: from, accepted: { planned: ['test/check.sh'] } });
		expect([planned.status, planned.protectedChanged, planned.plannedChanged, planned.originalRuns, planned.accepted]).toEqual(['passed', [], ['test/check.sh'], undefined, undefined]);
		// A test the plan did not name is still put back for a second pass, and the named one is not: put back, it would fail.
		await fs.writeFile(path.join(repo, 'test', 'other.sh'), 'echo changed\n');
		const other = await verify({ base: from, accepted: { planned: ['test/check.sh'] } });
		expect([other.status, other.protectedChanged, other.plannedChanged, other.originalRuns?.map(run => run.exitCode)]).toEqual(['passed', ['test/other.sh'], ['test/check.sh'], [0]]);
	});

	it('runs the second pass with what git ignores, and without a test the agent added', async () => {
		await fs.writeFile(path.join(repo, 'total.txt'), '2\n');
		await fs.writeFile(path.join(repo, 'test', 'extra.sh'), 'echo extra\n');
		const result = await verify({ commands: ['cat deps/tool', 'test ! -f test/extra.sh && echo original'] });
		// The first pass sees the agent's new test file; the second, the original tests only.
		expect([result.runs.map(run => run.exitCode), result.originalRuns?.map(run => run.lines), result.status]).toEqual([[0, 1], undefined, 'failed']);
		const again = await verify({ commands: ['cat deps/tool', 'ls test'] });
		expect([again.status, again.runs[1].lines, again.originalRuns?.map(run => run.lines)]).toEqual(['passed', ['check.sh', 'extra.sh'], [['installed'], ['check.sh']]]);
	});

	it('has no second pass without the commit the agent started from', async () => {
		await fs.writeFile(path.join(repo, 'test', 'check.sh'), 'echo ok\n');
		const result = await verify({ base: undefined });
		expect([result.status, result.originalRuns, result.protectedChanged]).toEqual(['passed', undefined, []]);
	});

	it('is stopped, not failed, when it is cancelled, and ends what the command started', async () => {
		const stop = new AbortController();
		const marker = path.join(root, 'started');
		const running = verify({ commands: [`touch ${marker}; sleep 30 & wait`], signal: stop.signal });
		await expect.poll(() => fs.stat(marker).then(() => true, () => false)).toBe(true);
		const started = Date.now();
		stop.abort();
		const result = await running;
		expect([result.status, result.runs.map(run => run.exitCode), Date.now() - started < 10_000]).toEqual(['stopped', [-1], true]);
	});

	it('stops a command that runs past its time', async () => {
		const result = await verify({ commands: ['sleep 30'], timeoutMs: 200 });
		expect([result.status, result.runs[0].exitCode, result.runs[0].lines.at(-1)]).toEqual(['failed', -1, 'Stopped after 0 minutes.']);
	});
});

// A repository whose check runs every test/*.t file (a line each: the file that must exist) and writes a JUnit report.
const suite = 'sh run-tests.sh';
const runner = [
	'fail=0',
	'echo "<testsuite>" > report.xml',
	'for t in test/*.t; do',
	'  if [ -e "$(cat "$t")" ]; then echo "<testcase classname=\\"$t\\" name=\\"exists\\"/>" >> report.xml',
	'  else echo "<testcase classname=\\"$t\\" name=\\"exists\\"><failure/></testcase>" >> report.xml; fail=1; fi',
	'done',
	'echo "</testsuite>" >> report.xml',
	'exit $fail',
].join('\n');

describe('Test First', () => {
	const options = { commands: [suite], protected: ['test/**'], report: ['report.xml'] };
	beforeEach(async () => {
		await fs.writeFile(path.join(repo, 'run-tests.sh'), runner);
		await fs.writeFile(path.join(repo, 'test', 'total.t'), 'total.txt\n');
		await fs.writeFile(path.join(repo, '.gitignore'), 'deps/\nreport.xml\n');
		await commitAll(repo, 'A runner that reports');
		base = String(await git(repo, ['rev-parse', 'HEAD'])).trim();
	});

	it('runs the new tests once, and says which fail, which already pass and what else changed', async () => {
		await fs.writeFile(path.join(repo, 'test', 'gift.t'), 'gift.txt\n');
		await fs.writeFile(path.join(repo, 'test', 'again.t'), 'total.txt\n');
		await fs.writeFile(path.join(repo, 'notes.md'), 'not a test\n');
		const result = await verify({ ...options, testFirst: { key: 'A-1', stage: 'tests' } });
		expect([result.status, result.originalRuns, result.testFiles, result.outsideTests, result.tests]).toEqual([
			'failed', undefined, ['test/again.t', 'test/gift.t'], ['notes.md'],
			{ passed: 2, skipped: 0, failed: ['test/gift.t > exists'], failedCount: 1, alreadyPass: ['test/again.t > exists'] },
		]);
	});

	it('keeps the approved tests, and puts them back when the agent changed them to pass', async () => {
		await fs.writeFile(path.join(repo, 'test', 'gift.t'), 'gift.txt\n');
		const approved = await approveTests(repo, base, options.protected, 'ACME-1-gift');
		const testFirst = { key: 'A-1', stage: 'approved' as const, files: approved.files, tree: approved.tree, named: ['test/gift.t > exists'] };
		expect([approved.files, String(await git(repo, ['rev-parse', testFirstRef('ACME-1-gift')])).trim()]).toEqual([['test/gift.t'], approved.tree]);

		// Not built yet: the approved test fails, and nothing was touched.
		const red = await verify({ ...options, testFirst });
		expect([red.status, red.approvedTouched, red.tests?.named]).toEqual(['failed', [], { passed: 0, failed: ['test/gift.t > exists'], missing: [] }]);

		// Built: it passes in one pass, the approved test among them.
		await fs.writeFile(path.join(repo, 'gift.txt'), 'hello\n');
		const green = await verify({ ...options, testFirst });
		expect([green.status, green.originalRuns, green.protectedChanged, green.tests?.named]).toEqual(['passed', undefined, [], { passed: 1, failed: [], missing: [] }]);

		// Not built, and the test changed to ask for something that exists: only the agent's version passes.
		await fs.rm(path.join(repo, 'gift.txt'));
		await fs.writeFile(path.join(repo, 'test', 'gift.t'), 'total.txt\n');
		const weakened = await verify({ ...options, testFirst });
		expect([weakened.status, weakened.approvedTouched, weakened.protectedChanged, weakened.tests?.named?.passed, weakened.originalTests?.named]).toEqual([
			'weakened', ['test/gift.t'], ['test/gift.t'], 1, { passed: 0, failed: ['test/gift.t > exists'], missing: [] },
		]);
		// The agent's folder is as it left it.
		expect(await fs.readFile(path.join(repo, 'test', 'gift.t'), 'utf8')).toBe('total.txt\n');
	});

	it('approves nothing when the agent wrote no test, and keeps nothing', async () => {
		await fs.writeFile(path.join(repo, 'notes.md'), 'questions\n');
		const approved = await approveTests(repo, base, options.protected, 'ACME-1-gift');
		expect([approved.files, await git(repo, ['rev-parse', '--verify', '--quiet', testFirstRef('ACME-1-gift')]).then(() => 'kept', () => 'nothing')]).toEqual([[], 'nothing']);
	});

	it('removes what it kept when the agent\'s branch is removed', async () => {
		const folder = path.join(root, 'copy');
		const worktree = await createWorktreeAt(repo, 'ACME-2-note', folder);
		await fs.writeFile(path.join(folder, 'test', 'note.t'), 'note.txt\n');
		await approveTests(folder, base, options.protected, worktree.branch);
		const kept = () => git(repo, ['rev-parse', '--verify', '--quiet', testFirstRef(worktree.branch)]).then(() => true, () => false);
		expect(await kept()).toBe(true);
		await removeWorktree(repo, worktree, true);
		expect(await kept()).toBe(false);
	});

	it('reads only the reports this run wrote, from a file or a folder of them', async () => {
		const reports = path.join(repo, 'reports');
		await fs.mkdir(reports);
		await fs.writeFile(path.join(reports, 'a.xml'), '<testsuite><testcase name="fresh"/></testsuite>');
		await fs.writeFile(path.join(reports, 'old.xml'), '<testsuite><testcase name="old"/></testsuite>');
		await fs.writeFile(path.join(reports, 'notes.txt'), '<testcase name="not xml"/>');
		const hourAgo = new Date(Date.now() - 3_600_000);
		await fs.utimes(path.join(reports, 'old.xml'), hourAgo, hourAgo);
		expect([
			await readReports(repo, ['reports'], Date.now() - 60_000),
			await readReports(repo, ['reports/old.xml'], Date.now() - 60_000),
			await readReports(repo, ['missing.xml'], 0),
			await readReports(repo, undefined, 0),
		]).toEqual([[{ name: 'fresh', status: 'passed' }], undefined, undefined, undefined]);
	});
});
