/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Resume at Reset: a turn that failed because the quota is used up is sent
// again when the quota resets, at the time the CLI reported. It is the one
// timed continuation GeminiCode has: of work a person started, on their
// click, cancellable, and only while the window is open, since the wait is a
// timer here and nothing else. Editor-free; chatResume.ts ties it to a chat.

/** How long after the reported reset the turn is sent again: the reset is to the second, the service's clock is not ours. */
export const resumeMarginMs = 30_000;

/** How often a wait looks at the clock. A timer set for hours fires late after the machine slept; a short one catches up within this. */
export const resumeCheckMs = 60_000;

/**
 * When a failed turn can be sent again by itself: only a quota failure whose reset time the CLI
 * reported and that is still ahead. Without a reported time there is nothing to wait for.
 */
export function resumeTime(error: { readonly kind: string; readonly resetsAt?: number } | undefined, now: number): number | undefined {
	return error?.kind === 'quota' && error.resetsAt !== undefined && error.resetsAt > now ? error.resetsAt + resumeMarginMs : undefined;
}

/** A model's share of today's quota at or above this is used up: the failure is the day's quota, and its reset is the one to wait for. */
const usedUpShare = 0.99;

/**
 * When the failed model's quota resets, from the account's quota reading, for a failure whose own
 * message gave no time (the CLI's usually gives none). Only when the reading shows that model's
 * quota used up and a reset still ahead: a model with quota left failed on some other limit, such
 * as requests a minute, and the day's reset says nothing about that one.
 */
export function resetFromQuota(model: string | undefined, quota: readonly { readonly model: string; readonly used: number; readonly resetTime?: string }[] | undefined, now: number): number | undefined {
	const entry = model === undefined ? undefined : quota?.find(each => each.model === model);
	const resetsAt = entry?.resetTime && entry.used >= usedUpShare ? Date.parse(entry.resetTime) : NaN;
	return Number.isFinite(resetsAt) && resetsAt > now ? resetsAt : undefined;
}

/** The timers a wait uses, so a test can stand in for them. */
export interface ResumeClock {
	now(): number;
	setTimeout(run: () => void, ms: number): unknown;
	clearTimeout(timer: unknown): void;
}

/** One wait for a time, by the clock and not by a count of milliseconds. */
export class ResumeWait {

	private timer: unknown;
	private target: number | undefined;

	constructor(private readonly clock: ResumeClock) { }

	/** When the wait ends, in ms since the epoch; undefined when nothing waits. */
	get at(): number | undefined {
		return this.target;
	}

	/** Waits until `at`, then calls `run` once. Replaces a wait already going. */
	start(at: number, run: () => void): void {
		this.cancel();
		this.target = at;
		const check = () => {
			const left = at - this.clock.now();
			if (left <= 0) {
				this.target = undefined;
				this.timer = undefined;
				run();
			} else {
				this.timer = this.clock.setTimeout(check, Math.min(left, resumeCheckMs));
			}
		};
		check();
	}

	cancel(): void {
		if (this.timer !== undefined) {
			this.clock.clearTimeout(this.timer);
		}
		this.timer = undefined;
		this.target = undefined;
	}
}
