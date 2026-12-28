/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks `session/close`, which the CLI answers since 0.73.0 and GeminiCode
// sends for every session it leaves: the capability is advertised, a closed
// session is gone from the process and the others on it carry on, it opens
// again by its id with its history, and closing one whose prompt is running
// ends that prompt. The CLI talks to a fake Gemini API on localhost. Runs
// against the bundled CLI or GEMINI_CLI_PATH (test/realCli.ts). Runs with an empty HOME.

import type * as acp from '@agentclientprotocol/sdk';
import { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentConnection } from '../../src/acp/agentConnection';
import { resolveAgentCommand, spawnAgent } from '../../src/acp/agentProcess';
import { isPrompt } from '../../src/acp/cliSessions';
import { contentBlockToText } from '../../src/acp/sessionUpdates';
import { describeRealCli, realCliPath } from '../realCli';

const cliPath = realCliPath;

/** A prompt the fake model never finishes answering, so the turn runs until something ends it. */
const slowPrompt = 'Recount the whole warehouse';

interface FakeGemini {
	readonly server: Server;
	/** Resolves when the model was asked `slowPrompt`. */
	readonly slowAsked: Promise<void>;
}

async function startFakeGemini(): Promise<FakeGemini> {
	let asked = () => { };
	const slowAsked = new Promise<void>(resolve => asked = resolve);
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => {
			const last = (JSON.parse(Buffer.concat(chunks).toString() || '{}') as { contents?: { parts?: { text?: string }[] }[] }).contents?.at(-1);
			if (last?.parts?.some(part => part.text?.includes(slowPrompt))) {
				// The headers only: the answer never comes.
				res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
				asked();
				return;
			}
			const payload = JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Rounded to the nearest cent.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
			if (req.url?.includes(':streamGenerateContent')) {
				res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${payload}\n\n`);
			} else {
				res.writeHead(200, { 'content-type': 'application/json' }).end(payload);
			}
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return { server, slowAsked };
}

describeRealCli('closing a session over ACP', () => {
	const children: ChildProcessWithoutNullStreams[] = [];
	const connections: AgentConnection[] = [];
	let fake: FakeGemini | undefined;
	let home: string | undefined;

	afterEach(async () => {
		connections.splice(0).forEach(c => c.dispose());
		await Promise.all(children.splice(0).map(child => {
			const exited = child.exitCode === null ? new Promise(resolve => child.once('exit', resolve)) : undefined;
			child.kill();
			return exited;
		}));
		fake?.server.closeAllConnections();
		fake?.server.close();
		if (home) {
			rmSync(home, { recursive: true, force: true, maxRetries: 3 });
		}
	});

	async function startAgent(updates: acp.SessionNotification[] = []): Promise<{ connection: AgentConnection; agent: acp.InitializeResponse; work: string; slowAsked: Promise<void> }> {
		fake = await startFakeGemini();
		home = realpathSync(mkdtempSync(path.join(tmpdir(), 'gemini-home-')));
		const work = path.join(home, 'shop');
		mkdirSync(work);
		mkdirSync(path.join(home, '.gemini'));
		writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: home,
			USERPROFILE: home,
			GEMINI_API_KEY: 'fake',
			GEMINI_CLI_TRUST_WORKSPACE: 'true',
			GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`,
			NO_PROXY: '127.0.0.1',
		};
		// Vitest's own variables switch the CLI into its test behaviour.
		for (const key of Object.keys(env).filter(k => k.startsWith('VITEST') || /^https?_proxy$/i.test(k))) {
			delete env[key];
		}
		const child = spawnAgent(resolveAgentCommand({ cliPath, execPath: process.execPath, env, platform: process.platform }), work);
		child.stderr.resume();
		children.push(child);
		const connection = new AgentConnection(child.stdin, child.stdout, {
			sessionUpdate: params => void updates.push(params),
			requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
		});
		connections.push(connection);
		return { connection, agent: await connection.initialize(), work, slowAsked: fake.slowAsked };
	}

	async function openSession(connection: AgentConnection, work: string): Promise<string> {
		const { sessionId } = await connection.newSession(work);
		await connection.setModel(sessionId, 'gemini-2.5-flash');
		return sessionId;
	}

	it('advertises it, frees the session, and leaves the others on the process working', async () => {
		const updates: acp.SessionNotification[] = [];
		const { connection, agent, work } = await startAgent(updates);
		// What GeminiCode reads before it sends `session/close` (agentClient.ts, agentRuntime.ts).
		expect(agent.agentCapabilities?.sessionCapabilities?.close).toEqual({});

		const closed = await openSession(connection, work);
		const kept = await openSession(connection, work);
		await connection.prompt(closed, [{ type: 'text', text: 'Fix the rounding in the cart total' }]);
		await connection.close(closed);

		await expect(connection.prompt(closed, [{ type: 'text', text: 'And the tax line' }])).rejects.toThrow(/Session not found/);
		await expect(connection.close(closed)).rejects.toThrow(/Session not found/);
		expect((await connection.prompt(kept, [{ type: 'text', text: 'Fix the rounding in the cart total' }])).stopReason).toBe('end_turn');

		// A chat whose session was closed opens it again by its id, as after a restart.
		updates.length = 0;
		await connection.loadSession(closed, work);
		await new Promise(resolve => setTimeout(resolve, 500));
		const replayed = updates.flatMap(u => u.sessionId === closed && u.update.sessionUpdate === 'user_message_chunk' ? [contentBlockToText(u.update.content)] : []).filter(isPrompt);
		expect(replayed).toEqual(['Fix the rounding in the cart total']);
		expect((await connection.prompt(closed, [{ type: 'text', text: 'And the tax line' }])).stopReason).toBe('end_turn');
	}, 90_000);

	it('ends the prompt running in the session it closes', async () => {
		const { connection, work, slowAsked } = await startAgent();
		const sessionId = await openSession(connection, work);
		const kept = await openSession(connection, work);
		const running = connection.prompt(sessionId, [{ type: 'text', text: slowPrompt }]).then(r => ({ stopReason: r.stopReason }), (err: Error) => ({ error: err.message }));
		await slowAsked;
		await connection.close(sessionId);
		expect(await running).toEqual({ stopReason: 'cancelled' });
		expect((await connection.prompt(kept, [{ type: 'text', text: 'Fix the rounding in the cart total' }])).stopReason).toBe('end_turn');
	}, 90_000);
});
