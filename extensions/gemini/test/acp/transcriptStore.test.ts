/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatTranscript, TranscriptItem } from '../../src/acp/chatTranscript';
import { TranscriptStore, serializeChanges } from '../../src/acp/transcriptStore';

describe('TranscriptStore', () => {
	const dirs: string[] = [];

	afterEach(async () => {
		await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true })));
	});

	async function store() {
		const dir = await mkdtemp(path.join(tmpdir(), 'transcripts-'));
		dirs.push(dir);
		return { dir, store: new TranscriptStore(path.join(dir, 'agents')) };
	}

	it('gives back what was saved', async () => {
		const { store: s } = await store();
		const items: TranscriptItem[] = [
			{ id: 'item-0', kind: 'user', text: 'hi', attachments: [{ kind: 'file', label: 'a.ts', path: '/a.ts' }] },
			{ id: 'item-1', kind: 'agent', text: 'hello' },
			{ id: 'tool-1', kind: 'toolCall', title: 'Read a.ts', toolKind: 'read', status: 'completed', locations: [{ path: '/a.ts' }], details: [] },
		];
		await s.save('a1', { items, changes: [] });
		expect((await s.load('a1')).items).toEqual(items);
		expect(await s.load('other')).toEqual({ items: [], changes: [] });
	});

	it('takes the wait for the quota\'s reset off a notice, since its timer and its prompt were the old window\'s', async () => {
		const { store: s } = await store();
		void s.save('a1', {
			items: [
				{ id: 'n1', kind: 'notice', severity: 'error', text: 'Quota used up.', actions: ['cancelResume', 'retry', 'switchModel'], note: 'Sends your message again at 3:00 PM.' },
				{ id: 'n2', kind: 'notice', severity: 'error', text: 'Quota used up.', actions: ['resumeAtReset', 'retry'] },
				{ id: 'n3', kind: 'notice', severity: 'info', text: 'Stopped.' },
			],
			changes: [],
		});
		expect((await s.load('a1')).items).toEqual([
			{ id: 'n1', kind: 'notice', severity: 'error', text: 'Quota used up.', actions: ['retry', 'switchModel'] },
			{ id: 'n2', kind: 'notice', severity: 'error', text: 'Quota used up.', actions: ['retry'] },
			{ id: 'n3', kind: 'notice', severity: 'info', text: 'Stopped.' },
		]);
	});

	it('settles requests and tool calls that were still open', async () => {
		const { store: s } = await store();
		void s.save('a1', {
			items: [
				{ id: 'p1', kind: 'permission', title: 'Write', options: [], diffPaths: [] },
				{ id: 'tool-1', kind: 'toolCall', title: 'Edit', toolKind: 'edit', status: 'in_progress', locations: [], details: [] },
				{ id: 'c1', kind: 'compact', state: 'running' },
				{ id: 'c2', kind: 'compact', state: 'done', from: 's1', to: 's2' },
			],
			changes: [],
		});
		// Loading waits for the save. A compact the quit cut short left the chat on its session.
		expect((await s.load('a1')).items).toMatchObject([{ answer: { kind: 'cancelled' } }, { status: 'failed' }, { state: 'failed' }, { state: 'done', from: 's1', to: 's2' }]);
	});

	it('keeps the last items and cuts long text', async () => {
		const { store: s } = await store();
		const items: TranscriptItem[] = Array.from({ length: 400 }, (_, i) => ({ id: `item-${i}`, kind: 'agent', text: i === 399 ? 'x'.repeat(30_000) : `m${i}` }));
		await s.save('a1', { items, changes: [] });
		const loaded = (await s.load('a1')).items;
		expect(loaded).toHaveLength(300);
		expect(loaded[0].id).toBe('item-100');
		expect((loaded.at(-1) as { text: string }).text.length).toBe(20_001);
	});

	it('ignores unreadable files and bad items', async () => {
		const { dir, store: s } = await store();
		await s.save('a1', { items: [], changes: [] });
		await writeFile(path.join(dir, 'agents', 'a1.json'), '{not json');
		expect(await s.load('a1')).toEqual({ items: [], changes: [] });
		await writeFile(path.join(dir, 'agents', 'a1.json'), JSON.stringify({ version: 1, items: [{ id: 'x', kind: 'agent', text: 'ok' }, { id: 'y', kind: 'agent' }, null] }));
		expect(await s.load('a1')).toEqual({ items: [{ id: 'x', kind: 'agent', text: 'ok' }], changes: [] });
	});

	it('cleans the CLI\'s replay markers out of a version 1 chat', async () => {
		const { dir, store: s } = await store();
		await s.save('a1', { items: [], changes: [] });
		await writeFile(path.join(dir, 'agents', 'a1.json'), JSON.stringify({ version: 1, items: [
			{ id: 'a', kind: 'user', text: 'Fix it' },
			{ id: 'b', kind: 'agent', text: '[Thought: true][Function Call: replace]' },
			{ id: 'c', kind: 'user', text: '[Function Response: run_shell_command]' },
			{ id: 'd', kind: 'agent', text: '[Thought: true]Fixed the total.[Function Call: replace]' },
			{ id: 'e', kind: 'agent', text: '[x] is a checkbox' },
		], changes: [] }));
		expect((await s.load('a1')).items).toEqual([
			{ id: 'a', kind: 'user', text: 'Fix it' },
			{ id: 'd', kind: 'agent', text: 'Fixed the total.' },
			{ id: 'e', kind: 'agent', text: '[x] is a checkbox' },
		]);
	});

	it('moves a chat of another version, or one that is not JSON, aside instead of writing over it', async () => {
		const { dir, store: s } = await store();
		const agents = path.join(dir, 'agents');
		const newer = JSON.stringify({ version: 3, items: [{ id: 'x', kind: 'agent', text: 'from a newer GeminiCode' }], changes: [] });
		await s.save('a1', { items: [], changes: [] });
		await writeFile(path.join(agents, 'a1.json'), newer);
		expect(await s.load('a1')).toEqual({ items: [], changes: [] });
		await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'new chat' }], changes: [] });
		await writeFile(path.join(agents, 'a2.json'), '{ half');
		expect(await s.load('a2')).toEqual({ items: [], changes: [] });
		expect((await readdir(agents)).sort()).toEqual(['a1.json', 'a1.json.broken', 'a2.json.broken']);
		expect(await readFile(path.join(agents, 'a1.json.broken'), 'utf8')).toBe(newer);
	});

	it('tells its caller of a write that fails, and keeps saving the others', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'transcripts-'));
		try {
			const errors: unknown[] = [];
			const s = new TranscriptStore(path.join(dir, 'agents'), err => errors.push(err));
			await s.save('a1', { items: [], changes: [] });
			await chmod(path.join(dir, 'agents'), 0o500);
			await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'lost' }], changes: [] });
			await chmod(path.join(dir, 'agents'), 0o700);
			expect(errors).toHaveLength(1);
			await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'kept' }], changes: [] });
			expect((await s.load('a1')).items).toEqual([{ id: 'item-0', kind: 'agent', text: 'kept' }]);
			expect((await readdir(path.join(dir, 'agents'))).filter(name => name.endsWith('.tmp'))).toEqual([]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('deletes an agent\'s conversation', async () => {
		const { store: s } = await store();
		await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'hi' }], changes: [{ path: '/a.ts', created: true, original: '', added: 1, removed: 0 }] });
		expect((await s.load('a1')).changes).toHaveLength(1);
		await s.delete('a1');
		expect(await s.load('a1')).toEqual({ items: [], changes: [] });
	});

	it('writes the changes file a file at a time, as the same JSON', () => {
		const files = [
			{ path: '/w/a.ts', created: false, original: 'one\n"two"', agentText: 'three', added: 1, removed: 1, editedAt: 5 },
			{ path: '/w/b.ts', created: true, added: 2, removed: 0 },
		];
		const pieces = [...serializeChanges({ version: 1, files })];
		expect([pieces.join(''), pieces.length, [...serializeChanges({ version: 1, files: [] })].join('')]).toEqual([JSON.stringify({ version: 1, files }), 4, '{"version":1,"files":[]}']);
	});

	it('keeps the changed files\' texts in a file of their own, written only when they change, so the chat file stays small', async () => {
		const { dir, store: s } = await store();
		const changes = Array.from({ length: 300 }, (_, i) => ({ path: `/w/f${i}.ts`, created: false, original: 'x'.repeat(30_000), agentText: 'y'.repeat(30_000), added: 1, removed: 1, editedAt: 5 }));
		await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'hi' }], changes });
		const chat = path.join(dir, 'agents', 'a1.json');
		const texts = path.join(dir, 'agents', 'a1.changes.json');
		const writtenAt = (await stat(texts)).mtimeMs;
		expect((await stat(chat)).size).toBeLessThan(1024 * 1024);
		expect((await stat(texts)).size).toBeGreaterThan(300 * 60_000);
		expect((await s.load('a1')).changes).toEqual(changes);
		// The same texts again: the chat file is written, the texts are not.
		await new Promise(resolve => setTimeout(resolve, 20));
		await s.save('a1', { items: [{ id: 'item-0', kind: 'agent', text: 'hi again' }], changes });
		expect((await stat(texts)).mtimeMs).toBe(writtenAt);
		expect((await s.load('a1')).items[0]).toMatchObject({ text: 'hi again' });
		// A chat from before the texts' file still carries them itself.
		await rm(texts);
		expect((await s.load('a1')).changes.map(file => file.path)).toEqual(changes.map(file => file.path));
		expect((await s.load('a1')).changes[0].original).toBeUndefined();
	});
});

