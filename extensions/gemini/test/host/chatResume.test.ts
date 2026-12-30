/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import { ChatTranscript } from '../../src/acp/chatTranscript';
import { resumeMarginMs } from '../../src/acp/quotaResume';
import { ChatResume } from '../../src/host/chat/chatResume';
import { turnErrorNotice } from '../../src/host/chatStatus';

const start = new Date(2026, 11, 29, 9, 0).getTime();
const hour = 60 * 60_000;

/** A chat whose last turn failed on quota that resets `resetsIn` from now (or with no reset time), and its Resume at Reset. */
function chat(resetsIn: number | undefined, quota?: readonly { model: string; used: number; resetTime?: string }[]) {
	const transcript = new ChatTranscript();
	const error = turnErrorNotice({ kind: 'quota', message: 'quota', model: 'gemini-3-pro', ...resetsIn !== undefined ? { resetsAt: start + resetsIn } : {} }, start);
	transcript.addNotice(error.text, 'error', error.actions);
	const log: string[] = [];
	const state = { busy: false, free: () => undefined as void };
	const untilNotBusy = () => new Promise<void>(resolve => state.free = () => {
		state.busy = false;
		resolve();
	});
	const resume = new ChatResume(transcript, { isBusy: () => state.busy, untilNotBusy, retry: () => log.push(`retry at +${Date.now() - start}`), fireActivity: () => log.push('activity') },
		{ usage: () => quota ? { refresh: async () => ({ kind: 'ok' as const, quota, at: start }) } as never : undefined });
	const notice = () => transcript.items.flatMap(item => item.kind === 'notice' ? [{ actions: item.actions, note: item.note }] : [])[0];
	const id = transcript.items[0].id;
	const failed = resume.turnFailed(id, error);
	return { transcript, resume, log, state, notice, id, failed };
}

