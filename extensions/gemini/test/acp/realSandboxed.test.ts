/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks what Sandboxed mode (src/acp/containment.ts) rests on in a real Gemini CLI: the policy
// file a folder's settings name runs that folder's shell commands without asking, in Auto Edit
// alone and for that folder's sessions alone; with the per-command sandbox beside it, a command
// cannot write outside the folder, the request to reach further has no session-wide Allow, and a
// session loaded again on a process started in the folder keeps both. The CLI talks to a fake
// Gemini API on localhost that asks for the commands it is given. The sandbox cases run on macOS
// only, where the sandbox was measured, and in a folder outside the temp folders, which the
// sandbox lets every command write. Runs against the bundled CLI or GEMINI_CLI_PATH (test/realCli.ts).

import { ChildProcessWithoutNullStreams, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentConnection } from '../../src/acp/agentConnection';
import { resolveAgentCommand, spawnAgent } from '../../src/acp/agentProcess';
import { applyContainment, prepareSandboxedPolicy, setSandboxedPolicy } from '../../src/acp/containment';
import { shellToolName } from '../../src/acp/toolPolicy';
import { describeRealCli, realCliPath } from '../realCli';

interface ShellCall {
	readonly command: string;
	/** What the model asks the sandbox to be widened by, as the CLI's shell tool takes it. */
	readonly additional_permissions?: unknown;
}

