/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Measures what a reviewer costs on the benchmark's tasks: for each task in gemini/bench/tasks,
// the author's own change (the commit the task's grader takes its tests from) is checked out as
// a merge request would be, with the task's base commit as its target, and a fresh session gets
// GeminiCode's review prompt (`reviewPrompt`). It reports the model calls and tokens of that one
// turn, as the CLI gives them. Nothing is graded: this is for sizing, beside bench-run.mts.
//
//   node --experimental-transform-types extensions/gemini/scripts/bench-review.mts --cli <gemini.js or gemini> --model <id>
//     [--tasks gemini/bench/tasks] [--only GC-131,GC-133] [--out <file>.json] [--project <google cloud project id>] [--timeout 1200000]
//
// It needs tasks whose grader starts with `git checkout -q <commit> -- <tests>`, as the tasks
// drawn from a repository's own history do. Shell commands are allowed once each, as the app's
// reviewer has them allowed by the user.

import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { parseArgs, promisify } from 'node:util';
import * as acp from '@agentclientprotocol/sdk';
import './sourceImports.mts';

const { readBenchTasks } = await import('../src/acp/benchmark.ts');
const { reviewPrompt } = await import('../src/acp/teamFlowLogic.ts');
const run = promisify(execFile);

const { values: args } = parseArgs({
	options: {
		cli: { type: 'string' }, model: { type: 'string' },
		tasks: { type: 'string', default: path.resolve(import.meta.dirname, '..', '..', '..', 'gemini', 'bench', 'tasks') },
		only: { type: 'string' }, out: { type: 'string' }, project: { type: 'string' }, timeout: { type: 'string', default: '1200000' },
	},
});
if (!args.cli || !args.model) {
	console.error('Pass --cli (the gemini executable or bundle/gemini.js) and --model.');
	process.exit(2);
}
const cli = path.resolve(args.cli);
const isScript = /\.(c|m)?js$/.test(cli);
const tasks = await readBenchTasks(args.tasks!, (args.only ?? '').split(',').map(s => s.trim()).filter(Boolean));

interface ReviewRun { readonly key: string; readonly requests: number; readonly tokensIn: number; readonly tokensOut: number; readonly wallMs: number; readonly findings: number | null; readonly stopReason: string; readonly error?: string }

async function review(task: (typeof tasks)[number], work: string): Promise<ReviewRun> {
	const change = /^git checkout -q (\w+) -- /.exec(task.grader.command)?.[1];
	if (!change) {
		return { key: task.key, requests: 0, tokensIn: 0, tokensOut: 0, wallMs: 0, findings: null, stopReason: 'not started', error: 'the grader names no commit' };
	}
	const repo = path.join(work, task.key);
	await run('git', ['clone', '--quiet', '--no-checkout', task.repo, repo]);
	await run('git', ['-C', repo, 'checkout', '--quiet', '-b', `review/${task.key}`, change]);
	await run('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/bench-base', task.baseSha]);
	const files = (await run('git', ['-C', repo, 'diff', '--name-only', `${task.baseSha}...HEAD`])).stdout.split('\n').filter(Boolean);
	const [title, ...rest] = task.prompt.split('\n');
	const prompt = reviewPrompt({ iid: 1, title, url: `${task.repo}#${task.key}`, author: 'the author', sourceBranch: `review/${task.key}`, targetBranch: 'bench-base', description: rest.join('\n') }, undefined, 'origin', files);
	const child = spawn(isScript ? process.execPath : cli, isScript ? [cli, '--acp'] : ['--acp'], {
		cwd: repo, stdio: ['pipe', 'pipe', 'ignore'],
		env: { ...process.env, GEMINI_CLI_NO_RELAUNCH: 'true', ...args.project ? { GOOGLE_CLOUD_PROJECT: args.project } : {} },
	});
	let usageUpdates = 0;
	let text = '';
	const connection = acp.client({ name: 'geminicode-bench-review' })
		.onRequest('session/request_permission', async ctx => {
			const once = ctx.params.options.find(o => o.kind === 'allow_once') ?? ctx.params.options[0];
			return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
		})
		.onNotification('session/update', ctx => {
			const update = ctx.params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } };
			if (update.sessionUpdate === 'usage_update') {
				usageUpdates++;
			}
			if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
				text += update.content.text ?? '';
			}
		})
		.connect(acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
	const ask = <T,>(method: string, params: unknown) => (connection.agent as unknown as { request(method: string, params: unknown): Promise<T> }).request(method, params);
	const started = Date.now();
	try {
		await ask('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
		const session = await ask<{ sessionId: string }>('session/new', { cwd: repo, mcpServers: [] });
		await ask('session/set_model', { sessionId: session.sessionId, modelId: args.model });
		const asked = Date.now();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const response = await Promise.race([
			ask<{ stopReason: string; _meta?: unknown }>('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }] }),
			new Promise<never>((_, reject) => timer = setTimeout(() => reject(new Error(`no end of turn after ${args.timeout} ms`)), Number(args.timeout))),
		]).finally(() => clearTimeout(timer));
		const quota = (response._meta as { quota?: { token_count?: { input_tokens?: number; output_tokens?: number }; model_usage?: unknown[] } } | undefined)?.quota;
		const block = /```json\s*([\s\S]*?)```\s*$/.exec(text.trim())?.[1];
		let findings: number | null = null;
		try {
			const parsed: unknown = block ? JSON.parse(block) : undefined;
			findings = Array.isArray(parsed) ? parsed.length : null;
		} catch {
			// A reply without a findings block that parses counts as none read.
		}
		return {
			key: task.key, requests: Math.max(usageUpdates, quota?.model_usage?.length ?? 0), tokensIn: quota?.token_count?.input_tokens ?? 0, tokensOut: quota?.token_count?.output_tokens ?? 0,
			wallMs: Date.now() - asked, findings, stopReason: response.stopReason,
		};
	} catch (err) {
		return { key: task.key, requests: usageUpdates, tokensIn: 0, tokensOut: 0, wallMs: Date.now() - started, findings: null, stopReason: 'failed', error: err instanceof Error ? err.message : String(err) };
	} finally {
		child.kill();
		rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
	}
}

const work = mkdtempSync(path.join(tmpdir(), 'geminicode-bench-review-'));
const runs: ReviewRun[] = [];
try {
	for (const task of tasks) {
		const result = await review(task, work);
		runs.push(result);
		console.log(`${task.key}: ${result.requests} requests, ${result.tokensIn} in / ${result.tokensOut} out, ${Math.round(result.wallMs / 1000)} s, ${result.findings ?? '-'} findings${result.error ? `, error: ${result.error}` : ''}`);
	}
} finally {
	rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
const done = runs.filter(r => !r.error);
const mean = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
const summary = { ranAt: new Date().toISOString(), model: args.model, reviews: runs.length, requestsPerReview: mean(done.map(r => r.requests)), tokensInPerReview: mean(done.map(r => r.tokensIn)), tokensOutPerReview: mean(done.map(r => r.tokensOut)), runs };
console.log(`\n${done.length} of ${runs.length} reviews ended; ${summary.requestsPerReview ?? '-'} requests, ${summary.tokensInPerReview ?? '-'} tokens in and ${summary.tokensOutPerReview ?? '-'} out per review.`);
if (args.out) {
	writeFileSync(path.resolve(args.out), `${JSON.stringify(summary, null, '\t')}\n`);
	console.log(`Written to ${args.out}.`);
}
process.exit(0);
