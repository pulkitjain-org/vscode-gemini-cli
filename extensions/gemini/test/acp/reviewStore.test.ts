/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, rmSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localProject, newLocalReview, reviewKeepMs, ReviewStore } from '../../src/acp/reviewStore';

const review = (iid: number) => ({
	project: 'vca/cms-vca2', iid, title: `MR ${iid}`, url: `u/${iid}`, author: 'hh', source: 'feature', target: 'develop',
	repository: '/repo', remote: 'origin', summary: '', state: 'ready' as const, draft: { comments: [], replies: [] }, rev: 1,
});

describe('review store', () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('drops commit ids that are not ids from a review\'s file, which can be edited and whose ids go to git', async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reviews-'));
		const store = new ReviewStore(dir);
		const good = { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), startSha: 'a'.repeat(40) };
		await store.save({ ...review(1), refs: good });
		await store.save({ ...review(2), refs: { ...good, headSha: '--output=/tmp/x' } });
		expect([(await store.get('vca/cms-vca2', 1))?.refs, (await store.get('vca/cms-vca2', 2))?.refs, (await store.list()).map(r => !!r.refs).sort()])
			.toEqual([good, undefined, [false, true]]);
	});

	it('keeps each review until it is removed or two weeks untouched, the last changed first', async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reviews-'));
		let t = Date.parse('2026-10-01T09:00:00Z');
		const store = new ReviewStore(dir, () => new Date(t));
		await store.save(review(12));
		t += 1000;
		const second = await store.save(review(9558));
		t += 1000;
		const again = await store.save({ ...second, summary: 'Ready' });
		expect(again.createdAt).toBe(second.createdAt);
		expect((await store.list()).map(r => [r.iid, r.summary])).toEqual([[9558, 'Ready'], [12, '']]);
		expect(await store.get('vca/cms-vca2', 12)).toMatchObject({ iid: 12, updatedAt: '2026-10-01T09:00:00.000Z' });
		await store.remove('vca/cms-vca2', 12);
		expect(await store.get('vca/cms-vca2', 12)).toBeUndefined();
		t += reviewKeepMs + 1;
		expect(await store.list()).toEqual([]);
		expect(await store.get('vca/cms-vca2', 9558)).toBeUndefined();
	});

	it('moves an unreadable review aside, and leaves no temporary file behind', async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reviews-'));
		const store = new ReviewStore(dir);
		await store.save(review(12));
		await writeFile(path.join(dir, 'broken-1.json'), '{');
		expect((await store.list()).map(r => r.iid)).toEqual([12]);
		expect((await readdir(dir)).sort()).toEqual(['broken-1.json.broken', 'vca_cms-vca2-12.json']);
	});

	it('keeps a second reader\'s review under a project no GitLab project can have, and finds it again', async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reviews-'));
		const store = new ReviewStore(dir);
		const refs = { baseSha: 'b'.repeat(40), headSha: 'c'.repeat(40) };
		const ofAgent = await store.save(newLocalReview({ agent: 'a1', folder: '/copies/a1', repository: '/repo', title: 'Add a limit', branch: 'task/limit' }, refs));
		const mine = await store.save(newLocalReview({ folder: '/repo', repository: '/repo', title: 'repo' }, refs));
		expect({
			agent: { project: ofAgent.project, iid: ofAgent.iid, local: ofAgent.local, source: ofAgent.source, target: ofAgent.target, refs: ofAgent.refs, state: ofAgent.state },
			mine: { project: mine.project, local: mine.local },
			found: [(await store.get(localProject({ agent: 'a1' }), 1))?.title, (await store.get(localProject({ folder: '/repo' }), 1))?.title, (await store.list()).length],
		}).toEqual({
			agent: { project: 'local:a1', iid: 1, local: { folder: '/copies/a1', agent: 'a1' }, source: 'task/limit', target: 'bbbbbbb', refs: { ...refs, startSha: refs.baseSha }, state: 'reviewing' },
			mine: { project: 'local:mine:/repo', local: { folder: '/repo' } },
			found: ['Add a limit', 'repo', 2],
		});
	});
});
