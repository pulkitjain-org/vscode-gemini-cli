/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({ l10n: { t: (text: string, ...args: unknown[]) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])) } }));

import { LessonsData } from '../../src/host/lessonsData';

describe('LessonsData', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lessons-data-'));
	});
	afterEach(() => fs.rm(dir, { recursive: true, force: true }));

	it('gives Home a row for what recurred, with Draft Lesson, Show Evidence and Never', async () => {
		const data = new LessonsData(dir);
		const hour = 60 * 60 * 1000;
		const now = Date.now();
		for (const at of [now - 3 * hour, now - 2 * hour, now - hour]) {
			await data.store.add('/work/repo', data.undone('a1', ['src/a.ts', 'src/b.ts'], { at, agent: 'fix' }));
		}
		// The same hour again counts once, and one file undone twice is not yet a lesson.
		await data.store.add('/work/repo', data.undone('a1', ['src/a.ts'], { at: now - hour + 1 }));
		await data.store.add('/work/other', data.undone('a2', ['src/c.ts'], { at: now }));
		const rows = await data.rows(['/work/repo', '/work/other']);
		expect(rows.map(row => ({ title: row.title, detail: row.detail, pill: row.pill?.text, button: row.button?.label, action: row.button?.action.kind === 'command' ? [row.button.action.command, row.button.action.args?.[0]] : undefined, menu: row.menu?.map(item => item.label), group: row.group }))).toEqual([
			{ title: 'src/a.ts', detail: 'You undid an agent\'s edits here 3 times', pill: 'Undo', button: 'Draft Lesson', action: ['gemini.lessons.draft', '/work/repo'], menu: ['Show Evidence', 'Never'], group: undefined },
			{ title: 'src/b.ts', detail: 'You undid an agent\'s edits here 3 times', pill: 'Undo', button: 'Draft Lesson', action: ['gemini.lessons.draft', '/work/repo'], menu: ['Show Evidence', 'Never'], group: undefined },
		]);
	});

	it('names a reading\'s rejected findings by the reading and its time', () => {
		const data = new LessonsData(dir);
		const draft = { replies: [], comments: [{ id: 'f1', by: 'gemini' as const, kind: 'bug' as const, title: 'T', comment: 'C', checked: false }] };
		expect(data.rejected(draft, 'sent', 'local:a1', { at: 5, agent: 'fix' })).toEqual([{ kind: 'finding', at: 5, title: 'T', sub: 'bug', source: 'local:a1:5', detail: 'C', agent: 'fix' }]);
	});
});
