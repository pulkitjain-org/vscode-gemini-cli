/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A chat's permission requests: each shows as a card in the transcript, with
// the request's first proposed edit opened while the chat is in view, and a
// warning when another agent has unreviewed changes in a file it edits.
// Allowed for This Session lists the command prefixes the user stopped being
// asked about.

import * as vscode from 'vscode';
import type { ChatTranscript, OtherAgentChanges } from '../../acp/chatTranscript';
import { diffsOf } from '../../acp/chatTurns';
import type { PendingPermission, PermissionBroker, PermissionEvent } from '../../acp/permissions';
import type { FromWebview } from '../chatProtocol';
import type { ChatControllerOptions } from './chatOptions';
import type { ChatFileLinks } from './chatFiles';
import { asksWhenContained, wantsOutOfSandbox } from '../../acp/containment';
import { knownModes } from '../../acp/sessionSettings';

export type PermissionMessage = Extract<FromWebview, { readonly type: 'permission' }>;

export class ChatPermissions {

	constructor(
		private readonly broker: PermissionBroker,
		private readonly transcript: ChatTranscript,
		private readonly files: ChatFileLinks,
		private readonly options: Pick<ChatControllerOptions, 'isShown' | 'sharedFiles' | 'containment'>,
		/** The session's mode, for what a request means there. */
		private readonly mode: () => string | undefined = () => undefined,
	) { }

	/** The tool calls a request was made for: a contained agent's command among them may have run with more than the sandbox gives. */
	private readonly asked = new Set<string>();

	/** Whether tool call `id`, a shell command of a contained agent, ran with nothing asked: in the sandbox as it is. */
	ranSandboxed(id: string): boolean {
		return !!this.options.containment?.on() && !this.asked.has(id);
	}

	/** The other agents with unreviewed changes in any of `paths`, once each. */
	othersChanging(paths: readonly string[]): readonly OtherAgentChanges[] {
		const shared = this.options.sharedFiles;
		if (!shared || !paths.length) {
			return [];
		}
		const others = new Map<string, OtherAgentChanges>();
		for (const filePath of paths) {
			for (const other of shared.others(filePath)) {
				others.set(other.agent, other);
			}
		}
		return [...others.values()];
	}

	/** Shows a request, or how it was answered, in the transcript. */
	apply(event: PermissionEvent): void {
		if (event.kind === 'requested') {
			this.asked.add(event.permission.request.toolCall.toolCallId);
			const diffs = diffsOf(event.permission.request.toolCall.content);
			this.files.remember(event.permission.id, diffs);
			const containment = this.options.containment;
			if ((containment?.on() && this.mode() === knownModes.yolo && asksWhenContained(event.permission.request))
				|| (containment?.sandboxed() && this.mode() === knownModes.autoEdit && wantsOutOfSandbox(event.permission.request))) {
				// The request itself does not say so: in a contained session in YOLO, a shell command asks only to reach further,
				// and in a Sandboxed one the request with no session-wide Allow is that one.
				this.transcript.addNotice(vscode.l10n.t("This command asks to reach outside the agent's copy, or the network: the sandbox refused it as it was. Allow it only if you know why it needs to."), 'info');
			}
			this.transcript.addPermission(event.permission, this.othersChanging(diffs.map(diff => diff.path)));
			void this.reveal(event.permission);
		} else if (event.kind === 'allowed') {
			this.transcript.addPermission(event.permission);
			this.transcript.resolvePermission(event.permission.id, event.outcome, event.label ?? vscode.l10n.t("Allowed for this session"));
		} else {
			this.transcript.resolvePermission(event.id, event.outcome);
		}
	}

	/** The user picked one of a request's options. */
	onMessage(message: PermissionMessage): void {
		this.broker.select(message.id, message.optionId);
	}

	/** Lists the shell command prefixes allowed for this session, to forget some or all of them. */
	async manageApprovals(): Promise<void> {
		const approvals = this.broker.approvals;
		// Besides shell prefixes: every edit, or the one tool or skill a card named.
		const others = this.broker.allowedForSession.map(key => ({ key, label: key === 'edit' ? vscode.l10n.t("Edits to files") : key.slice(key.indexOf(':') + 1) }));
		if (!approvals.approved.length && !others.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t("No commands are allowed for this session. Choose \"Allow for this session\" on a shell command to stop being asked about commands that start with its prefix, such as npx vitest."));
			return;
		}
		const forgetAll: vscode.QuickPickItem = { label: vscode.l10n.t("Remove All"), alwaysShow: true };
		const picks = await vscode.window.showQuickPick<vscode.QuickPickItem>([
			...approvals.approved.map(prefix => ({ label: prefix })),
			...others.map(other => ({ label: other.label, description: vscode.l10n.t("not a shell command") })),
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			forgetAll,
		], {
			canPickMany: true,
			title: vscode.l10n.t("Allowed for This Session"),
			placeHolder: vscode.l10n.t("Pick what to remove; the agent asks again before it runs a command that starts with a prefix, or does what else is listed"),
		});
		if (!picks?.length) {
			return;
		}
		if (picks.includes(forgetAll)) {
			this.broker.forgetAll();
		} else {
			for (const pick of picks) {
				const other = pick.description ? others.find(each => each.label === pick.label) : undefined;
				if (other) {
					this.broker.forgetAllowed(other.key);
				} else {
					approvals.forget(pick.label);
				}
			}
		}
	}

	/**
	 * Shows the request's first proposed edit when the chat is in view. A chat
	 * out of view is not brought forward, so a waiting agent never takes over
	 * the chat the user is typing in: its status dot, the Dock badge and the
	 * notification say it waits.
	 */
	private async reveal(permission: PendingPermission): Promise<void> {
		if (this.options.isShown && !this.options.isShown()) {
			return;
		}
		const firstDiff = permission.request.toolCall.content?.find(c => c.type === 'diff');
		if (firstDiff) {
			await this.files.openDiff(permission.id, firstDiff.path, true);
		}
	}
}