/** A Gemini API that asks for each of `calls` in turn, one a request, then ends the turn. */
async function startFakeGemini(calls: ShellCall[]): Promise<Server> {
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', chunk => body += chunk);
		req.on('end', () => {
			const request = JSON.parse(body || '{}') as { contents?: { role?: string; parts?: { text?: string; functionResponse?: unknown }[] }[] };
			const last = request.contents?.at(-1)?.parts ?? [];
			// The turn's own request and each tool's answer get the next command; anything else the CLI asks ends at once.
			const next = last.some(part => part.functionResponse) || last.some(part => part.text?.includes('Go.')) ? calls.shift() : undefined;
			const content = next
				? { role: 'model', parts: [{ functionCall: { name: shellToolName, args: { description: 'Run a command', ...next } } }] }
				: { role: 'model', parts: [{ text: 'Done.' }] };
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

describeRealCli('gemini --acp with the Sandboxed policy', () => {
	const children: ChildProcessWithoutNullStreams[] = [];
	const connections: AgentConnection[] = [];
	let server: Server | undefined;
	let home: string | undefined;

	afterEach(() => {
		connections.splice(0).forEach(connection => connection.dispose());
		children.splice(0).forEach(child => child.kill());
		server?.close();
		server = undefined;
		if (home) {
			rmSync(home, { recursive: true, force: true });
			home = undefined;
		}
	});

	/** A home with a repository, an agent's copy of it and a folder outside both, under `root`. */
	function folders(root: string): { home: string; repo: string; copy: string; outside: string } {
		mkdirSync(root, { recursive: true });
		const created = realpathSync(mkdtempSync(path.join(root, 'sandboxed-')));
		home = created;
		const repo = path.join(created, 'repo');
		const copy = path.join(created, 'copies', 'agent');
		const outside = path.join(created, 'outside');
		mkdirSync(repo);
		mkdirSync(outside);
		mkdirSync(path.join(created, '.gemini'));
		const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
		writeFileSync(path.join(repo, 'a.txt'), 'a\n');
		git(repo, 'init', '-q', '-b', 'main');
		git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'start');
		git(repo, 'worktree', 'add', '-q', '-b', 'agent', copy);
		writeFileSync(path.join(created, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false } }));
		writeFileSync(path.join(created, '.gemini', 'trustedFolders.json'), JSON.stringify({ [repo]: 'TRUST_FOLDER', [copy]: 'TRUST_FOLDER' }));
		return { home: created, repo, copy, outside };
	}

	/** A CLI started in `cwd`, whose every permission request is noted in `asked` by its options' kinds, and rejected. */
	async function start(cwd: string, calls: ShellCall[], asked: string[][]): Promise<AgentConnection> {
		server ??= await startFakeGemini(calls);
		const env: NodeJS.ProcessEnv = {
			...process.env, HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'fake',
			GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, NO_PROXY: '127.0.0.1',
		};
		// Vitest's own variables switch the CLI into its test behaviour.
		for (const key of Object.keys(env).filter(k => k.startsWith('VITEST') || /^https?_proxy$/i.test(k))) {
			delete env[key];
		}
		const child = spawnAgent(resolveAgentCommand({ cliPath: realCliPath, execPath: process.execPath, env, platform: process.platform, extraArgs: [] }), cwd);
		child.stderr.resume();
		children.push(child);
		const connection = new AgentConnection(child.stdin, child.stdout, {
			sessionUpdate: () => { },
			requestPermission: async params => {
				asked.push(params.options.map(option => option.kind).sort());
				return { outcome: { outcome: 'selected', optionId: params.options.find(option => option.kind === 'reject_once')!.optionId } };
			},
		});
		connections.push(connection);
		await connection.initialize();
		return connection;
	}

	/** One turn in `sessionId`, in `mode`, that asks for `commands`; resolves with what was asked of the user for it. */
	async function turn(connection: AgentConnection, sessionId: string, mode: string, calls: ShellCall[], asked: string[][], commands: ShellCall[]): Promise<string[][]> {
		// A concrete model skips the CLI's routing call.
		await connection.setModel(sessionId, 'gemini-2.5-flash');
		await connection.setMode(sessionId, mode);
		asked.length = 0;
		calls.push(...commands);
		await connection.prompt(sessionId, [{ type: 'text', text: 'Go.' }]);
		return [...asked];
	}

	it('runs a folder\'s shell commands without asking in Auto Edit, redirection too, and asks in Default and in every other folder', async () => {
		const { home: created, repo, copy } = folders(tmpdir());
		const policy = await prepareSandboxedPolicy(path.join(created, 'geminicode', 'sandboxed-policy'));
		const settings: Record<string, unknown> = {};
		setSandboxedPolicy(settings, policy, true);
		mkdirSync(path.join(copy, '.gemini'));
		writeFileSync(path.join(copy, '.gemini', 'settings.json'), JSON.stringify(settings));
		const calls: ShellCall[] = [];
		const asked: string[][] = [];
		const connection = await start(repo, calls, asked);
		const inCopy = (await connection.newSession(copy, [])).sessionId;
		const inRepo = (await connection.newSession(repo, [])).sessionId;
		const autoEdit = await turn(connection, inCopy, 'autoEdit', calls, asked, [{ command: `echo hi > ${path.join(copy, 'auto.txt')} 2>&1` }]);
		const byDefault = await turn(connection, inCopy, 'default', calls, asked, [{ command: `touch ${path.join(copy, 'default.txt')}` }]);
		const elsewhere = await turn(connection, inRepo, 'autoEdit', calls, asked, [{ command: `touch ${path.join(repo, 'repo.txt')}` }]);
		expect({
			autoEdit: [autoEdit.length, existsSync(path.join(copy, 'auto.txt'))],
			byDefault: [byDefault.length, existsSync(path.join(copy, 'default.txt'))],
			elsewhere: [elsewhere.length, existsSync(path.join(repo, 'repo.txt'))],
		}).toEqual({ autoEdit: [0, true], byDefault: [1, false], elsewhere: [1, false] });
	}, 120_000);

	it.runIf(process.platform === 'darwin')('keeps a Sandboxed session\'s commands in its copy, asks with no session-wide Allow to reach further, and does both again after a reload', async () => {
		// Not under the temp folders: the sandbox lets every command write those.
		const { home: created, copy, outside } = folders(path.join(import.meta.dirname, '..', '..', 'node_modules', '.cache', 'geminicode-tests'));
		const policy = await prepareSandboxedPolicy(path.join(created, 'geminicode', 'sandboxed-policy'));
		expect(await applyContainment(copy, true, { file: policy, on: true })).toBeUndefined();
		const calls: ShellCall[] = [];
		const asked: string[][] = [];
		const first = await start(copy, calls, asked);
		const { sessionId } = await first.newSession(copy, []);
		const inside = await turn(first, sessionId, 'autoEdit', calls, asked, [{ command: `touch ${path.join(copy, 'in.txt')}` }, { command: `touch ${path.join(outside, 'plain.txt')}` }]);
		const wider = await turn(first, sessionId, 'autoEdit', calls, asked, [{ command: `touch ${path.join(outside, 'wide.txt')}`, additional_permissions: { fileSystem: { write: [outside] } } }]);
		const before = { in: existsSync(path.join(copy, 'in.txt')), plain: existsSync(path.join(outside, 'plain.txt')), wide: existsSync(path.join(outside, 'wide.txt')) };
		first.dispose();
		children[0].kill();

		// As a reopened chat: a new process, started in the copy, loads the session.
		const second = await start(copy, calls, asked);
		await second.loadSession(sessionId, copy, []);
		const again = await turn(second, sessionId, 'autoEdit', calls, asked, [{ command: `touch ${path.join(copy, 'in2.txt')}` }, { command: `touch ${path.join(outside, 'plain2.txt')}` }]);
		expect({
			inside, wider, before, again,
			after: { in: existsSync(path.join(copy, 'in2.txt')), plain: existsSync(path.join(outside, 'plain2.txt')) },
		}).toEqual({
			inside: [], wider: [['allow_once', 'reject_once']], before: { in: true, plain: false, wide: false }, again: [],
			after: { in: true, plain: false },
		});
	}, 240_000);
});
