/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { resetFromQuota, resumeCheckMs, resumeMarginMs, resumeTime, ResumeWait, type ResumeClock } from '../../src/acp/quotaResume';

/** A clock a test moves by hand; its timers fire as it passes them. */
function clock(start: number) {
	let now = start;
	let next = 0;
	const timers = new Map<number, { at: number; run: () => void }>();
	const it: ResumeClock & { advance(ms: number): void; jump(ms: number): void; pending(): number } = {
		now: () => now,
		setTimeout: (run, ms) => { timers.set(++next, { at: now + ms, run }); return next; },
		clearTimeout: timer => { timers.delete(timer as number); },
		advance(ms) {
			const end = now + ms;
			for (; ;) {
				const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) {
					break;
				}
				timers.delete(due[0]);
				now = due[1].at;
				due[1].run();
			}
			now = end;
		},
		// As a machine that slept: the clock moves, and no timer fired meanwhile.
		jump(ms) { now += ms; },
		pending: () => timers.size,
	};
	return it;
}

describe('when a failed turn can resume by itself', () => {
	it('is a little after the reset the CLI reported, for a quota failure whose reset is still ahead, and never otherwise', () => {
		const now = 1_000_000;
		expect([
			resumeTime({ kind: 'quota', resetsAt: now + 60_000 }, now),
			resumeTime({ kind: 'quota', resetsAt: now }, now), resumeTime({ kind: 'quota', resetsAt: now - 1 }, now), resumeTime({ kind: 'quota' }, now),
			resumeTime({ kind: 'network', resetsAt: now + 60_000 }, now), resumeTime(undefined, now),
		]).toEqual([now + 60_000 + resumeMarginMs, undefined, undefined, undefined, undefined, undefined]);
	});
});

describe('the reset time from the quota reading', () => {
	it('is the failed model\'s, when its quota is used up and the reset is ahead; a model with quota left failed on another limit', () => {
		const now = Date.parse('2026-12-29T09:00:00Z');
		const quota = [{ model: 'pro', used: 1, resetTime: '2026-12-29T20:39:00Z' }, { model: 'flash', used: 0.6, resetTime: '2026-12-29T20:39:00Z' }, { model: 'lite', used: 1 }, { model: 'old', used: 1, resetTime: '2026-12-29T08:00:00Z' }, { model: 'odd', used: 1, resetTime: 'soon' }];
		expect(['pro', 'flash', 'lite', 'old', 'odd', 'auto', undefined].map(model => resetFromQuota(model, quota, now)).concat(resetFromQuota('pro', undefined, now)))
			.toEqual([Date.parse('2026-12-29T20:39:00Z'), undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});
});

describe('the wait for the reset', () => {
	it('runs once when the clock reaches the time, and says until then when that is', () => {
		const c = clock(0);
		const wait = new ResumeWait(c);
		const ran: number[] = [];
		wait.start(3 * 60 * 60_000, () => ran.push(c.now()));
		const during = wait.at;
		c.advance(3 * 60 * 60_000 - 1);
		const before = [...ran];
		c.advance(1);
		c.advance(60 * 60_000);
		expect({ during, before, ran, after: wait.at, pending: c.pending() }).toEqual({ during: 3 * 60 * 60_000, before: [], ran: [3 * 60 * 60_000], after: undefined, pending: 0 });
	});

	it('catches up within one check after the machine slept past the time', () => {
		const c = clock(0);
		const wait = new ResumeWait(c);
		const ran: number[] = [];
		wait.start(60 * 60_000, () => ran.push(c.now()));
		c.jump(5 * 60 * 60_000);
		c.advance(resumeCheckMs);
		expect([ran.length, ran[0] <= 5 * 60 * 60_000 + resumeCheckMs]).toEqual([1, true]);
	});

	it('never runs once cancelled, runs at once for a time already past, and a new wait replaces the old', () => {
		const c = clock(1_000);
		const wait = new ResumeWait(c);
		const ran: string[] = [];
		wait.start(5_000, () => ran.push('cancelled'));
		wait.cancel();
		const cancelled = [wait.at, c.pending()];
		wait.start(500, () => ran.push('past'));
		wait.start(9_000, () => ran.push('first'));
		wait.start(2_000, () => ran.push('second'));
		c.advance(60_000);
		expect({ cancelled, ran }).toEqual({ cancelled: [undefined, 0], ran: ['past', 'second'] });
	});
});
