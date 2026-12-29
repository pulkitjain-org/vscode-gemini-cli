/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The composer's mode and model pickers. A mode the CLI refuses because it
// does not trust the folder offers to trust it, and the chat says when the
// agent switches mode by itself. The mode the chat was in before Plan is kept
// for Approve Plan, which builds in it.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { isModeAllowed } from '../../acp/toolPolicy';
import type { ChatTranscript } from '../../acp/chatTranscript';
import { nextApprovalMode } from '../../acp/chatTurns';
import { setCliDefaultModel } from '../../acp/cliPreferences';
import { geminiDir } from '../../acp/directRequest';
import { AgentError, errorMessage } from '../../acp/errors';
import { containedModeId, sandboxedModeId } from '../../acp/containment';
import { knownModes } from '../../acp/sessionSettings';
import type { FromWebview, ToWebview } from '../chatProtocol';
import { getApprovalPolicy } from '../configuration';
import { rememberModel } from '../modelPreference';
import type { ChatControllerOptions, ChatHost } from './chatOptions';

export type SettingsMessage = Extract<FromWebview, { readonly type: 'setMode' | 'setModel' | 'setCliDefaultModel' }>;

export class ChatSettings implements vscode.Disposable {

	private readonly listeners: { dispose(): void }[];
	/** The last mode other than Plan the session was in. */
	private lastBuildMode: string | undefined;
	private lastPlainMode: string | undefined;

	constructor(
		private readonly service: Pick<ChatHost, 'client' | 'permissions' | 'askToTrust'>,
		private readonly transcript: ChatTranscript,
		private readonly options: Pick<ChatControllerOptions, 'onDidPickModel' | 'project' | 'containment'>,
		private readonly post: (message: ToWebview) => void,
		/** Moves the chat to a new session that is given the conversation so far (`ChatTurn.freshSession`), and whether a turn runs. */
		private readonly session?: { restart(notice: string): Promise<boolean>; busy(): boolean },
	) {
		this.noteMode(service.client.settings.mode?.currentId);
		this.listeners = [
			service.client.onDidChangeModeByAgent(({ from, to, restored }) => {
				const name = (id: string | undefined) => service.client.settings.mode?.available.find(choice => choice.id === id)?.name ?? id ?? '';
				this.transcript.addNotice(restored
					? vscode.l10n.t("Gemini CLI switched to {0} after that approval; {1} is back, as you chose.", name(from), name(to))
					: from === 'plan'
						? vscode.l10n.t("Plan approved, now in {0} mode.", name(to))
						: vscode.l10n.t("The agent switched to {0} mode.", name(to)));
			}),
			service.client.onDidChangeSettings(settings => this.noteMode(settings.mode?.currentId)),
		];
	}

	/** The mode the chat was in before Plan mode, which Approve Plan builds in; unset when it started in Plan. */
	get modeBeforePlan(): string | undefined {
		return this.lastBuildMode;
	}

	/** The last mode that was neither YOLO nor Plan: where ⌘Y goes back to from YOLO. */
	get modeBeforeYolo(): string | undefined {
		return this.lastPlainMode;
	}

	/**
	 * Switches to the next approval mode, as the CLI's Shift+Tab does; the
	 * composer's mode chip shows it. A project's coordinator has no modes to pick.
	 * `busy`: whether a turn runs, which rules some modes out.
	 */
	cycleMode(busy: boolean): void {
		const next = this.options.project ? undefined : nextApprovalMode(this.service.client.settings, busy);
		if (!next) {
			return;
		}
		this.onMessage({ type: 'setMode', id: next });
	}

	/** Switches to YOLO, or back to the mode before it, as the CLI's Ctrl+Y does; nothing where policy or the agent offers no YOLO. */
	toggleYolo(): void {
		const mode = this.service.client.settings.mode;
		if (this.options.project || !mode || !mode.available.some(choice => choice.id === knownModes.yolo) || !isModeAllowed(getApprovalPolicy(), knownModes.yolo)) {
			return;
		}
		// A contained agent's YOLO is the contained one: the shortcut never takes it out of containment.
		this.onMessage({ type: 'setMode', id: mode.currentId === knownModes.yolo ? this.modeBeforeYolo ?? mode.available[0].id : this.options.containment?.on() ? containedModeId : knownModes.yolo });
	}

	/** Picks the session's model in a quick pick, as the composer's model picker does. */
	async pickModel(): Promise<void> {
		const model = this.service.client.settings.model;
		if (!model) {
			void vscode.window.showInformationMessage(vscode.l10n.t("This agent offers no other model."));
			return;
		}
		const picked = await vscode.window.showQuickPick(model.available.map(choice => ({
			label: choice.name,
			description: choice.id === model.currentId ? vscode.l10n.t("Current") : undefined,
			detail: choice.description,
			id: choice.id,
		})), { title: vscode.l10n.t("Switch Model"), placeHolder: vscode.l10n.t("The model this agent's next prompts use") });
		if (picked && picked.id !== model.currentId) {
			this.onMessage({ type: 'setModel', id: picked.id });
		}
	}

