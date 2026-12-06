/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkSandboxProfile, sandboxedShell, sandboxExec } from '../../src/acp/checkSandbox';
import { putInside, runCheck } from '../../src/acp/verifyRun';

const made: string[] = [];
const folder = (parent = os.homedir()) => {
	const created = fs.mkdtempSync(path.join(parent, '.geminicode-test-'));
	made.push(created);
	return created;
};

afterEach(() => {
	for (const each of made.splice(0)) {
		fs.rmSync(each, { recursive: true, force: true });
	}
});

/** Whether the system's sandbox can be started from here: not on other systems, and not from inside another sandbox. */
const canSandbox = (() => {
	if (process.platform !== 'darwin') {
		return false;
	}
	try {
		execFileSync(sandboxExec, ['-p', '(version 1)(allow default)', '/usr/bin/true']);
		return true;
	} catch {
		return false;
	}
})();

describe('the checks\' sandbox', () => {
	it('allows writes in the folder checked, the temp folders and the build caches, and nowhere else', async () => {
		const profile = await checkSandboxProfile(['/work/app "x"'], '/Users/me', '/var/folders/ab/T');
		expect(profile.split('\n').slice(0, 3)).toEqual(['(version 1)', '(allow default)', '(deny file-write*)']);
		expect(profile).toContain('(subpath "/work/app \\"x\\"")');
		expect(profile).toContain('(subpath "/private/tmp")');
		expect(profile).toContain('(subpath "/var/folders/ab/T")');
		expect(profile).toContain('(subpath "/Users/me/.gradle/caches")');
		// Where a tool reads its settings or scripts from stays read-only.
		for (const settings of ['"/Users/me"', '"/Users/me/.gradle"', '"/Users/me/.cargo"', '"/Users/me/.npm"']) {
			expect(profile, settings).not.toContain(`(subpath ${settings})`);
		}
	});

	it('is the system\'s on macOS, and nothing elsewhere', async () => {
		expect(await sandboxedShell('npm test', ['/work/app'], '/bin/zsh', 'darwin')).toMatchObject({ file: sandboxExec, args: ['-p', expect.stringContaining('(deny file-write*)'), '/bin/zsh', '-c', 'npm test'] });
		expect(await sandboxedShell('npm test', ['/work/app'], '/bin/sh', 'linux')).toBeUndefined();
	});

	it.skipIf(!canSandbox)('lets a contained check write in its folder and refuses a write beside it', async () => {
		const copy = folder();
		const outside = folder();
		const run = await runCheck(`echo in > in.txt; echo out > ${JSON.stringify(path.join(outside, 'out.txt'))}; echo tmp > "$TMPDIR/geminicode-check-$$"; rm -f "$TMPDIR/geminicode-check-$$"`, copy, undefined, undefined, 20_000, true);
		const plain = await runCheck(`echo out > ${JSON.stringify(path.join(outside, 'plain.txt'))}`, copy, undefined, undefined, 20_000);
		expect({ inside: fs.existsSync(path.join(copy, 'in.txt')), outside: fs.readdirSync(outside), contained: run.exitCode, plain: plain.exitCode }).toEqual({
			inside: true, outside: ['plain.txt'], contained: 0, plain: 0,
		});
	});
});

describe('putInside', () => {
	it('writes and removes files under the folder', async () => {
		const root = folder(os.tmpdir());
		await putInside(root, 'test/a.test.ts', 'original');
		await putInside(root, 'b.txt', Buffer.from('b'));
		await putInside(root, 'b.txt', undefined);
		await putInside(root, 'no/such/file.txt', undefined);
		expect({ a: fs.readFileSync(path.join(root, 'test/a.test.ts'), 'utf8'), entries: fs.readdirSync(root) }).toEqual({ a: 'original', entries: ['test'] });
	});

	it.skipIf(process.platform === 'win32')('never writes or removes through a link an agent left in the way', async () => {
		const root = folder(os.tmpdir());
		const elsewhere = folder(os.tmpdir());
		fs.writeFileSync(path.join(elsewhere, 'kept.txt'), 'kept');
		fs.writeFileSync(path.join(elsewhere, 'target.txt'), 'kept');
		// A folder that is a link, a file that is a link, and a file to remove behind a linked folder.
		fs.symlinkSync(elsewhere, path.join(root, 'test'));
		fs.symlinkSync(path.join(elsewhere, 'target.txt'), path.join(root, 'conftest.py'));
		fs.symlinkSync(elsewhere, path.join(root, 'gone'));
		await putInside(root, 'test/a.test.ts', 'original');
		await putInside(root, 'conftest.py', 'original');
		await putInside(root, 'gone/kept.txt', undefined);
		expect({
			elsewhere: fs.readdirSync(elsewhere).sort(), target: fs.readFileSync(path.join(elsewhere, 'target.txt'), 'utf8'),
			written: [fs.readFileSync(path.join(root, 'test/a.test.ts'), 'utf8'), fs.readFileSync(path.join(root, 'conftest.py'), 'utf8')],
			links: ['test', 'conftest.py'].map(name => fs.lstatSync(path.join(root, name)).isSymbolicLink()),
		}).toEqual({ elsewhere: ['kept.txt', 'target.txt'], target: 'kept', written: ['original', 'original'], links: [false, false] });
		await expect(putInside(root, '../x', 'no')).rejects.toThrow(/not a path inside/);
	});
});
