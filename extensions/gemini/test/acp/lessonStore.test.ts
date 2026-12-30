/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepLessonSignalMs, LessonStore, maxLessonSignals, parseLessonFile, type LessonSignal } from '../../src/acp/lessonStore';

const day = 24 * 60 * 60 * 1000;
const signal = (title: string, at: number): LessonSignal => ({ kind: 'undo', title, source: `s${at}`, at });

describe('LessonStore', () => {
	let dir: string;
	let now: number;
	let store: LessonStore;

	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lessons-'));
		now = 200 * day;
		store = new LessonStore(dir, () => now);
	});
	afterEach(() => fs.rm(dir, { recursive: true, force: true }));

	const onlyFile = async () => path.join(dir, (await fs.readdir(dir))[0]);

	it('keeps signals per repository, and tells its listeners', async () => {
		let changes = 0;
		store.onDidChange(() => changes++);
		await store.add('/repo', [signal('a.ts', now)]);
		await Promise.all([store.add('/repo', [signal('b.ts', now)]), store.add('/other', [signal('c.ts', now)])]);
		await store.add('/repo', []);
		expect({
			repo: (await store.read('/repo')).signals.map(item => item.title),
			other: (await store.read('/other')).signals.map(item => item.title),
			none: await store.read('/none'),
			files: (await fs.readdir(dir)).length,
			changes,
		}).toEqual({ repo: ['a.ts', 'b.ts'], other: ['c.ts'], none: { version: 1, folder: '/none', signals: [], never: [] }, files: 2, changes: 3 });
	});

	it('keeps a signal once, however often it is recorded', async () => {
		let changes = 0;
		store.onDidChange(() => changes++);
		const check = (title: string, source: string, agent?: string): LessonSignal => ({ kind: 'check', sub: 'npm test', title, source, at: now, ...agent ? { agent } : {} });
		await store.add('/repo', [check('one', 'a1:t1', 'fix'), check('one', 'a1:t1', 'fix')]);
		await store.add('/repo', [{ ...check('one', 'a1:t1', 'fix'), at: now + 1, detail: 'again' }]);
		await store.add('/repo', [check('one', 'a1:t1', 'fix'), check('two', 'a1:t1', 'fix'), check('one', 'a1:t2', 'fix'), check('one', 'a1:t1', 'other'), check('one', 'a1:t1')]);
		expect([(await store.read('/repo')).signals.map(item => [item.title, item.source, item.agent]), changes]).toEqual([
			[['one', 'a1:t1', 'fix'], ['two', 'a1:t1', 'fix'], ['one', 'a1:t2', 'fix'], ['one', 'a1:t1', 'other'], ['one', 'a1:t1', undefined]],
			2,
		]);
	});

	it('tells its listeners when a read finds that another window changed the file', async () => {
		const other = new LessonStore(dir, () => now);
		await other.add('/repo', [signal('a.ts', now), signal('b.ts', now + 1)]);
		let changes = 0;
		store.onDidChange(() => changes++);
		const first = (await store.read('/repo')).signals.length;
		now += 6_000;
		const same = [(await store.read('/repo')).signals.length, changes];
		// The other window saves a lesson: the signals it was drawn from go.
		await other.update('/repo', file => ({ ...file, signals: file.signals.slice(1) }));
		const cached = [(await store.read('/repo')).signals.length, changes];
		now += 6_000;
		const found = [(await store.read('/repo')).signals.length, changes];
		now += 6_000;
		expect([first, same, cached, found, [(await store.read('/repo')).signals.length, changes]]).toEqual([2, [2, 0], [2, 0], [1, 1], [1, 1]]);
	});

	it('keeps the end of a failed command\'s output longer than a finding\'s comment', async () => {
		const long = 'x'.repeat(3_000);
		await store.add('/repo', [{ kind: 'check', title: 'npm test', source: 'a1:t1', at: now, detail: long }, { kind: 'finding', title: 'T', source: 'r1', at: now, detail: long }]);
		expect((await store.read('/repo')).signals.map(item => item.detail?.length)).toEqual([2_000, 400]);
	});

	it('drops old signals and those past the cap with each write', async () => {
		await store.add('/repo', [signal('old', now - keepLessonSignalMs - day), ...Array.from({ length: maxLessonSignals + 5 }, (_, i) => signal(`f${i}`, now - i))]);
		const read = await new LessonStore(dir, () => now).read('/repo');
		expect([read.signals.length, read.signals[0].title, read.signals.some(item => item.title === 'old')]).toEqual([maxLessonSignals, 'f5', false]);
	});

	it('leaves out what it cannot read in a file, and another repository\'s file', () => {
		const raw = JSON.stringify({ version: 1, folder: '/repo', signals: [signal('a.ts', 1), { kind: 'other', title: 'x', source: 's', at: 1 }, { kind: 'undo', title: '', source: 's', at: 1 }, 4], never: [{ kind: 'finding', title: 'T', sub: 'bug' }, {}] });
		expect([parseLessonFile(raw, '/repo'), parseLessonFile(raw, '/elsewhere'), parseLessonFile('{', '/repo')]).toEqual([
			{ version: 1, folder: '/repo', signals: [signal('a.ts', 1)], never: [{ kind: 'finding', title: 'T', sub: 'bug' }] },
			undefined,
			undefined,
		]);
	});

	it('leaves a newer version\'s file alone, and replaces a broken one', async () => {
		await store.add('/repo', [signal('a.ts', now)]);
		const file = await onlyFile();
		const newer = JSON.stringify({ version: 2, folder: '/repo', lessons: [] });
		await fs.writeFile(file, newer);
		await store.add('/repo', [signal('b.ts', now)]);
		const kept = await fs.readFile(file, 'utf8');
		await fs.writeFile(file, '{ broken');
		await store.add('/repo', [signal('c.ts', now)]);
		expect([kept === newer, (await store.read('/repo')).signals.map(item => item.title)]).toEqual([true, ['c.ts']]);
	});
});
