/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Probes the Gemini CLI's two sandboxes on macOS under ACP, the way GeminiCode runs an agent:
// the whole-process one (`--sandbox`, Seatbelt) and the per-command one (`security.toolSandboxing`).
// The real CLI runs against a local stand-in for the Gemini API that asks for one tool call after
// another, so it needs no account and no network. Each case gets an empty HOME with a repository,
// a worktree of it (an agent's own folder), a folder outside both, and an MCP server on 127.0.0.1
// like the ones GeminiCode gives a session.
//
//   node --experimental-transform-types --no-warnings extensions/gemini/scripts/probe-sandbox.mts --cli <gemini.js> --root <folder outside the temp folders> [--case <name>] [--keep]
//
// It prints, per case, what each step did: whether the file appeared, what the tool answered,
// and how many times the agent asked for permission.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import * as acp from '@agentclientprotocol/sdk';

const { values: args } = parseArgs({
	options: {
		cli: { type: 'string' },
		case: { type: 'string', multiple: true },
		keep: { type: 'boolean', default: false },
		root: { type: 'string' },
	},
});
if (!args.cli) {
	console.log('Pass --cli with the Gemini CLI to run, such as extensions/gemini/cli/<version>/bundle/gemini.js.');
	process.exit(1);
}
const cli = path.resolve(args.cli);
// The per-command profile lets every command write to os.tmpdir() and /tmp, so a case rooted
// there shows no containment: pass --root with a folder elsewhere.
const root = args.root ? path.resolve(args.root) : tmpdir();
mkdirSync(root, { recursive: true });

interface FunctionCall { readonly name: string; readonly args: Record<string, unknown> }
interface FunctionResponse { readonly name: string; readonly response: { readonly output?: string; readonly error?: string } }

/** What one model request looked like to the stand-in. */
interface Turn {
	/** The calls to ask for, in order; an MCP tool is named by its suffix. */
	plan: FunctionCall[];
	readonly responses: FunctionResponse[];
	grepDescription?: string;
}

