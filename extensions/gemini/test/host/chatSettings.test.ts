/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import { AgentError } from '../../src/acp/errors';
import { containedModeId, sandboxedModeId } from '../../src/acp/containment';
import { ChatSettings, refusalText } from '../../src/host/chat/chatSettings';

/** A chat's settings over a client in `mode`, with containment `on`; `log` gets what the picker did. */
function contained(mode: string, on: boolean, session: { busy?: boolean; starts?: boolean; refuses?: string; sandboxed?: boolean } = {}) {
	const log: string[] = [];
	const state = { on, mode, sandboxed: on && !!session.sandboxed };
	const client = {
		settings: { get mode() { return { currentId: state.mode, available: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'YOLO' }] }; } },
		onDidChangeModeByAgent: () => ({ dispose() { } }),
		onDidChangeSettings: () => ({ dispose() { } }),
		setMode: async (id: string) => { log.push(`mode ${id}`); state.mode = id; },
		setModeOnNextSession: (id: string) => { log.push(`next ${id}`); },
	};
	const transcript = { addNotice: (text: string, kind?: string) => { log.push(`${kind ?? 'notice'}: ${text.split(/[.:]/)[0]}`); } };
	const settings = new ChatSettings(
		{ client, permissions: { allowPending() { } }, askToTrust: async () => false } as never,
		transcript as never,
		{
			containment: {
				offered: () => true, on: () => state.on, sandboxedOffered: () => true, sandboxed: () => state.sandboxed, set: async (next, sandboxed = false) => {
					if (session.refuses && next) {
						return session.refuses;
					}
					log.push(`contain ${next}${sandboxed ? ', sandboxed' : ''}`);
					state.on = next;
					state.sandboxed = next && sandboxed;
					return undefined;
				},
			},
		},
		message => { log.push(`post ${message.type}`); },
		{ restart: async notice => { log.push(`restart: ${notice.split(/[.:]/)[0]}`); return session.starts ?? true; }, busy: () => !!session.busy },
	);
	return { settings, log, state };
}

async function pick(chat: ReturnType<typeof contained>, id: string): Promise<string[]> {
	chat.settings.onMessage({ type: 'setMode', id });
	await new Promise(resolve => setTimeout(resolve, 0));
	return chat.log;
}

describe('the contained mode in the picker', () => {
	it('turns containment on and off with a new session, and leaves it alone for every other mode', async () => {
		expect({
			on: await pick(contained('default', false), containedModeId),
			off: await pick(contained('yolo', true), 'yolo'),
			otherMode: await pick(contained('yolo', true), 'default'),
			backToYolo: await pick(contained('default', true), containedModeId),
		}).toEqual({
			on: ['contain true', 'next yolo', 'restart: Contained from here', 'post settings'],
			off: ['contain false', 'next yolo', 'restart: No longer contained from here', 'post settings'],
			otherMode: ['mode default', 'post settings'],
			backToYolo: ['mode yolo', 'post settings'],
		});
	});

	it('turns Sandboxed on in Auto Edit, leaves it by plain Auto Edit or plain YOLO, keeps the sandbox for YOLO, contained, and puts it back when the session cannot start', async () => {
		const failed = contained('yolo', true, { starts: false });
		expect({
			on: await pick(contained('default', false), sandboxedModeId),
			fromContained: await pick(contained('yolo', true), sandboxedModeId),
			back: await pick(contained('default', true, { sandboxed: true }), sandboxedModeId),
			autoEdit: await pick(contained('autoEdit', true, { sandboxed: true }), 'autoEdit'),
			yolo: await pick(contained('autoEdit', true, { sandboxed: true }), 'yolo'),
			yoloContained: await pick(contained('autoEdit', true, { sandboxed: true }), containedModeId),
			otherMode: await pick(contained('autoEdit', true, { sandboxed: true }), 'default'),
			plainAutoEditWhileContained: await pick(contained('yolo', true), 'autoEdit'),
			failed: await pick(failed, sandboxedModeId),
			stillContained: [failed.state.on, failed.state.sandboxed],
		}).toEqual({
			on: ['contain true, sandboxed', 'next autoEdit', 'restart: Sandboxed from here', 'post settings'],
			fromContained: ['contain true, sandboxed', 'next autoEdit', 'restart: Sandboxed from here', 'post settings'],
			back: ['mode autoEdit', 'post settings'],
			autoEdit: ['contain false', 'next autoEdit', 'restart: No longer sandboxed from here', 'post settings'],
			yolo: ['contain false', 'next yolo', 'restart: No longer contained from here', 'post settings'],
			yoloContained: ['mode yolo', 'post settings'],
			otherMode: ['mode default', 'post settings'],
			plainAutoEditWhileContained: ['mode autoEdit', 'post settings'],
			failed: ['contain true, sandboxed', 'next autoEdit', 'restart: Sandboxed from here', 'contain true', 'error: A new session could not start, so containment is as it was', 'post settings'],
			stillContained: [true, false],
		});
	});

	it('changes nothing during a turn, when the file is refused, or when the new session cannot start', async () => {
		const failed = contained('default', false, { starts: false });
		expect({
			busy: await pick(contained('default', false, { busy: true }), containedModeId),
			refused: await pick(contained('default', false, { refuses: 'The settings file is a link.' }), containedModeId),
			failed: await pick(failed, containedModeId),
			stillOff: failed.state.on,
		}).toEqual({
			busy: ['info: Wait for the turn to end before you change containment', 'post settings'],
			refused: ['error: The settings file is a link', 'post settings'],
			failed: ['contain true', 'next yolo', 'restart: Contained from here', 'contain false', 'error: A new session could not start, so containment is as it was', 'post settings'],
			stillOff: false,
		});
	});
});

describe('refusalText', () => {
	it('words a refused mode or model change, by its cause when known', () => {
		const refused = new AgentError({ kind: 'unknown', message: 'Invalid params: mode "x"', code: -32602 });
		expect([
			refusalText('mode', 'YOLO', refused),
			refusalText('model', 'Gemini 2.5 Pro', refused),
			refusalText('mode', 'Plan', new AgentError({ kind: 'agent-restarted', message: 'closed' })),
			refusalText('model', 'Flash', new AgentError({ kind: 'network', message: 'ECONNRESET' })),
			refusalText('model', 'Flash', new Error('boom')),
		]).toEqual([
			'The agent refused the switch to YOLO mode: Invalid params: mode "x"',
			'The agent refused the switch to Gemini 2.5 Pro: Invalid params: mode "x"',
			'The agent restarted before it could switch to Plan mode. Pick it again.',
			'Can\'t reach Google to switch to Flash. Check your connection, VPN or proxy.',
			'The agent refused the switch to Flash: boom',
		]);
	});
});
