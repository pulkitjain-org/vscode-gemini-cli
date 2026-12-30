/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Checkpoints } from '../../src/acp/checkpoints';

const root = path.resolve('/work/app');
const file = (name: string) => path.join(root, name);

describe('Checkpoints', () => {
	it('keeps each file as it was before the turn first edited it', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'one', newText: 'two' }]);
		checkpoints.record([{ path: 'a.ts', oldText: 'two', newText: 'three' }, { path: 'new.ts', oldText: null, newText: 'x' }]);
		expect(checkpoints.running).toBe(2);
		expect(checkpoints.endTurn('t1')).toEqual({ undoable: true, dropped: [] });
		expect(checkpoints.fileCount('t1')).toBe(2);
		expect(checkpoints.plan('t1')).toEqual({
			restores: [
				{ path: file('a.ts'), text: 'one', agentText: 'three' },
				{ path: file('new.ts'), text: undefined, agentText: 'x' },
			],
			laterTurns: 0, editedBetween: [],
		});
	});

	it('puts a file that was there and empty back to empty, where it used to count as made by the turn and was deleted', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: '.gitkeep', oldText: '', newText: 'x' }, { path: 'new.ts', oldText: null, newText: 'x' }]);
		checkpoints.endTurn('t1');
		expect(checkpoints.plan('t1')?.restores.map(restore => restore.text)).toEqual(['', undefined]);
	});

	it('says which files were edited between two of the turns an undo goes back through, and remembers it across a reload', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'v0', newText: 'v1' }, { path: 'b.ts', oldText: 'b0', newText: 'b1' }]);
		checkpoints.endTurn('t1');
		// The user edits a.ts; the next turn starts from their text, and b.ts from the agent's own.
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'v1 and mine', newText: 'v2' }, { path: 'b.ts', oldText: 'b1', newText: 'b2' }]);
		checkpoints.endTurn('t2');
		const again = new Checkpoints(root);
		again.restore(JSON.parse(JSON.stringify(checkpoints.toStored())));
		// Undoing only the later turn puts the user's text back: nothing of theirs goes.
		expect([checkpoints.plan('t1')?.editedBetween, checkpoints.plan('t2')?.editedBetween, checkpoints.plan('t2')?.restores[0].text, again.plan('t1')?.editedBetween])
			.toEqual([[file('a.ts')], [], 'v1 and mine', [file('a.ts')]]);
	});

	it('keeps what a file held before for the ones an undo could not put back, on the turn undone, so it can be tried again', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'a0', newText: 'a1' }, { path: 'b.ts', oldText: 'b0', newText: 'b1' }]);
		checkpoints.endTurn('t1');
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'b.ts', oldText: 'b1', newText: 'b2' }, { path: 'c.ts', oldText: 'c0', newText: 'c1' }]);
		checkpoints.endTurn('t2');
		const forgotten = checkpoints.undone('t1', [file('b.ts')]);
		expect({ forgotten, turns: checkpoints.turnIds, plan: checkpoints.plan('t1'), then: [checkpoints.undone('t1'), checkpoints.turnIds] }).toEqual({
			forgotten: ['t2'], turns: ['t1'],
			plan: { restores: [{ path: file('b.ts'), text: 'b0', agentText: 'b2' }], laterTurns: 0, editedBetween: [] },
			then: [['t1'], []],
		});
	});

	it('undoes later turns along with an earlier one, back to the earliest text', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'v0', newText: 'v1' }]);
		checkpoints.endTurn('t1');
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'v1', newText: 'v2' }, { path: 'b.ts', oldText: 'b0', newText: 'b1' }]);
		checkpoints.endTurn('t2');
		expect(checkpoints.plan('t1')?.restores).toEqual([
			{ path: file('a.ts'), text: 'v0', agentText: 'v2' },
			{ path: file('b.ts'), text: 'b0', agentText: 'b1' },
		]);
		expect(checkpoints.plan('t1')?.laterTurns).toBe(1);
		expect(checkpoints.undone('t2')).toEqual(['t2']);
		// After undoing t2, a.ts is what t1 left, so undoing t1 sees no outside change.
		expect(checkpoints.plan('t1')?.restores).toEqual([{ path: file('a.ts'), text: 'v0', agentText: 'v1' }]);
	});

	it('keeps nothing for turns without edits, and nothing while a turn runs', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		expect(checkpoints.endTurn('t1')).toEqual({ undoable: false, dropped: [] });
		expect(checkpoints.plan('t1')).toBeUndefined();
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'x', newText: 'y' }]);
		checkpoints.endTurn('t2');
		checkpoints.beginTurn();
		expect(checkpoints.plan('t2')).toBeUndefined();
	});

	it('drops the oldest turns and turns too large to keep', () => {
		const checkpoints = new Checkpoints(root, { maxTurns: 2, maxTurnBytes: 10, maxTotalBytes: 1_000_000 });
		for (const id of ['t1', 't2', 't3']) {
			checkpoints.beginTurn();
			checkpoints.record([{ path: `${id}.ts`, oldText: 'x', newText: 'y' }]);
			const ended = checkpoints.endTurn(id);
			expect(ended.dropped).toEqual(id === 't3' ? ['t1'] : []);
		}
		expect(checkpoints.canUndo('t1')).toBe(false);
		expect(checkpoints.canUndo('t2')).toBe(true);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'big.ts', oldText: 'x'.repeat(11), newText: 'y' }]);
		expect(checkpoints.endTurn('t4').undoable).toBe(false);
		// An earlier turn cannot be undone past one that was not kept in full.
		expect(checkpoints.canUndo('t3')).toBe(false);
	});

	it('keeps the oldest turns out past the total size', () => {
		const checkpoints = new Checkpoints(root, { maxTurns: 10, maxTurnBytes: 100, maxTotalBytes: 10 });
		for (const id of ['t1', 't2', 't3']) {
			checkpoints.beginTurn();
			checkpoints.record([{ path: `${id}.ts`, oldText: 'xxxx', newText: 'y' }]);
			checkpoints.endTurn(id);
		}
		expect(checkpoints.turnIds).toEqual(['t2', 't3']);
	});

	it('gives back saved turns, and leaves out malformed ones', () => {
		const checkpoints = new Checkpoints(root);
		checkpoints.beginTurn();
		checkpoints.record([{ path: 'a.ts', oldText: 'v0', newText: 'v1' }, { path: 'new.ts', oldText: null, newText: 'n' }]);
		checkpoints.endTurn('t1');
		const stored = JSON.parse(JSON.stringify(checkpoints.toStored()));
		const again = new Checkpoints(root);
		again.restore({ ...stored, turns: [...stored.turns, { id: 7, before: 'bad' }] });
		expect(again.turnIds).toEqual(['t1']);
		expect(again.plan('t1')).toEqual(checkpoints.plan('t1'));
	});

	it('forgets turns from one on without putting files back, for a chat rewound without its code', () => {
		const checkpoints = new Checkpoints(root);
		for (const id of ['t1', 't2']) {
			checkpoints.beginTurn();
			checkpoints.record([{ path: `${id}.ts`, oldText: 'x', newText: 'y' }]);
			checkpoints.endTurn(id);
		}
		checkpoints.forgetFrom('t2');
		expect(checkpoints.turnIds).toEqual(['t1']);
		expect(checkpoints.plan('t1')?.restores).toEqual([{ path: file('t1.ts'), text: 'x', agentText: 'y' }]);
	});
});