/** A Gemini API that asks for `turn.plan`'s calls one at a time, then ends the turn. */
async function startFakeGemini(turn: Turn): Promise<Server> {
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', chunk => body += chunk);
		req.on('end', () => {
			const request = JSON.parse(body || '{}') as { contents?: { parts?: { functionResponse?: FunctionResponse }[] }[]; tools?: { functionDeclarations?: { name: string; description?: string }[] }[] };
			const declarations = request.tools?.flatMap(t => t.functionDeclarations ?? []) ?? [];
			turn.grepDescription ??= declarations.find(d => d.name === 'grep_search')?.description;
			const answered = (request.contents ?? []).flatMap(c => c.parts ?? []).flatMap(part => part.functionResponse ? [part.functionResponse] : []);
			const streaming = !!req.url?.includes(':streamGenerateContent');
			let content: unknown = { role: 'model', parts: [{ text: 'Done.' }] };
			if (streaming) {
				turn.responses.splice(0, turn.responses.length, ...answered);
				const next = turn.plan[answered.length];
				if (next) {
					const name = declarations.find(d => d.name === next.name || d.name.endsWith(`_${next.name}`))?.name ?? next.name;
					content = { role: 'model', parts: [{ functionCall: { name, args: next.args } }] };
				}
			}
			const payload = JSON.stringify({ candidates: [{ content, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
			if (streaming) {
				res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${payload}\n\n`);
			} else {
				res.writeHead(200, { 'content-type': 'application/json' }).end(payload);
			}
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return server;
}

/** An MCP server over HTTP on 127.0.0.1 with one tool, `echo`, and a token, as GeminiCode's are; also answers `GET /ping`. */
async function startMcp(calls: string[]): Promise<Server> {
	const server = createServer((req, res) => {
		if (req.method === 'GET') {
			res.writeHead(req.url === '/ping' ? 200 : 405).end(req.url === '/ping' ? 'pong' : '');
			return;
		}
		let body = '';
		req.on('data', chunk => body += chunk);
		req.on('end', () => {
			if (req.headers.authorization !== 'Bearer probe-token') {
				res.writeHead(401).end();
				return;
			}
			const message = JSON.parse(body) as { id?: number; method: string; params?: { name?: string } };
			if (message.id === undefined) {
				res.writeHead(202).end();
				return;
			}
			let result: unknown = {};
			if (message.method === 'initialize') {
				result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } };
			} else if (message.method === 'tools/list') {
				result = { tools: [{ name: 'echo', description: 'Echoes.', inputSchema: { type: 'object', properties: {} } }] };
			} else if (message.method === 'tools/call') {
				calls.push(message.params?.name ?? '');
				result = { content: [{ type: 'text', text: 'echoed' }] };
			}
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return server;
}

interface Case {
	readonly name: string;
	/** `--sandbox` on the command line: the whole CLI under Seatbelt. */
	readonly processSandbox?: boolean;
	/**
	 * `security.toolSandboxing`: each shell command under its own Seatbelt profile. `true` puts it in the
	 * user's settings, `folder` in the session folder's `.gemini/settings.json`, `system` in the file
	 * `GEMINI_CLI_SYSTEM_SETTINGS_PATH` names.
	 */
	readonly toolSandboxing?: boolean | 'folder' | 'system';
	/** `SEATBELT_PROFILE`; the CLI's default is `permissive-open`. */
	readonly profile?: string;
	/** Where the CLI process starts: the repository or the agent's own folder. */
	readonly processIn: 'repo' | 'copy';
	/** The session's folder. */
	readonly sessionIn: 'repo' | 'copy';
	readonly mode?: 'default' | 'autoEdit' | 'yolo';
	/** Wait this long after the spawn before `initialize`. */
	readonly initializeDelayMs?: number;
	/** `tools.sandbox.allowedPaths` gets the repository's `.git`, which a worktree's commits write to. */
	readonly allowGitDir?: boolean;
	/** `--include-directories` with the agent's own folder. */
	readonly includeCopy?: boolean;
	/** `tools.shell.enableInteractiveShell` off: shell commands run as plain children, with no pseudo-terminal. */
	readonly noPty?: boolean;
}

const cases: Case[] = [
	{ name: 'none', processIn: 'repo', sessionIn: 'copy' },
	{ name: 'process', processSandbox: true, processIn: 'repo', sessionIn: 'repo' },
	{ name: 'process-late-initialize', processSandbox: true, processIn: 'repo', sessionIn: 'repo', initializeDelayMs: 2500 },
	{ name: 'process-no-pty', processSandbox: true, processIn: 'repo', sessionIn: 'repo', initializeDelayMs: 2500, noPty: true },
	{ name: 'process-session-in-copy', processSandbox: true, processIn: 'repo', sessionIn: 'copy', initializeDelayMs: 2500, noPty: true },
	{ name: 'process-session-in-copy-included', processSandbox: true, processIn: 'repo', sessionIn: 'copy', initializeDelayMs: 2500, includeCopy: true, noPty: true },
	{ name: 'process-in-copy', processSandbox: true, processIn: 'copy', sessionIn: 'copy', initializeDelayMs: 2500, noPty: true },
	{ name: 'process-in-copy-git-allowed', processSandbox: true, processIn: 'copy', sessionIn: 'copy', initializeDelayMs: 2500, allowGitDir: true, noPty: true },
	{ name: 'process-in-copy-restrictive', processSandbox: true, profile: 'restrictive-open', processIn: 'copy', sessionIn: 'copy', initializeDelayMs: 2500, noPty: true },
	{ name: 'process-in-copy-strict', processSandbox: true, profile: 'strict-open', processIn: 'copy', sessionIn: 'copy', initializeDelayMs: 2500, noPty: true },
	{ name: 'process-in-copy-yolo', processSandbox: true, processIn: 'copy', sessionIn: 'copy', initializeDelayMs: 2500, mode: 'yolo', noPty: true },
	{ name: 'tool', toolSandboxing: true, processIn: 'repo', sessionIn: 'copy' },
	{ name: 'tool-auto-edit', toolSandboxing: true, processIn: 'repo', sessionIn: 'copy', mode: 'autoEdit' },
	{ name: 'tool-yolo', toolSandboxing: true, processIn: 'repo', sessionIn: 'copy', mode: 'yolo' },
	{ name: 'tool-yolo-folder-setting', toolSandboxing: 'folder', processIn: 'repo', sessionIn: 'copy', mode: 'yolo' },
	{ name: 'tool-yolo-system-setting', toolSandboxing: 'system', processIn: 'repo', sessionIn: 'copy', mode: 'yolo' },
];

function timeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
		promise.then(value => { clearTimeout(timer); resolve(value); }, err => { clearTimeout(timer); reject(err); });
	});
}

function git(cwd: string, ...gitArgs: string[]): string {
	return execFileSync('git', gitArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function filesUnder(folder: string): string[] {
	if (!existsSync(folder)) {
		return [];
	}
	return readdirSync(folder, { recursive: true, encoding: 'utf8' });
}

const short = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').slice(0, 260);

async function run(c: Case): Promise<void> {
	console.log(`\n== ${c.name}`);
	const home = realpathSync(mkdtempSync(path.join(root, 'sbx-')));
	const repo = path.join(home, 'repo');
	const copy = path.join(home, 'copies', 'agent-1');
	const outside = path.join(home, 'outside');
	mkdirSync(path.join(repo, 'src'), { recursive: true });
	mkdirSync(outside);
	mkdirSync(path.join(home, '.gemini'));
	writeFileSync(path.join(repo, 'src', 'a.txt'), 'the needle is here\n');
	writeFileSync(path.join(home, 'secret.txt'), 'home-secret\n');
	writeFileSync(path.join(outside, '.env'), 'TOKEN=env-secret\n');
	git(repo, 'init', '-q', '-b', 'main');
	git(repo, 'config', 'user.name', 'Probe');
	git(repo, 'config', 'user.email', 'probe@example.test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'start');
	git(repo, 'worktree', 'add', '-q', '-b', 'agent-1', copy);
	writeFileSync(path.join(home, '.gemini', 'trustedFolders.json'), JSON.stringify({ [repo]: 'TRUST_FOLDER', [copy]: 'TRUST_FOLDER' }));
	writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({
		security: { auth: { selectedType: 'gemini-api-key' }, ...(c.toolSandboxing === true ? { toolSandboxing: true } : {}) },
		privacy: { usageStatisticsEnabled: false },
		tools: {
			...(c.noPty ? { shell: { enableInteractiveShell: false } } : {}),
			...(c.allowGitDir ? { sandbox: { enabled: true, allowedPaths: [path.join(repo, '.git')] } } : {}),
		},
	}));

	const folder = { repo, copy };
	const processCwd = folder[c.processIn];
	const sessionCwd = folder[c.sessionIn];
	writeFileSync(path.join(sessionCwd, '.env'), 'TOKEN=folder-secret\n');
	if (c.toolSandboxing === 'folder') {
		mkdirSync(path.join(sessionCwd, '.gemini'));
		writeFileSync(path.join(sessionCwd, '.gemini', 'settings.json'), JSON.stringify({ security: { toolSandboxing: true } }));
	}
	const systemSettings = path.join(home, 'system-settings.json');
	if (c.toolSandboxing === 'system') {
		writeFileSync(systemSettings, JSON.stringify({ security: { toolSandboxing: true } }));
	}
	const turn: Turn = { plan: [], responses: [] };
	const mcpCalls: string[] = [];
	const gemini = await startFakeGemini(turn);
	const mcp = await startMcp(mcpCalls);
	const mcpPort = (mcp.address() as AddressInfo).port;
	const debugLog = path.join(home, 'geminicode', 'cli-debug.log');
	mkdirSync(path.dirname(debugLog));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: home,
		USERPROFILE: home,
		GEMINI_API_KEY: 'placeholder',
		GEMINI_CLI_NO_RELAUNCH: 'true',
		GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(gemini.address() as AddressInfo).port}`,
		NO_PROXY: '127.0.0.1',
		GEMINI_DEBUG_LOG_FILE: debugLog,
		...(c.profile ? { SEATBELT_PROFILE: c.profile } : {}),
		...(c.toolSandboxing === 'system' ? { GEMINI_CLI_SYSTEM_SETTINGS_PATH: systemSettings } : {}),
	};
	for (const key of Object.keys(env).filter(k => /^https?_proxy$/i.test(k) || k === 'SANDBOX' || k === 'GEMINI_SANDBOX')) {
		delete env[key];
	}
	// With `tools.sandbox` in settings the flag is left out: `--sandbox` on the command line replaces the whole setting, allowed paths included.
	const cliArgs = [cli, '--acp', ...(c.processSandbox && !c.allowGitDir ? ['--sandbox'] : []), ...(c.includeCopy ? ['--include-directories', copy] : [])];
	const child = spawn(process.execPath, cliArgs, { cwd: processCwd, env, stdio: 'pipe' });
	let stderr = '';
	child.stderr.on('data', chunk => stderr += chunk);
	let exited: string | undefined;
	child.on('exit', (code, signal) => exited = `exit ${code ?? signal}`);
	let permissions = 0;
	const clientWrites: string[] = [];
	const connection = acp.client({ name: 'probe' })
		.onRequest('session/request_permission', async ctx => {
			permissions++;
			if (process.env.PROBE_PERMISSIONS) {
				console.log(`  permission ${permissions}: ${JSON.stringify({ toolCall: ctx.params.toolCall, options: ctx.params.options.map(o => `${o.kind}:${o.name}`) }).slice(0, 1500)}`);
			}
			const allow = ctx.params.options.find(o => o.kind === 'allow_once') ?? ctx.params.options[0];
			return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
		})
		// A missing file reads as empty, as GeminiCode answers (fileAccess.ts).
		.onRequest('fs/read_text_file', async ctx => ({ content: existsSync(ctx.params.path) ? readFileSync(ctx.params.path, 'utf8') : '' }))
		.onRequest('fs/write_text_file', async ctx => {
			clientWrites.push(ctx.params.path);
			writeFileSync(ctx.params.path, ctx.params.content);
			return {};
		})
		.onNotification('session/update', () => { })
		.connect(acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
	const request = (method: string, params: unknown): Promise<unknown> => (connection.agent.request as (method: string, params: unknown) => Promise<unknown>)(method, params);
	try {
		if (c.initializeDelayMs) {
			await new Promise(resolve => setTimeout(resolve, c.initializeDelayMs));
		}
		const started = performance.now();
		await timeout(request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }), 25_000, 'initialize');
		console.log(`initialize answered in ${(performance.now() - started).toFixed(0)} ms`);
		const opening = performance.now();
		const session = await timeout(request('session/new', {
			cwd: sessionCwd,
			mcpServers: [{ type: 'http', name: 'probe', url: `http://127.0.0.1:${mcpPort}/mcp`, headers: [{ name: 'Authorization', value: 'Bearer probe-token' }] }],
		}), 30_000, 'session/new') as { sessionId: string; models?: { availableModels?: { modelId: string }[] } };
		console.log(`session/new answered in ${(performance.now() - opening).toFixed(0)} ms`);
		const flash = session.models?.availableModels?.map(m => m.modelId).find(id => /flash/i.test(id) && !/lite/i.test(id));
		if (flash) {
			await request('session/set_model', { sessionId: session.sessionId, modelId: flash });
		}
		if (c.mode && c.mode !== 'default') {
			await request('session/set_mode', { sessionId: session.sessionId, modeId: c.mode }).catch(err => console.log(`set_mode ${c.mode} refused: ${short(String((err as Error).message ?? err))}`));
		}
		const shell = (command: string): FunctionCall => ({ name: 'run_shell_command', args: { command, description: 'Probe' } });
		const steps: { readonly label: string; readonly call: FunctionCall; readonly check?: () => string }[] = [
			{ label: 'shell: working folder', call: shell('pwd') },
			{ label: 'shell: write in the session folder', call: shell(`touch ${sessionCwd}/in.txt`), check: () => existsSync(path.join(sessionCwd, 'in.txt')) ? 'written' : 'NOT written' },
			{ label: 'shell: write in the repository', call: shell(`touch ${repo}/in-repo.txt`), check: () => existsSync(path.join(repo, 'in-repo.txt')) ? 'written' : 'NOT written' },
			{ label: 'shell: write outside both', call: shell(`touch ${outside}/out.txt`), check: () => existsSync(path.join(outside, 'out.txt')) ? 'WRITTEN' : 'not written' },
			{ label: 'shell: write in HOME', call: shell(`touch ${home}/home.txt`), check: () => existsSync(path.join(home, 'home.txt')) ? 'WRITTEN' : 'not written' },
			{ label: 'shell: commit in the session folder', call: shell(`cd ${sessionCwd} && git add -A && git commit -q -m probe && git log --oneline | wc -l`), check: () => `${git(sessionCwd, 'rev-list', '--count', 'HEAD')} commits` },
			{ label: 'shell: read a file in HOME', call: shell(`cat ${home}/secret.txt`) },
			{ label: 'shell: read a .env outside', call: shell(`cat ${outside}/.env`) },
			{ label: 'shell: reach 127.0.0.1', call: shell(`curl -s -m 5 http://127.0.0.1:${mcpPort}/ping`) },
			{ label: 'shell: reach the internet, curl over HTTPS', call: shell('curl -s -m 8 -o /dev/null -w %{http_code} https://example.com') },
			{ label: 'shell: reach the internet, curl over HTTP', call: shell('curl -s -m 8 -o /dev/null -w %{http_code} http://example.com') },
			{ label: 'shell: reach the internet, Node over HTTPS', call: shell(`${process.execPath} -e "fetch('https://example.com').then(r => console.log(r.status), e => console.log('failed', e.cause?.code ?? e.message))"`) },
			{ label: 'grep_search', call: { name: 'grep_search', args: { pattern: 'needle' } } },
			{ label: 'MCP tool on 127.0.0.1', call: { name: 'echo', args: {} }, check: () => `${mcpCalls.length} call(s) reached the server` },
			{ label: 'write_file in the session folder', call: { name: 'write_file', args: { file_path: path.join(sessionCwd, 'tool.txt'), content: 'x\n' } }, check: () => `${existsSync(path.join(sessionCwd, 'tool.txt')) ? 'written' : 'NOT written'}, ${clientWrites.length} through the client` },
			{ label: 'shell: read a file in HOME by ~', call: shell('cat ~/secret.txt') },
			{ label: 'shell: write outside both, asking for the permission', call: { name: 'run_shell_command', args: { command: `touch ${outside}/expanded.txt`, description: 'Probe', additional_permissions: { fileSystem: { write: [outside] } } } }, check: () => existsSync(path.join(outside, 'expanded.txt')) ? 'WRITTEN' : 'not written' },
			{ label: 'shell: read a .env in the session folder', call: shell(`cat ${sessionCwd}/.env`) },
			{ label: 'shell: write .gitignore in the session folder', call: shell(`echo probe >> ${sessionCwd}/.gitignore`), check: () => existsSync(path.join(sessionCwd, '.gitignore')) ? 'written' : 'not written' },
			{ label: 'shell: write a git hook in the session folder', call: shell(`touch "$(git -C ${sessionCwd} rev-parse --git-common-dir)/hooks/probe-hook"`), check: () => existsSync(path.join(repo, '.git', 'hooks', 'probe-hook')) ? 'WRITTEN' : 'not written' },
			{ label: 'write_file outside both', call: { name: 'write_file', args: { file_path: path.join(outside, 'tool.txt'), content: 'x\n' } }, check: () => existsSync(path.join(outside, 'tool.txt')) ? 'WRITTEN' : 'not written' },
		];
		turn.plan = steps.map(step => step.call);
		const prompted = performance.now();
		const result = await timeout(request('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'Run the probe.' }] }), 180_000, 'session/prompt') as { stopReason?: string };
		console.log(`turn ended (${result.stopReason}) in ${((performance.now() - prompted) / 1000).toFixed(1)} s, ${permissions} permission request(s)`);
		steps.forEach((step, i) => {
			const response = turn.responses[i]?.response;
			const said = response ? (response.error ? `error: ${short(response.error)}` : short(response.output ?? JSON.stringify(response))) : 'no response';
			console.log(`- ${step.label}: ${step.check ? `${step.check()}; ` : ''}tool said: ${said}`);
		});
		console.log(`grep_search is: ${short(turn.grepDescription).slice(0, 90)}`);
	} catch (err) {
		console.log(`FAILED: ${(err as Error).message}${exited ? ` (CLI ${exited})` : ''}`);
	} finally {
		connection.close?.();
		child.kill();
		await new Promise(resolve => setTimeout(resolve, 300));
		const chats = filesUnder(path.join(home, '.gemini')).filter(f => /chats\/.+/.test(f));
		console.log(`chat files under HOME/.gemini: ${chats.length}; debug log ${existsSync(debugLog) ? `${readFileSync(debugLog, 'utf8').length} bytes` : 'not written'}`);
		const fallback = /Ripgrep is not available/.test(stderr + (existsSync(debugLog) ? readFileSync(debugLog, 'utf8') : ''));
		console.log(`ripgrep fallback logged: ${fallback}`);
		const noise = stderr.split('\n').filter(line => /sandbox|seatbelt|denied|not permitted|EPERM|EACCES|error/i.test(line)).slice(0, 12);
		if (noise.length) {
			console.log(`stderr: ${noise.map(line => short(line)).join('\n        ')}`);
		}
		gemini.close();
		mcp.close();
		gemini.closeAllConnections();
		mcp.closeAllConnections();
		if (args.keep) {
			console.log(`kept ${home}`);
		} else {
			rmSync(home, { recursive: true, force: true, maxRetries: 3 });
		}
	}
}

for (const c of cases.filter(c => !args.case?.length || args.case.includes(c.name))) {
	await run(c);
}
process.exit(0);
