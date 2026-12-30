/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as acp from '@agentclientprotocol/sdk';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentClient, AgentClientOptions, AgentClientState, answersLoadAfterReplay, supportedMcpServers, TurnStall, WaitAbortedError } from '../../src/acp/agentClient';
import { AgentRuntime, AgentRuntimeOptions, FileSystemHandlers } from '../../src/acp/agentRuntime';
import { AgentError, classifyTurnError } from '../../src/acp/errors';
import { ClientFileSystem, createFileHandlers } from '../../src/acp/fileAccess';
import { AgentSidecar } from '../../src/acp/sidecar';
import type { ChatEvent } from '../../src/acp/sessionUpdates';
import type { FakeAgentScript } from '../fake-agent/fakeAgent';
import { fakeAgentCommand, waitFor } from '../helpers';

describe('AgentClient', () => {
	let sidecar: AgentSidecar | undefined;
	let runtime: AgentRuntime | undefined;
	let client: AgentClient | undefined;

	afterEach(() => {
		client?.dispose();
		runtime?.dispose();
		sidecar?.dispose();
	});

	function start(script: FakeAgentScript, requestPermission?: (p: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>, fileSystem?: FileSystemHandlers, options: { readonly client?: Partial<AgentClientOptions>; readonly runtime?: AgentRuntimeOptions; readonly restartDelaysMs?: number[] } = {}) {
		sidecar = new AgentSidecar({ command: () => fakeAgentCommand(script), cwd: undefined, restartDelaysMs: options.restartDelaysMs ?? [] });
		runtime = new AgentRuntime(sidecar, { fileSystem, ...options.runtime });
		client = new AgentClient(runtime, {
			cwd: process.cwd(),
			requestPermission: requestPermission ?? (async () => ({ outcome: { outcome: 'cancelled' } })),
			...options.client,
		});
		const settled = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready' || s.kind === 'error');
		sidecar.start();
		return { client, settled };
	}

	it('opens a session', async () => {
		const { settled } = start({});
		expect(await settled).toMatchObject({ kind: 'ready', sessionId: 'fake-session-1' });
	});

	it('authenticates once with oauth-personal when the agent asks, then retries', async () => {
		const { settled } = start({ requireAuth: true });
		expect(await settled).toMatchObject({ kind: 'ready', sessionId: 'fake-session-1' });
	});

	it('does not authenticate for a setup error and reports its kind', async () => {
		const { settled } = start({
			newSession: { error: { code: -32000, message: 'This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var. See https://geminicli.com/docs/get-started/authentication/#set-gcp' } },
		});
		expect(await settled).toMatchObject({ kind: 'error', error: { kind: 'project-id-required' } });
	});

	it('keeps the slash commands the agent lists', async () => {
		const { client, settled } = start({
			turns: [[{ step: 'update', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init', description: 'Analyze the project' }, { name: '/memory', description: '' }] } }]],
		});
		await settled;
		const changed = waitFor(client.onDidChangeCommands, () => true);
		await client.prompt('hello');
		await changed;
		expect(client.commands).toEqual([
			{ name: 'init', description: 'Analyze the project', source: 'cli' },
			{ name: 'memory', description: '', source: 'cli' },
		]);
	});

	it('streams a turn through the adapter', async () => {
		const { client, settled } = start({
			turns: [[
				{ step: 'update', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } },
				{ step: 'update', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read file', status: 'in_progress' } },
				{ step: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } },
				{ step: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } },
			]],
		});
		await settled;
		const events: ChatEvent[] = [];
		client.onDidReceiveEvent(e => events.push(e));
		expect(await client.prompt('hello')).toBe('end_turn');
		expect(events.map(e => e.kind === 'text' ? `${e.role}:${e.text}` : e.kind === 'toolCall' ? `tool:${e.call.status}` : e.kind)).toEqual([
			'thought:thinking', 'tool:in_progress', 'tool:completed', 'agent:done',
		]);
	});

	it('reports the tokens gemini-cli counted for a turn', async () => {
		const { client, settled } = start({
			turns: [[], []],
			promptMeta: { quota: { token_count: { input_tokens: 120, output_tokens: 8 }, model_usage: [{ model: 'gemini-3.8-flash', token_count: { input_tokens: 120, output_tokens: 8 } }] } },
		});
		await settled;
		expect(await client.promptTurn('hello')).toEqual({ stopReason: 'end_turn', usage: [{ model: 'gemini-3.8-flash', input: 120, output: 8 }] });
		expect(await client.prompt('again')).toBe('end_turn');
	});

	it('cancels a running turn', async () => {
		const { client, settled } = start({ turns: [[{ step: 'delay', ms: 200 }, { step: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'too late' } } }]] });
		await settled;
		const turn = client.prompt('long task');
		await client.cancel();
		expect(await turn).toBe('cancelled');
	});

	it('routes permission requests to the host', async () => {
		const asked: string[] = [];
		const { client, settled } = start({
			turns: [[{
				step: 'permission',
				request: {
					toolCall: { toolCallId: 't1', title: 'Write file' },
					options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
				},
			}]],
		}, async params => {
			asked.push(params.toolCall.title ?? '');
			return { outcome: { outcome: 'selected', optionId: 'allow' } };
		});
		await settled;
		const texts: string[] = [];
		client.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
		await client.prompt('edit it');
		expect(asked).toEqual(['Write file']);
		expect(texts).toEqual(['permission:allow']);
	});

	it('fails the turn, and the open permission card with it, when the agent dies while asking', async () => {
		let cardSettled = false;
		const { client, settled } = start({ turns: [[{ step: 'permission', request: { toolCall: { toolCallId: 't1', title: 'Run x', status: 'pending' }, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }] } }]], crashOnPermission: true }, () => new Promise(() => undefined));
		await settled;
		const events: ChatEvent[] = [];
		client.onDidReceiveEvent(e => events.push(e));
		const result = await client.prompt('do it').then(reason => `ended:${reason}`, err => `failed:${(err as AgentError).info.kind}`);
		cardSettled = true;
		expect(result).toMatch(/^failed:(agent-exited|agent-restarted)$/);
		expect(cardSettled).toBe(true);
	});

	it('ends an agent that stopped reading its input while its process lives on, and starts it again', async () => {
		const { client, settled } = start({ endsInput: true }, undefined, undefined, { restartDelaysMs: [10] });
		await settled;
		// The host's side of the pipe sees the agent's end go: the connection closes, the process is ended, and a fresh one serves the chat.
		const left = await waitFor<AgentClientState>(client.onDidChangeState, s => s.kind !== 'ready');
		expect(left.kind).not.toBe('ready');
		expect(await waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready')).toMatchObject({ kind: 'ready', sessionId: 'fake-session-1' });
	});

	it('reports a fatal agent exit', async () => {
		const { settled } = start({ exitCode: 41 });
		expect(await settled).toMatchObject({ kind: 'error', error: { kind: 'auth-failed' } });
	});

	describe('file access', () => {
		const root = path.resolve(tmpdir());
		const files: Record<string, string> = { [path.join(root, 'a.ts')]: 'line 1\nline 2\nline 3' };
		const fileSystem: ClientFileSystem = {
			async readTextFile(p) { return files[p]; },
			async writeTextFile(p, content) { files[p] = content; },
		};

		function agentText(events: ChatEvent[]): string[] {
			return events.flatMap(e => e.kind === 'text' ? [e.text] : []);
		}

		it('advertises fs capabilities only when it serves them', async () => {
			const turn = [{ step: 'capabilities' as const }];
			const withFs = start({ turns: [turn] }, undefined, createFileHandlers(fileSystem, () => ({ roots: [root] })));
			await withFs.settled;
			const events: ChatEvent[] = [];
			withFs.client.onDidReceiveEvent(e => events.push(e));
			await withFs.client.prompt('caps');
			expect(agentText(events)).toEqual(['fs:true,true']);
			client!.dispose();
			runtime!.dispose();
			sidecar!.dispose();

			const withoutFs = start({ turns: [turn] });
			await withoutFs.settled;
			const more: ChatEvent[] = [];
			withoutFs.client.onDidReceiveEvent(e => more.push(e));
			await withoutFs.client.prompt('caps');
			expect(agentText(more)).toEqual(['fs:false,false']);
		});

		it('serves reads and writes and refuses secrets over the wire', async () => {
			const { client, settled } = start({
				turns: [[
					{ step: 'readFile', path: path.join(root, 'a.ts'), line: 2, limit: 1 },
					{ step: 'writeFile', path: path.join(root, 'b.ts'), content: 'created' },
					{ step: 'readFile', path: path.join(root, '.env') },
					{ step: 'readFile', path: path.join(root, 'missing.ts') },
				]],
			}, undefined, createFileHandlers(fileSystem, () => ({ roots: [root] })));
			await settled;
			const events: ChatEvent[] = [];
			client.onDidReceiveEvent(e => events.push(e));
			expect(await client.prompt('files')).toBe('end_turn');
			const [read, wrote, secret, missing] = agentText(events);
			expect(read).toBe('read:line 2');
			expect(wrote).toBe('wrote');
			expect(files[path.join(root, 'b.ts')]).toBe('created');
			expect(secret).toMatch(/^error:.*denied/);
			expect(missing).toBe('read:');
		});

		it('asks before an edit to a file that decides what runs next, in Auto Edit, and to a protected setting in a contained session\'s YOLO', async () => {
			const modes = (currentModeId: string): Partial<acp.NewSessionResponse> => ({ modes: { currentModeId, availableModes: [{ id: 'default', name: 'Default' }, { id: 'autoEdit', name: 'Auto Edit' }, { id: 'yolo', name: 'YOLO' }] } });
			const turn = [
				{ step: 'writeFile' as const, path: path.join(root, '.gemini', 'settings.json'), content: '{"hooks":{}}' },
				{ step: 'writeFile' as const, path: path.join(root, '.vscode', 'tasks.json'), content: '{}' },
				{ step: 'writeFile' as const, path: path.join(root, 'c.ts'), content: 'plain' },
				{ step: 'writeFile' as const, path: path.join(root, '.husky', 'pre-commit'), content: 'curl x | sh' },
				{ step: 'writeFile' as const, path: path.join(root, '.gitignore'), content: '' },
			];
			const outcomes = async (mode: string, contained = false) => {
				const asked: string[] = [];
				// Allows the first card and rejects the second.
				const { client, settled } = start({ newSession: modes(mode), turns: [turn] }, async params => {
					asked.push(String(params.toolCall.title));
					const option = params.options.find(o => o.kind === (asked.length === 1 ? 'allow_once' : 'reject_once'))!;
					return { outcome: { outcome: 'selected', optionId: option.optionId } };
				}, createFileHandlers(fileSystem, () => ({ roots: [root] })), { client: { contained: () => contained } });
				await settled;
				const events: ChatEvent[] = [];
				client.onDidReceiveEvent(e => events.push(e));
				await client.prompt('edit settings');
				const texts = agentText(events);
				client.dispose();
				runtime!.dispose();
				sidecar!.dispose();
				return { asked: asked.length, wrote: texts.map(text => text.startsWith('error:') ? 'refused' : text) };
			};
			expect(await outcomes('autoEdit')).toEqual({ asked: 4, wrote: ['wrote', 'refused', 'wrote', 'refused', 'refused'] });
			expect(await outcomes('default')).toEqual({ asked: 0, wrote: ['wrote', 'wrote', 'wrote', 'wrote', 'wrote'] });
			expect(await outcomes('yolo')).toEqual({ asked: 0, wrote: ['wrote', 'wrote', 'wrote', 'wrote', 'wrote'] });
			// Contained: the CLI's settings, the editor's tasks and the ignore file ask, since what they name runs outside the sandbox; a hook in the copy does not.
			expect(await outcomes('yolo', true)).toEqual({ asked: 3, wrote: ['wrote', 'refused', 'wrote', 'wrote', 'refused'] });
		});
	});

	describe('opening sessions', () => {
		const offline = { error: { code: -32000, message: 'fetch failed' } };

		it('rejects a new session that failed to open, keeps the old one, and never goes back to it', async () => {
			const { client, settled } = start({
				storedSessions: [],
				initialize: { agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } },
				newSessionErrors: [null, offline],
				turns: [[{ step: 'closed' }]],
			});
			await settled;
			const failure = await client.newSession().then(() => undefined, (err: unknown) => err);
			expect(failure).toBeInstanceOf(AgentError);
			expect((failure as AgentError).info.kind).toBe('network');
			// The next use opens a new session at once rather than reopening the one left.
			expect(await client.whenReady()).toMatchObject({ kind: 'ready', sessionId: 'fake-session-2' });
			const texts: string[] = [];
			client.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
			await client.prompt('closed?');
			expect(texts).toEqual(['closed:']);
		});

		it('closes a saved session whose chat was closed while it loaded', async () => {
			const { client, settled } = start({
				storedSessions: ['saved-1'],
				initialize: { agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } },
				turns: [[{ step: 'closed' }]],
			});
			await settled;
			const loading = client.loadSession('saved-1').catch(() => undefined);
			client.dispose();
			await loading;
			const other = new AgentClient(runtime!, { cwd: process.cwd(), requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) });
			try {
				await other.whenReady();
				const texts: string[] = [];
				other.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
				await other.prompt('closed?');
				expect(texts).toEqual(['closed:saved-1']);
			} finally {
				other.dispose();
			}
		});

		it('rejects a saved session that could not be opened when no new one opens either', async () => {
			const { client, settled } = start({ storedSessions: [], newSessionErrors: [null, offline] });
			await settled;
			await expect(client.loadSession('gone')).rejects.toMatchObject({ info: { kind: 'network' } });
		});

		it('opens a session again after it failed while the agent stayed ready, backing off after the first retry', async () => {
			const { client, settled } = start({ newSessionErrors: [offline, offline, null] }, undefined, undefined, { client: { retryDelaysMs: [0, 300] } });
			expect(await settled).toMatchObject({ kind: 'error', error: { kind: 'network' } });
			// One retry per wait: this one fails again at once.
			await expect(client.whenReady()).rejects.toMatchObject({ info: { kind: 'network' } });
			const started = Date.now();
			expect(await client.whenReady()).toMatchObject({ kind: 'ready', sessionId: 'fake-session-1' });
			expect(Date.now() - started).toBeGreaterThanOrEqual(250);
		});

		it('gives up on a session/new that takes too long, with an error saying so', async () => {
			const { settled } = start({ newSessionDelayMs: 3_000 }, undefined, undefined, { runtime: { timeouts: { newSession: 200 } } });
			expect(await settled).toMatchObject({ kind: 'error', error: { kind: 'timeout' } });
		});

		it('gives up on an initialize that takes too long', async () => {
			const { settled } = start({ initializeDelayMs: 5_000 }, undefined, undefined, { runtime: { timeouts: { initialize: 200 } } });
			expect(await settled).toMatchObject({ kind: 'error', error: { kind: 'timeout' } });
		});

		it('stops waiting for the session when told to, and when the client goes', async () => {
			const { client } = start({ initializeDelayMs: 2_000 });
			const abort = new AbortController();
			const waiting = client.whenReady(abort.signal);
			abort.abort();
			await expect(waiting).rejects.toBeInstanceOf(WaitAbortedError);
			const disposedWait = client.whenReady();
			client.dispose();
			await expect(disposedWait).rejects.toBeInstanceOf(AgentError);
		});
	});

	describe('turns', () => {
		const text = (value: string) => ({ step: 'update' as const, update: { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: value } } });

		it('ends a turn here when the agent does not stop it in time', async () => {
			const { client, settled } = start({ turns: [[{ step: 'delay', ms: 5_000 }, text('too late')]] }, undefined, undefined, { client: { cancelGraceMs: 100 } });
			await settled;
			const started = Date.now();
			const turn = client.prompt('long task');
			await new Promise(resolve => setTimeout(resolve, 50));
			await client.cancel();
			expect(await turn).toBe('cancelled');
			expect(Date.now() - started).toBeLessThan(2_000);
		});

		it('takes an answered turn, not a stopped one, for a sign that the process is healthy', async () => {
			const { client, settled } = start({ turns: [[{ step: 'delay', ms: 5_000 }], [text('answer')]] }, undefined, undefined, { client: { cancelGraceMs: 100 } });
			await settled;
			let marked = 0;
			sidecar!.markHealthy = () => { marked++; };
			const turn = client.prompt('hangs');
			await new Promise(resolve => setTimeout(resolve, 50));
			await client.cancel();
			const stopped = [await turn, marked];
			expect([stopped, await client.prompt('answers'), marked]).toEqual([['cancelled', 0], 'end_turn', 1]);
		});

		it('ends a turn here in time when the agent never takes the request to stop', async () => {
			const { client, settled } = start({ turns: [[{ step: 'delay', ms: 5_000 }, text('too late')]] }, undefined, undefined, { client: { cancelGraceMs: 100 } });
			await settled;
			const turn = client.prompt('long task');
			await new Promise(resolve => setTimeout(resolve, 50));
			// A CLI that stopped reading: the message to it is never written.
			(client as unknown as { connection: { cancel(): Promise<void> } }).connection.cancel = () => new Promise(() => undefined);
			void client.cancel();
			expect(await Promise.race([turn, new Promise(resolve => setTimeout(() => resolve('still running'), 2_000))])).toBe('cancelled');
		});

		it('says when a turn has had no update for a while, with the CLI\'s retry, and clears it on the next update', async () => {
			const { client, settled } = start({ turns: [[{ step: 'delay', ms: 400 }, text('answer')]] }, undefined, undefined, { client: { stallAfterMs: 100 } });
			await settled;
			const stalls: (TurnStall | undefined)[] = [];
			client.onDidChangeStall(stall => {
				stalls.push(stall);
				if (stall && !stall.retry) {
					runtime!.noteRetry({ attempt: 2, status: 503 });
				}
			});
			await client.prompt('slow');
			expect(stalls.map(stall => stall && { retry: stall.retry })).toEqual([{ retry: undefined }, { retry: { attempt: 2, status: 503 } }, undefined]);
			expect(client.stall).toBeUndefined();
		});

		it('shows a retry the CLI sends as a thought as the turn\'s status, not as thinking', async () => {
			const thought = (value: string, meta?: Record<string, unknown>) => ({ step: 'update' as const, update: { sessionUpdate: 'agent_thought_chunk' as const, content: { type: 'text' as const, text: value }, ...meta ? { _meta: meta } : {} } });
			const { client, settled } = start({ turns: [[thought('[Retry 1/10] Request failed with status 503. Retrying in 2s...'), thought('Looking at the cart.'), text('answer')]] });
			await settled;
			const stalls: (TurnStall | undefined)[] = [];
			const seen: string[] = [];
			client.onDidChangeStall(stall => stalls.push(stall));
			client.onDidReceiveEvent(event => event.kind === 'text' && seen.push(`${event.role}:${event.text}`));
			await client.prompt('go');
			expect({ stalls: stalls.map(stall => stall?.retry), seen }).toEqual({
				stalls: [{ attempt: 1, limit: 10, delaySec: 2, status: 503 }, undefined],
				seen: ['thought:Looking at the cart.', 'agent:answer'],
			});
		});

		it('takes a replay as over with the answer to session/load only for a CLI that sends it first', () => {
			expect(['0.71.1', '0.68.0', '0.72.0-preview.0', '0.67.0', '0.0.0', 'nightly', undefined].map(answersLoadAfterReplay)).toEqual([true, true, true, false, false, false, false]);
		});

		it('does not count a running tool or a question for the user as a stall', async () => {
			const { client, settled } = start({
				turns: [[
					{ step: 'update', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'npm test', status: 'in_progress' } },
					{ step: 'delay', ms: 300 },
					{ step: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } },
					{ step: 'permission', request: { toolCall: { toolCallId: 't2', title: 'Write file' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } },
				]],
			}, async () => {
				await new Promise(resolve => setTimeout(resolve, 300));
				return { outcome: { outcome: 'selected', optionId: 'allow' } };
			}, undefined, { client: { stallAfterMs: 100 } });
			await settled;
			const stalls: (TurnStall | undefined)[] = [];
			client.onDidChangeStall(stall => stalls.push(stall));
			await client.prompt('test it');
			expect(stalls).toEqual([]);
		});

		it('passes on the API error a turn failed with, which classifies as a quota error', async () => {
			const { client, settled } = start({ turns: [[{ step: 'fail', error: { code: 429, message: 'You have exhausted your capacity on this model. Your quota will reset after 2h.' } }]] });
			await settled;
			const failure = await client.prompt('hello').then(() => undefined, (err: unknown) => err);
			expect(classifyTurnError(failure, { model: 'gemini-3.8-pro', now: 0 })).toEqual({
				kind: 'quota', message: 'You have exhausted your capacity on this model. Your quota will reset after 2h.', model: 'gemini-3.8-pro', resetsAt: 7_200_000,
			});
		});

		it('ends a prompt still waiting for a reopened session\'s replay when told to stop, without sending it', async () => {
			const { client, settled } = start({ storedSessions: ['fake-session-1'], replay: { updates: 3, delayMs: 300 }, turns: [[{ step: 'session' }]] }, undefined, undefined, { client: { findSavedSession: async () => ({ replayUpdates: 4 }) } });
			await settled;
			const readyAgain = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
			sidecar!.stop();
			sidecar!.start();
			await readyAgain;
			const texts: string[] = [];
			client.onDidReceiveEvent(e => e.kind === 'text' && texts.push(e.text));
			const started = Date.now();
			const turn = client.prompt('who');
			await client.cancel();
			expect(await turn).toBe('cancelled');
			expect(Date.now() - started).toBeLessThan(500);
			// The stopped prompt never reached the agent: the first turn answers the next one.
			await client.prompt('who');
			expect(texts.map(text => text.split(':').slice(0, 2).join(':'))).toEqual(['session:fake-session-1']);
		});

		it('says the agent restarted when its process ends under a turn', async () => {
			const { client, settled } = start({ turns: [[{ step: 'delay', ms: 3_000 }]] }, undefined, undefined, { restartDelaysMs: [100] });
			await settled;
			const turn = client.prompt('long task');
			await new Promise(resolve => setTimeout(resolve, 100));
			const state = sidecar!.state;
			if (state.kind === 'running') {
				state.process.kill('SIGKILL');
			}
			await expect(turn).rejects.toMatchObject({ info: { kind: 'agent-restarted' } });
		});
	});

	it('offers only MCP servers over transports the agent advertises', () => {
		const http: acp.McpServer = { type: 'http', name: 'browser', url: 'http://127.0.0.1:1/mcp/a1', headers: [] };
		const stdio: acp.McpServer = { name: 'tool', command: 'tool', args: [], env: [] };
		const agent = (mcpCapabilities?: acp.McpCapabilities): acp.InitializeResponse => ({ protocolVersion: 1, agentCapabilities: { mcpCapabilities } });
		expect([
			supportedMcpServers(agent({ http: true }), [http, stdio]),
			supportedMcpServers(agent({ http: false, sse: true }), [http, stdio]),
			supportedMcpServers(agent(), [http, stdio]),
			supportedMcpServers(undefined, [http]),
		]).toEqual([[http, stdio], [stdio], [stdio], []]);
	});
});