describe('Resume at Reset', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(start);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('is offered first on a quota failure with a reset time ahead, and not without one', () => {
		expect([chat(2 * hour).notice().actions, chat(undefined).notice().actions, chat(-hour).notice().actions]).toEqual([['resumeAtReset', 'retry', 'switchModel'], ['retry', 'switchModel'], ['retry', 'switchModel']]);
	});

	it('takes the reset time from the account\'s quota reading when the failure gave none, only for the failed model with its quota used up', async () => {
		const at = new Date(start + 3 * hour).toISOString();
		const usedUp = chat(undefined, [{ model: 'gemini-3-flash', used: 1, resetTime: at }, { model: 'gemini-3-pro', used: 1, resetTime: at }]);
		const quotaLeft = chat(undefined, [{ model: 'gemini-3-pro', used: 0.6, resetTime: at }]);
		const otherModel = chat(undefined, [{ model: 'gemini-3-flash', used: 1, resetTime: at }]);
		const movedOn = chat(undefined, [{ model: 'gemini-3-pro', used: 1, resetTime: at }]);
		movedOn.transcript.clearNoticeActions();
		await Promise.all([usedUp.failed, quotaLeft.failed, otherModel.failed, movedOn.failed]);
		usedUp.resume.start(usedUp.id);
		expect({
			usedUp: [usedUp.transcript.items[0].kind === 'notice' && usedUp.transcript.items[0].text, usedUp.resume.resumesAt],
			others: [quotaLeft.notice().actions, otherModel.notice().actions, movedOn.notice().actions],
		}).toEqual({
			usedUp: ['Quota used up for gemini-3-pro. It resets at 12:00 PM.', start + 3 * hour + resumeMarginMs],
			others: [['retry', 'switchModel'], ['retry', 'switchModel'], undefined],
		});
	});

	it('waits for the reset, says so on the notice with Cancel Resume, then sends the turn again once', () => {
		const c = chat(2 * hour);
		c.resume.start(c.id);
		const waiting = { notice: c.notice(), resumesAt: c.resume.resumesAt, log: [...c.log] };
		vi.advanceTimersByTime(2 * hour);
		const atReset = [...c.log];
		vi.advanceTimersByTime(resumeMarginMs + 60_000);
		vi.advanceTimersByTime(6 * hour);
		expect({ waiting, atReset, log: c.log, after: [c.resume.resumesAt, c.notice()] }).toEqual({
			waiting: {
				notice: { actions: ['cancelResume', 'retry', 'switchModel'], note: 'Sends your message again at 11:00 AM, while this window stays open.' },
				resumesAt: start + 2 * hour + resumeMarginMs, log: ['activity'],
			},
			atReset: ['activity'],
			log: ['activity', `retry at +${2 * hour + resumeMarginMs}`, 'activity'],
			after: [undefined, { actions: ['resumeAtReset', 'retry', 'switchModel'], note: undefined }],
		});
	});

	it('can be cancelled, which puts the notice back and sends nothing', () => {
		const c = chat(2 * hour);
		c.resume.start(c.id);
		c.resume.cancel(c.id);
		vi.advanceTimersByTime(6 * hour);
		expect([c.notice(), c.resume.resumesAt, c.log]).toEqual([{ actions: ['resumeAtReset', 'retry', 'switchModel'], note: undefined }, undefined, ['activity', 'activity']]);
	});

	it('sends nothing when a turn started meanwhile, or after the chat is gone', () => {
		const moved = chat(hour);
		moved.resume.start(moved.id);
		// As a message the user sent themself: the next turn takes the notice's buttons.
		moved.transcript.clearNoticeActions();
		const noLongerWaits = moved.resume.resumesAt;
		const gone = chat(hour);
		gone.resume.start(gone.id);
		gone.resume.dispose();
		vi.advanceTimersByTime(6 * hour);
		expect([noLongerWaits, moved.notice(), moved.log, gone.log, vi.getTimerCount()]).toEqual([undefined, { actions: undefined, note: undefined }, ['activity'], ['activity'], 0]);
	});

	it('waits for a chat that is busy at the reset, such as one compacting, and sends once it is free; Cancel Resume still calls it off meanwhile', async () => {
		const waiting = { actions: ['cancelResume', 'retry', 'switchModel'], note: 'Sends your message again at 10:00 AM, while this window stays open.' };
		const offered = { actions: ['resumeAtReset', 'retry', 'switchModel'], note: undefined };
		const busy = chat(hour);
		busy.resume.start(busy.id);
		busy.state.busy = true;
		const cancelled = chat(hour);
		cancelled.resume.start(cancelled.id);
		cancelled.state.busy = true;
		const moved = chat(hour);
		moved.resume.start(moved.id);
		moved.state.busy = true;
		vi.advanceTimersByTime(2 * hour);
		const atReset = [busy.notice(), [...busy.log]];
		cancelled.resume.cancel(cancelled.id);
		// The work that kept the chat busy was a turn of its own: it took the notice's buttons.
		moved.transcript.clearNoticeActions();
		busy.state.free();
		cancelled.state.free();
		moved.state.free();
		await vi.advanceTimersByTimeAsync(0);
		expect({ atReset, busy: [busy.notice(), busy.log], cancelled: [cancelled.notice(), cancelled.log], moved: [moved.notice(), moved.log] }).toEqual({
			atReset: [waiting, ['activity']],
			busy: [offered, ['activity', `retry at +${2 * hour}`, 'activity']],
			cancelled: [offered, ['activity', 'activity']],
			moved: [{ actions: undefined, note: undefined }, ['activity', 'activity']],
		});
	});

	it('sends at once when the reset passed while the notice stood there', () => {
		const c = chat(hour);
		vi.setSystemTime(start + 2 * hour);
		c.resume.start(c.id);
		expect([c.log, c.resume.resumesAt]).toEqual([[`retry at +${2 * hour}`], undefined]);
	});
});
