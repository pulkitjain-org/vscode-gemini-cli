/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyTokenReader } from '../../src/acp/dailyTokens';

/** The chat files open, and the most at once. */
const open = vi.hoisted(() => ({ now: 0, most: 0 }));

vi.mock('node:fs', async original => {
	const actual = await original<typeof import('node:fs')>();
	return {
		...actual,
		promises: {
			...actual.promises,
			open: async (...args: Parameters<typeof actual.promises.open>) => {
				const handle = await actual.promises.open(...args);
				open.most = Math.max(open.most, ++open.now);
				const close = handle.close.bind(handle);
				handle.close = () => {
					open.now--;
					return close();
				};
				return handle;
			},
		},
	};
});

describe('the day\'s tokens, read for the first time', () => {
	let home: string;
	let fs: typeof import('node:fs').promises;
	const now = new Date(2026, 10, 25, 14);

	beforeEach(async () => {
		fs = (await vi.importActual<typeof import('node:fs')>('node:fs')).promises;
		home = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-tokens-reads-'));
		Object.assign(open, { now: 0, most: 0 });
	});
	afterEach(() => fs.rm(home, { recursive: true, force: true }));

	it('opens a few chat files at a time, across the projects', async () => {
		const line = JSON.stringify({ type: 'gemini', id: 'g1', timestamp: new Date(2026, 10, 25, 9).toISOString(), tokens: { input: 100, output: 1 } });
		for (const project of ['shop', 'docs', 'site']) {
			const chats = path.join(home, 'tmp', project, 'chats');
			await fs.mkdir(chats, { recursive: true });
			await Promise.all(Array.from({ length: 7 }, async (_, i) => {
				await fs.writeFile(path.join(chats, `session-${i}.jsonl`), `${line}\n`);
				await fs.utimes(path.join(chats, `session-${i}.jsonl`), now, now);
			}));
		}
		const reader = new DailyTokenReader(home);
		// At most four: how many are open together below that depends on how fast each read ends.
		expect([await reader.read(now), open.most <= 4, await reader.read(now), open.most <= 4]).toEqual([
			{ requests: 21, input: 2_100, cached: 0, output: 21 }, true,
			{ requests: 21, input: 2_100, cached: 0, output: 21 }, true,
		]);
	});
});
