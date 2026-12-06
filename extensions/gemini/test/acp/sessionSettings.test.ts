/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as acp from '@agentclientprotocol/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentClient, AgentClientState } from '../../src/acp/agentClient';
import { defaultModel, readSessionSettings, SessionSettings } from '../../src/acp/sessionSettings';
import { AgentRuntime } from '../../src/acp/agentRuntime';
import { AgentSidecar } from '../../src/acp/sidecar';
import type { ChatEvent } from '../../src/acp/sessionUpdates';
import type { FakeAgentScript } from '../fake-agent/fakeAgent';
import { fakeAgentCommand, waitFor } from '../helpers';

/** What gemini-cli 0.62 returns from `session/new`. */
const geminiSession = {
	sessionId: 's1',
	modes: {
		currentModeId: 'default',
		availableModes: [
			{ id: 'default', name: 'Default', description: 'Prompts for approval' },
			{ id: 'autoEdit', name: 'Auto Edit', description: 'Auto-approves edit tools' },
			{ id: 'yolo', name: 'YOLO', description: 'Auto-approves all tools' },
		],
	},
	models: {
		currentModelId: 'auto',
		availableModels: [
			{ modelId: 'auto', name: 'Auto', description: 'Picks the model per request' },
			{ modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
			{ modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
		],
	},
};

describe('readSessionSettings', () => {
	it('reads the modes and the models the agent offers', () => {
		const settings = readSessionSettings(geminiSession as acp.NewSessionResponse);
		expect(settings.mode).toEqual({
			currentId: 'default',
			available: [
				{ id: 'default', name: 'Default', description: 'Prompts for approval' },
				{ id: 'autoEdit', name: 'Auto Edit', description: 'Auto-approves edit tools' },
				{ id: 'yolo', name: 'YOLO', description: 'Auto-approves all tools' },
			],
		});
		expect(settings.model?.currentId).toBe('auto');
		expect(settings.model?.available.map(m => m.id)).toEqual(['auto', 'gemini-2.5-pro', 'gemini-2.5-flash']);
	});

	it('offers no control when the agent reports nothing to choose from', () => {
		expect(readSessionSettings({ sessionId: 's1' })).toEqual({});
		expect(readSessionSettings({ sessionId: 's1', modes: { currentModeId: 'a', availableModes: [{ id: 'a', name: 'A' }] } })).toEqual({});
		expect(readSessionSettings({ sessionId: 's1', models: { currentModelId: 1, availableModels: 'x' } } as never)).toEqual({});
	});
});

describe('AgentClient session settings', () => {
	let sidecar: AgentSidecar | undefined;
	let runtime: AgentRuntime | undefined;
	let client: AgentClient | undefined;

	afterEach(() => {
		client?.dispose();
		runtime?.dispose();
		sidecar?.dispose();
	});

	async function start(script: FakeAgentScript, preferredModel?: string): Promise<AgentClient> {
		sidecar = new AgentSidecar({ command: () => fakeAgentCommand(script), cwd: undefined, restartDelaysMs: [] });
		client = new AgentClient(runtime = new AgentRuntime(sidecar), { cwd: process.cwd(), requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), preferredModel: () => preferredModel });
		const settled = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready' || s.kind === 'error');
		sidecar.start();
		expect(await settled).toMatchObject({ kind: 'ready' });
		return client;
	}

	const { sessionId: _, ...newSession } = geminiSession;

	it('changes the mode and follows the agent\'s mode updates', async () => {
		const client = await start({ newSession });
		expect(client.settings.mode?.currentId).toBe('default');
		const changed = waitFor<SessionSettings>(client.onDidChangeSettings, s => s.mode?.currentId === 'autoEdit');
		await client.setMode('autoEdit');
		await changed;
		expect(client.settings.mode?.currentId).toBe('autoEdit');
	});

	it('reads the CLI\'s mode text, keeps the YOLO the user chose, and allows what still asks in YOLO', async () => {
		const permission = {
			step: 'permission' as const,
			request: { toolCall: { toolCallId: 't1', title: 'git --no-ext-diff diff', kind: 'execute' as const }, options: [{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' as const }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' as const }] },
		};
		const client = await start({ newSession, turns: [[
			// An edit allowed for the session drops gemini-cli 0.63 from YOLO to Auto Edit.
			{ step: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[MODE_UPDATE] yolo[MODE_UPDATE] autoEdit' } } },
			{ step: 'delay', ms: 50 },
			permission,
		]] });
		await client.setMode('yolo');
		const texts: string[] = [];
		const allowed: string[] = [];
		client.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
		client.onDidAllowInYolo(p => allowed.push(p.toolCall.title ?? ''));
		await client.prompt('go');
		expect(client.settings.mode?.currentId).toBe('yolo');
		expect(texts).toEqual(['permission:proceed_once']);
		expect(allowed).toEqual(['git --no-ext-diff diff']);
	});

	it('follows a mode change the agent makes itself, and says so', async () => {
		const client = await start({ newSession, turns: [[{ step: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[MODE_UPDATE] default' } } }]] });
		await client.setMode('autoEdit');
		const changes: unknown[] = [];
		client.onDidChangeModeByAgent(change => changes.push(change));
		await client.prompt('go');
		expect(client.settings.mode?.currentId).toBe('default');
		expect(changes).toEqual([{ from: 'autoEdit', to: 'default' }]);
	});

	it('keeps text that only mentions a mode update', async () => {
		const client = await start({ newSession, turns: [[{ step: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The CLI prints [MODE_UPDATE] yolo when it switches.' } } }]] });
		const texts: string[] = [];
		client.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
		await client.prompt('go');
		expect(texts).toEqual(['The CLI prints [MODE_UPDATE] yolo when it switches.']);
		expect(client.settings.mode?.currentId).toBe('default');
	});

	it('keeps a mode picked while the agent starts, for the session it opens', async () => {
		sidecar = new AgentSidecar({ command: () => fakeAgentCommand({ newSession }), cwd: undefined, restartDelaysMs: [] });
		client = new AgentClient(runtime = new AgentRuntime(sidecar), { cwd: process.cwd(), requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) });
		await client.setMode('autoEdit');
		const settled = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
		sidecar.start();
		await settled;
		expect(client.settings.mode?.currentId).toBe('autoEdit');
	});

	it('changes the model when the agent supports it', async () => {
		const client = await start({ newSession, supportsSetModel: true, turns: [[{ step: 'model' }]] });
		await client.setModel('gemini-2.5-flash');
		expect(client.settings.model?.currentId).toBe('gemini-2.5-flash');
		const events: ChatEvent[] = [];
		client.onDidReceiveEvent(e => events.push(e));
		await client.prompt('which model?');
		expect(events).toContainEqual(expect.objectContaining({ kind: 'text', text: 'model:gemini-2.5-flash' }));
	});

	it('hides the model control when the agent does not implement set_model', async () => {
		const client = await start({ newSession, supportsSetModel: false });
		await client.setModel('gemini-2.5-flash');
		expect(client.settings.model).toBeUndefined();
		expect(client.settings.mode).toBeDefined();
	});

	it('opens each session on the preferred model, before the first prompt', async () => {
		const client = await start({ newSession, supportsSetModel: true, turns: [[{ step: 'model' }]] }, 'gemini-2.5-flash');
		expect(client.settings.model?.currentId).toBe('gemini-2.5-flash');
		const events: ChatEvent[] = [];
		client.onDidReceiveEvent(e => events.push(e));
		await client.prompt('which model?');
		expect(events).toContainEqual(expect.objectContaining({ kind: 'text', text: 'model:gemini-2.5-flash' }));
	});

	it('keeps the agent\'s model when the preferred one is not offered or cannot be set', async () => {
		expect((await start({ newSession, supportsSetModel: true }, 'made-up-model')).settings.model?.currentId).toBe('auto');
		client?.dispose();
		runtime?.dispose();
		sidecar?.dispose();
		expect((await start({ newSession, supportsSetModel: false }, 'gemini-2.5-flash')).settings.model?.currentId).toBe('auto');
	});

	it('counts a running prompt as busy until it ends', async () => {
		const client = await start({ newSession, supportsSetModel: true, turns: [[{ step: 'model' }]] });
		const idle = waitFor<void>(runtime!.onDidBecomeIdle, () => true);
		const turn = client.prompt('which model?');
		expect(runtime!.busy).toBe(true);
		await turn;
		await idle;
		expect(runtime!.busy).toBe(false);
	});

	it('ignores choices the agent did not offer', async () => {
		const client = await start({ newSession, supportsSetModel: true });
		await client.setModel('made-up-model');
		expect(client.settings.model?.currentId).toBe('auto');
	});

	it('opens the next session in a mode asked for before it, once', async () => {
		const client = await start({ newSession });
		client.setModeOnNextSession('autoEdit');
		let ready = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
		await client.newSession();
		await ready;
		expect(client.settings.mode?.currentId).toBe('autoEdit');
		ready = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
		await client.newSession(false);
		await ready;
		expect(client.settings.mode?.currentId).toBe('default');
	});

	it('opens the session that takes this one\'s place in the mode this one had, and a new chat in the default', async () => {
		const client = await start({ newSession });
		await client.setMode('autoEdit');
		const modes: (string | undefined)[] = [];
		for (const open of [() => client.newSession(), () => client.loadSession('saved'), () => client.newSession(false)]) {
			const ready = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
			await open();
			await ready;
			modes.push(client.settings.mode?.currentId);
		}
		expect(modes).toEqual(['autoEdit', 'autoEdit', 'default']);
	});

	it('starts a new session on the same agent', async () => {
		const client = await start({ newSession });
		const ready = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
		await client.newSession();
		expect(await ready).toMatchObject({ kind: 'ready', sessionId: 'fake-session-2' });
		expect(client.settings.mode?.currentId).toBe('default');
	});
});

describe('defaultModel', () => {
	const choice = (id: string) => ({ id, name: id });

	it('picks the first Flash model, not Flash-Lite', () => {
		expect(defaultModel(['auto-gemini-3', 'gemini-3-pro-preview', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'].map(choice))).toBe('gemini-3-flash-preview');
		expect(defaultModel(['auto', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'].map(choice))).toBe('gemini-2.5-flash');
	});

	it('picks nothing when there is no Flash model', () => {
		expect(defaultModel(['auto', 'gemini-2.5-pro'].map(choice))).toBeUndefined();
	});
});
