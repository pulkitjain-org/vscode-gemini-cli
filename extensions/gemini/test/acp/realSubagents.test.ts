/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks that a real Gemini CLI in ACP mode hands a task to a custom subagent made the way the Settings
// page makes one, and that it needs the rule GeminiCode's tool policy adds for it: without the rule the
// CLI refuses the call. The CLI talks to a fake Gemini API on localhost that asks for invoke_agent on
// the hand-over sentence and ends the subagent's own run with complete_task. Runs with an empty HOME.

import { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentConnection } from '../../src/acp/agentConnection';
import { resolveAgentCommand, spawnAgent } from '../../src/acp/agentProcess';
import { subagentsFolder } from '../../src/acp/subagentFiles';
import { availableSubagents, subagentPrompt, subagentRuleNames, subagentTemplate } from '../../src/acp/subagents';
import { prepareToolPolicy } from '../../src/acp/toolPolicy';
import { trustFolder } from '../../src/acp/trustedFolders';
import { describeRealCli, realCliPath } from '../realCli';

interface FunctionResponse {
	readonly name: string;
	readonly response: { readonly output?: string; readonly error?: string };
}

interface Seen {
	/** What invoke_agent answered. */
	readonly responses: FunctionResponse[];
	/** Whether the main agent was offered invoke_agent, and its system prompt named the subagent. */
	offered: boolean;
	/** How many requests the subagent's own run made. */
	subagentRequests: number;
}

async function startFakeGemini(seen: Seen): Promise<Server> {
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', chunk => body += chunk);
		req.on('end', () => {
			const request = JSON.parse(body || '{}') as {
				contents?: { parts?: { text?: string; functionResponse?: FunctionResponse }[] }[];
				tools?: { functionDeclarations?: { name: string }[] }[];
				systemInstruction?: { parts?: { text?: string }[] };
			};
			const parts = request.contents?.at(-1)?.parts ?? [];
			const tools = request.tools?.flatMap(t => t.functionDeclarations ?? []).map(d => d.name) ?? [];
			const answered = parts.flatMap(part => part.functionResponse ? [part.functionResponse] : []);
			// Only a subagent's run has complete_task.
			const subagent = tools.includes('complete_task');
			const named = /hand this task to the "([a-z0-9_-]+)" subagent/.exec(parts.map(part => part.text ?? '').join('\n'))?.[1];
			let content: unknown = { role: 'model', parts: [{ text: 'Done.' }] };
			if (subagent) {
				seen.subagentRequests++;
				if (!answered.length) {
					content = { role: 'model', parts: [{ functionCall: { name: 'complete_task', args: { result: 'Wrote 2 tests for the discount rule.' } } }] };
				}
			} else if (answered.length) {
				seen.responses.push(...answered);
			} else if (named) {
				seen.offered = tools.includes('invoke_agent') && !!request.systemInstruction?.parts?.some(part => part.text?.includes(named));
				content = { role: 'model', parts: [{ functionCall: { name: 'invoke_agent', args: { agent_name: named, prompt: 'Cover the discount rule with unit tests.' } } }] };
			}
			const payload = JSON.stringify({ candidates: [{ content, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
			if (req.url?.includes(':streamGenerateContent')) {
				res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${payload}\n\n`);
			} else {
				res.writeHead(200, { 'content-type': 'application/json' }).end(payload);
			}
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return server;
}

describeRealCli('gemini --acp with a custom subagent', () => {
	let child: ChildProcessWithoutNullStreams | undefined;
	let connection: AgentConnection | undefined;
	let server: Server | undefined;

	afterEach(() => {
		connection?.dispose();
		child?.kill();
		server?.close();
	});

	/** One turn that names the subagent, with or without the policy's rule for it. */
	async function handOver(withRule: boolean): Promise<{ names: string[]; offered: boolean; permissions: number; subagentRan: boolean; answer: string | undefined }> {
		const seen: Seen = { responses: [], offered: false, subagentRequests: 0 };
		server = await startFakeGemini(seen);
		const home = mkdtempSync(path.join(tmpdir(), 'gemini-home-'));
		const work = mkdtempSync(path.join(tmpdir(), 'gemini-work-'));
		const geminiDir = path.join(home, '.gemini');
		mkdirSync(subagentsFolder(home), { recursive: true });
		writeFileSync(path.join(geminiDir, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
		writeFileSync(path.join(subagentsFolder(home), 'test-writer.md'), subagentTemplate('test-writer', 'Writes unit tests for a change and runs them.'));
		trustFolder(path.join(geminiDir, 'trustedFolders.json'), work);
		const names = (await availableSubagents(work, geminiDir, true)).map(agent => agent.name);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: home,
			USERPROFILE: home,
			GEMINI_API_KEY: 'fake',
			GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
			NO_PROXY: '127.0.0.1',
		};
		// Vitest's own variables switch the CLI into its test behaviour.
		for (const key of Object.keys(env).filter(k => k.startsWith('VITEST') || /^https?_proxy$/i.test(k))) {
			delete env[key];
		}
		const extraArgs = await prepareToolPolicy(path.join(home, 'geminicode-policy'), { allowAutoEdit: true, allowYolo: false, allowShell: true, subagents: withRule ? subagentRuleNames(names) : [] });
		child = spawnAgent(resolveAgentCommand({ cliPath: realCliPath, execPath: process.execPath, env, platform: process.platform, extraArgs }), work);
		child.stderr.resume();
		let permissions = 0;
		connection = new AgentConnection(child.stdin, child.stdout, {
			sessionUpdate: () => { },
			requestPermission: async params => {
				permissions++;
				return { outcome: { outcome: 'selected', optionId: params.options.find(o => o.kind === 'allow_once')!.optionId } };
			},
		});
		await connection.initialize();
		const { sessionId } = await connection.newSession(work, []);
		// A concrete model skips the CLI's routing call.
		await connection.setModel(sessionId, 'gemini-2.5-flash');
		await connection.prompt(sessionId, [{ type: 'text', text: subagentPrompt('test-writer', '@test-writer cover the discount rule') }]);
		const response = seen.responses[0]?.response;
		return { names, offered: seen.offered, permissions, subagentRan: seen.subagentRequests > 0, answer: response?.output ?? response?.error };
	}

	it('runs a subagent made from the template when the policy has its rule', async () => {
		expect(await handOver(true)).toEqual({
			names: ['test-writer'],
			offered: true,
			permissions: 0,
			subagentRan: true,
			answer: expect.stringMatching(/Subagent 'test-writer' finished[\s\S]*Wrote 2 tests for the discount rule\./),
		});
	}, 60_000);

	// The reason for the rule. When a CLI stops refusing this, the rule in toolPolicy.ts can go.
	it('is refused by the CLI without the rule', async () => {
		expect(await handOver(false)).toEqual({
			names: ['test-writer'],
			offered: true,
			permissions: 0,
			subagentRan: false,
			answer: expect.stringMatching(/"test-writer" denied by policy/),
		});
	}, 60_000);
});