	private noteMode(id: string | undefined): void {
		if (id && id !== 'plan') {
			this.lastBuildMode = id;
		}
		if (id && id !== 'plan' && id !== 'yolo') {
			this.lastPlainMode = id;
		}
	}

	onMessage(message: SettingsMessage): void {
		const client = this.service.client;
		switch (message.type) {
			case 'setMode':
				// Containment has its own entries in the picker, and the plain twin of each, picked while in it, leaves it.
				if (message.id === sandboxedModeId) {
					void this.contain(true, true, knownModes.autoEdit);
					break;
				}
				if (message.id === containedModeId) {
					// Whether commands ask in Auto Edit stays as it was: YOLO asks for nothing either way.
					void this.contain(true, !!this.options.containment?.sandboxed(), knownModes.yolo);
					break;
				}
				if ((message.id === knownModes.yolo && this.options.containment?.on()) || (message.id === knownModes.autoEdit && this.options.containment?.sandboxed())) {
					void this.contain(false, false, message.id);
					break;
				}
				void this.change(() => client.setMode(message.id).catch(err => this.offerFolderTrust(err, message.id)), err => refusalText('mode', this.nameOf('mode', message.id), err)).then(() => {
					// Requests that were already waiting are answered as YOLO answers the ones that come next. The picker offers YOLO only where policy allows it.
					if (message.id === 'yolo' && client.settings.mode?.currentId === 'yolo') {
						this.service.permissions.allowPending();
					}
				});
				break;
			case 'setModel':
				void this.change(() => client.setModel(message.id), err => refusalText('model', this.nameOf('model', message.id), err)).then(() => {
					if (client.settings.model?.currentId === message.id) {
						rememberModel(message.id);
						this.options.onDidPickModel?.(message.id);
					}
				});
				break;
			case 'setCliDefaultModel':
				void this.setCliDefault(message.id);
				break;
		}
	}

	/**
	 * The picker's "YOLO, contained" and "Sandboxed" turn containment on, the second with the policy
	 * that runs commands without asking; plain YOLO picked while contained, and plain Auto Edit
	 * picked while sandboxed, turn it off. The CLI reads both settings when a session opens, so a
	 * change of either moves the chat to a new session, in `modeId`. Every other mode leaves
	 * containment as it is.
	 */
	private async contain(on: boolean, sandboxed: boolean, modeId: string): Promise<void> {
		const containment = this.options.containment;
		const client = this.service.client;
		const resync = () => this.post({ type: 'settings', settings: client.settings });
		if (!containment || !this.session) {
			return resync();
		}
		const before = { on: containment.on(), sandboxed: containment.sandboxed() };
		if (on === before.on && sandboxed === before.sandboxed) {
			// In that state already, and back to its mode from another.
			return this.change(() => client.setMode(modeId));
		}
		if (this.session.busy()) {
			this.transcript.addNotice(vscode.l10n.t("Wait for the turn to end before you change containment: it starts a new session."), 'info');
			return resync();
		}
		const refused = await containment.set(on, sandboxed);
		if (refused) {
			this.transcript.addNotice(refused, 'error');
			return resync();
		}
		client.setModeOnNextSession(modeId);
		const started = await this.session.restart(sandboxed
			? vscode.l10n.t("Sandboxed from here: edits and shell commands run without asking, and commands can write only in this agent's copy. One that wants to reach further asks. It does not limit what commands read. The chat continues in a new session that is given the conversation so far.")
			: on
				? modeId === knownModes.yolo
					? vscode.l10n.t("Contained from here: shell commands can write only in this agent's copy, the temp folders and, for git, the repository's .git. Nothing else asks; a command that wants to reach further does. It does not limit what commands read, or the agent's own file edits. The chat continues in a new session that is given the conversation so far.")
					: vscode.l10n.t("No longer sandboxed from here, and still contained: commands ask again, and can write only in this agent's copy. The chat continues in a new session that is given the conversation so far.")
				: modeId === knownModes.yolo
					? vscode.l10n.t("No longer contained from here: in YOLO, nothing asks. The chat continues in a new session that is given the conversation so far.")
					: vscode.l10n.t("No longer sandboxed from here: commands ask again, and run without the sandbox. The chat continues in a new session that is given the conversation so far."));
		if (!started) {
			// Still the old session, which has the settings it opened with: put the record and the file back.
			await containment.set(before.on, before.sandboxed);
			this.transcript.addNotice(vscode.l10n.t("A new session could not start, so containment is as it was."), 'error');
		}
		resync();
	}

