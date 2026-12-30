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
