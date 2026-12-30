/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Resume at Reset for one chat (acp/quotaResume.ts): the quota notice's button
// starts the wait, the notice says until when and offers Cancel Resume, and at
// the reset the failed turn's prompt is sent again, as Retry sends it.

import * as vscode from 'vscode';
import type { ChatTranscript } from '../../acp/chatTranscript';
import type { TurnErrorInfo } from '../../acp/errors';
import { resetFromQuota, ResumeWait, resumeTime } from '../../acp/quotaResume';
import { resetTime, turnErrorNotice, type TurnErrorNotice } from '../chatStatus';
import type { ChatControllerOptions } from './chatOptions';

export class ChatResume {

	private readonly wait = new ResumeWait({ now: () => Date.now(), setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: timer => clearTimeout(timer as NodeJS.Timeout) });
	private noticeId: string | undefined;
	/** The failure the latest notice reports, with the reset time once it is known. */
	private failure: { readonly id: string; readonly error: TurnErrorInfo } | undefined;

	constructor(
		private readonly transcript: ChatTranscript,
		private readonly host: {
			isBusy(): boolean;
			/** Settles when the chat is no longer busy, or is disposed. */
			untilNotBusy(): Promise<void>;
			/** Sends the failed turn's prompt again, as the notice's Retry does. */
			retry(): void;
			fireActivity(): void;
		},
		private readonly options: Pick<ChatControllerOptions, 'usage'> = {},
	) { }

	/** When this chat sends its turn again by itself, in ms since the epoch; undefined when it does not wait. */
	get resumesAt(): number | undefined {
		// A new turn, or a chat started over, took the notice's buttons: the wait went with them.
		if (this.noticeId !== undefined && !this.transcript.noticeOffering(this.noticeId, 'cancelResume')) {
			this.stop();
		}
		return this.wait.at;
	}

	/**
	 * A turn failed, and notice `id` says so. A quota failure whose message gave no reset time
	 * (the CLI's usually gives none) gets it from the account's quota reading, when that shows the
	 * model's quota used up: the notice then names the time and offers Resume at Reset.
	 */
	async turnFailed(id: string, notice: TurnErrorNotice): Promise<void> {
		this.failure = { id, error: notice.error };
		const error = notice.error;
		if (error.kind !== 'quota' || error.resetsAt !== undefined) {
			return;
		}
		// Read anew: a reading from before the failure would not show the quota used up.
		const reading = await this.options.usage?.()?.refresh(true).catch(() => undefined);
		const resetsAt = reading?.kind === 'ok' ? resetFromQuota(error.model, reading.quota, Date.now()) : undefined;
		if (resetsAt === undefined || this.failure?.id !== id) {
			return;
		}
		const known = turnErrorNotice({ ...error, resetsAt });
		if (this.transcript.updateNotice(id, 'retry', known.text, known.actions)) {
			this.failure = { id, error: known.error };
		}
	}

	/** Resume at Reset, pressed on notice `id`. */
	start(id: string): void {
		const at = this.failure?.id === id ? resumeTime(this.failure.error, Date.now()) : undefined;
		if (at === undefined) {
			// The reset has passed since the notice was shown: send it now.
			if (this.transcript.noticeOffering(id, 'resumeAtReset')) {
				this.host.retry();
			}
			return;
		}
		if (!this.transcript.setNoticeWaiting(id, vscode.l10n.t("Sends your message again at {0}, while this window stays open.", resetTime(at, Date.now())))) {
			return;
		}
		this.noticeId = id;
		this.wait.start(at, () => this.resume(id));
		this.host.fireActivity();
	}

	/** Cancel Resume, pressed on notice `id`. */
	cancel(id: string): void {
		if (id === this.noticeId && this.transcript.setNoticeWaiting(id, undefined)) {
			this.stop();
			this.host.fireActivity();
		}
	}

	private resume(id: string): void {
		// Only while the notice still stands as it did: a turn sent since, by anyone, took its buttons and what it said it waits for.
		if (!this.transcript.noticeOffering(id, 'cancelResume')) {
			this.noticeId = undefined;
			this.host.fireActivity();
			return;
		}
		if (this.host.isBusy()) {
			// Other work, such as Compact, has the chat: the message goes once it is done. The notice
			// stays as it is meanwhile, so Cancel Resume still calls the wait off.
			void this.host.untilNotBusy().then(() => {
				if (this.noticeId === id) {
					this.resume(id);
				}
			});
			return;
		}
		this.noticeId = undefined;
		this.transcript.setNoticeWaiting(id, undefined);
		this.host.retry();
		this.host.fireActivity();
	}

	private stop(): void {
		this.wait.cancel();
		this.noticeId = undefined;
	}

	dispose(): void {
		this.stop();
	}
}
