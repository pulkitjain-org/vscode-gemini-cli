/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scratchPrefix, sweepVerifyScratch } from '../../src/acp/verifyScratch';

describe('scratch copies the checks left', () => {
	let tmp: string;

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'verify-scratch-test-'));
	});

	afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

	it('go when their window is gone, and stay while it runs or when they are something else', async () => {
		const day = 24 * 60 * 60 * 1000;
		const names = [`${scratchPrefix}111-aaaaaa`, `${scratchPrefix}222-bbbbbb`, `${scratchPrefix}${process.pid}-cccccc`, `${scratchPrefix}dddddd`, 'other-folder'];
		for (const name of names) {
			await fs.mkdir(path.join(tmp, name, 'shop'), { recursive: true });
		}
		// 111 is gone, 222 runs; the one with no process in its name is from before, and new.
		expect(await sweepVerifyScratch(tmp, pid => pid === 222)).toBe(1);
		expect((await fs.readdir(tmp)).sort()).toEqual(names.slice(1).sort());
		// A day on, the unnamed one is abandoned too.
		expect(await sweepVerifyScratch(tmp, pid => pid === 222, Date.now() + 2 * day)).toBe(1);
		expect((await fs.readdir(tmp)).sort()).toEqual([names[1], names[2], names[4]].sort());
	});
});