	/** Writes the model to the user's CLI settings, where the terminal's /model dialog saves its default, and says so in the chat. */
	private async setCliDefault(modelId: string): Promise<void> {
		const name = this.service.client.settings.model?.available.find(choice => choice.id === modelId)?.name ?? modelId;
		const file = path.join(geminiDir(), 'settings.json');
		try {
			if (await setCliDefaultModel(file, modelId)) {
				this.transcript.addNotice(vscode.l10n.t("The Gemini CLI now starts on {0}, in the terminal too.", name), 'info');
			} else {
				this.transcript.addNotice(vscode.l10n.t("Couldn't write {0}: it isn't valid JSON.", file), 'error');
			}
		} catch (err) {
			this.transcript.addNotice(errorMessage(err), 'error');
		}
	}

	/** The name of mode or model `id`, as the picker shows it. */
	private nameOf(key: 'mode' | 'model', id: string): string {
		return this.service.client.settings[key]?.available.find(choice => choice.id === id)?.name ?? id;
	}

	/** Makes a change to the session's settings; a failure shows in the chat, worded by `refused` (see `refusalText`), and the pickers show what the session has after it. */
	async change(change: () => Promise<void>, refused: (err: unknown) => string = err => vscode.l10n.t("The agent refused the change: {0}", errorMessage(err))): Promise<void> {
		try {
			await change();
		} catch (err) {
			this.transcript.addNotice(refused(err), 'error');
		}
		// Resync the pickers: the change may have failed or been ignored.
		this.post({ type: 'settings', settings: this.service.client.settings });
	}

	dispose(): void {
		for (const listener of this.listeners) {
			listener.dispose();
		}
	}

	/**
	 * When the CLI refused a mode because it does not trust the folder, asks
	 * the user to trust it, as the CLI's own terminal does, and switches to the
	 * mode once the agent restarts. Rethrows anything else.
	 */
	private async offerFolderTrust(err: unknown, modeId: string): Promise<void> {
		if (!(err instanceof AgentError) || err.info.kind !== 'untrusted-folder') {
			throw err;
		}
		const folder = this.service.client.cwd;
		const modeName = this.service.client.settings.mode?.available.find(choice => choice.id === modeId)?.name ?? modeId;
		if (!await this.service.askToTrust(folder)) {
			this.transcript.addNotice(vscode.l10n.t("{0} mode needs a trusted folder.", modeName), 'info');
			return;
		}
		this.service.client.setModeOnNextSession(modeId);
		this.transcript.addNotice(vscode.l10n.t("Folder trusted. The agent switches to {0} mode when it restarts, once no agent is working.", modeName), 'info');
	}
}

/**
 * What the chat says when the agent refused the switch to mode or model
 * `name`: a sentence for each known cause, else its own message framed.
 * A mode refused for an untrusted folder is offered trust instead (`offerFolderTrust`).
 */
export function refusalText(key: 'mode' | 'model', name: string, err: unknown): string {
	const kind = err instanceof AgentError ? err.info.kind : undefined;
	if (kind === 'agent-restarted') {
		return key === 'mode'
			? vscode.l10n.t("The agent restarted before it could switch to {0} mode. Pick it again.", name)
			: vscode.l10n.t("The agent restarted before it could switch to {0}. Pick it again.", name);
	}
	if (kind === 'network') {
		return key === 'mode'
			? vscode.l10n.t("Can't reach Google to switch to {0} mode. Check your connection, VPN or proxy.", name)
			: vscode.l10n.t("Can't reach Google to switch to {0}. Check your connection, VPN or proxy.", name);
	}
	return key === 'mode'
		? vscode.l10n.t("The agent refused the switch to {0} mode: {1}", name, errorMessage(err))
		: vscode.l10n.t("The agent refused the switch to {0}: {1}", name, errorMessage(err));
}

/** `gemini.chat.sendWith`: whether ⌘Return (Ctrl+Enter elsewhere) sends, and Return makes a new line. */
export function sendsWithCmdEnter(): boolean {
	return vscode.workspace.getConfiguration('gemini').get<string>('chat.sendWith', 'enter') === 'cmdEnter';
}

/** Calls `listener` with the new value when `gemini.chat.sendWith` changes. */
export function onDidChangeSendWith(listener: (cmdEnter: boolean) => void): vscode.Disposable {
	return vscode.workspace.onDidChangeConfiguration(e => {
		if (e.affectsConfiguration('gemini.chat.sendWith')) {
			listener(sendsWithCmdEnter());
		}
	});
}