describe('ChatTranscript.restore', () => {
	it('shows saved items and numbers new ones after them', () => {
		const transcript = new ChatTranscript();
		let resets = 0;
		transcript.onDidReset(() => resets++);
		transcript.restore([{ id: 'item-7', kind: 'user', text: 'hi' }, { id: 'tool-x', kind: 'toolCall', title: 't', toolKind: undefined, status: 'completed', locations: [], details: [] }]);
		transcript.addNotice('later');
		expect(resets).toBe(1);
		expect(transcript.items.map(i => i.id)).toEqual(['item-7', 'tool-x', 'item-8']);
	});

	it('drops Undo and Retry from a reloaded conversation, but keeps that changes were undone', async () => {
		const items: TranscriptItem[] = [
			{ id: 'item-1', kind: 'turnEnd', durationMs: 5, files: 1, undo: 'undone' },
			{ id: 'item-2', kind: 'turnEnd', durationMs: 5, files: 2, undo: 'available', retry: true },
		];
		const dir = await mkdtemp(path.join(tmpdir(), 'transcripts-'));
		try {
			const store = new TranscriptStore(dir);
			await store.save('a1', { items, changes: [] });
			expect((await store.load('a1')).items).toEqual([items[0], { id: 'item-2', kind: 'turnEnd', durationMs: 5, files: 2 }]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('ends a turn with how long it took and when, and keeps that across a reload', async () => {
		const transcript = new ChatTranscript(() => 9000);
		transcript.addPrompt('hi');
		transcript.addTurnEnd(12_345.6);
		expect(transcript.items.at(-1)).toEqual({ id: 'item-1', kind: 'turnEnd', durationMs: 12_346, at: 9000 });
		const dir = await mkdtemp(path.join(tmpdir(), 'transcripts-'));
		try {
			const store = new TranscriptStore(dir);
			await store.save('a1', { items: transcript.items, changes: [] });
			expect((await store.load('a1')).items).toEqual(transcript.items);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

		it('starts a new message after the restored ones', () => {
		const transcript = new ChatTranscript();
		transcript.restore([{ id: 'item-0', kind: 'agent', text: 'old' }]);
		transcript.addPrompt('again');
		transcript.apply({ kind: 'text', role: 'agent', text: 'new' });
		expect(transcript.items.map(i => i.kind === 'agent' || i.kind === 'user' ? i.text : '')).toEqual(['old', 'again', 'new']);
	});
});
