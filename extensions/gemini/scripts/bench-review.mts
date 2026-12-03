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
//
// With --cases it grades the second reader instead (gemini/bench/review-cases, see
// src/acp/benchReview.ts): each case's change is checked out, and a session in Plan mode gets
// the reader's prompt (`localReviewPrompt`) twice, once on the change as its author wrote it
// and once with the case's defect planted in the working tree. The case passes when the reader
// raises the defect where it is and raises nothing there on the clean change.
//
//   node --experimental-transform-types extensions/gemini/scripts/bench-review.mts --cli <gemini.js or gemini> --model <id>
//     --cases gemini/bench/review-cases [--only RC-131] [--out <file>.json] [--project <id>] [--timeout 1200000]

import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { parseArgs, promisify } from 'node:util';
import * as acp from '@agentclientprotocol/sdk';
import './sourceImports.mts';

const { readBenchTasks } = await import('../src/acp/benchmark.ts');
const { readReviewCases, plantDefect, gradeReviewCase } = await import('../src/acp/benchReview.ts');
const { reviewPrompt, localReviewPrompt, parseReviewFindings } = await import('../src/acp/teamFlowLogic.ts');
const run = promisify(execFile);

const { values: args } = parseArgs({
	options: {
		cli: { type: 'string' }, model: { type: 'string' },
		tasks: { type: 'string', default: path.resolve(import.meta.dirname, '..', '..', '..', 'gemini', 'bench', 'tasks') },
		cases: { type: 'string' }, only: { type: 'string' }, out: { type: 'string' }, project: { type: 'string' }, timeout: { type: 'string', default: '1200000' },
	},
});
if (!args.cli || !args.model) {
	console.error('Pass --cli (the gemini executable or bundle/gemini.js) and --model.');
	process.exit(2);
}
const cli = path.resolve(args.cli);
const isScript = /\.(c|m)?js$/.test(cli);
const only = (args.only ?? '').split(',').map(s => s.trim()).filter(Boolean);
const tasks = args.cases ? [] : await readBenchTasks(args.tasks!, only);
const cases = args.cases ? await readReviewCases(path.resolve(args.cases), only) : [];

/** What one turn in a fresh session cost and said. */
interface Turn { readonly requests: number; readonly tokensIn: number; readonly tokensOut: number; readonly wallMs: number; readonly stopReason: string; readonly text: string; readonly error?: string }

/** Sends `prompt` to a fresh session in `repo`, in `mode` when given, and waits for the turn to end. Never rejects. */
async function turn(repo: string, prompt: string, mode?: string): Promise<Turn> {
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
		if (mode) {
			await ask('session/set_mode', { sessionId: session.sessionId, modeId: mode });
		}
		await ask('session/set_model', { sessionId: session.sessionId, modelId: args.model });
		const asked = Date.now();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const response = await Promise.race([
			ask<{ stopReason: string; _meta?: unknown }>('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }] }),
			new Promise<never>((_, reject) => timer = setTimeout(() => reject(new Error(`no end of turn after ${args.timeout} ms`)), Number(args.timeout))),
		]).finally(() => clearTimeout(timer));
		const quota = (response._meta as { quota?: { token_count?: { input_tokens?: number; output_tokens?: number }; model_usage?: unknown[] } } | undefined)?.quota;
		return {
			requests: Math.max(usageUpdates, quota?.model_usage?.length ?? 0), tokensIn: quota?.token_count?.input_tokens ?? 0, tokensOut: quota?.token_count?.output_tokens ?? 0,
			wallMs: Date.now() - asked, stopReason: response.stopReason, text,
		};
	} catch (err) {
		return { requests: usageUpdates, tokensIn: 0, tokensOut: 0, wallMs: Date.now() - started, stopReason: 'failed', text, error: err instanceof Error ? err.message : String(err) };
	} finally {
		child.kill();
	}
}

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
	try {
		const done = await turn(repo, prompt);
		return { key: task.key, requests: done.requests, tokensIn: done.tokensIn, tokensOut: done.tokensOut, wallMs: done.wallMs, findings: done.error ? null : parseReviewFindings(done.text)?.length ?? null, stopReason: done.stopReason, ...done.error ? { error: done.error } : {} };
	} finally {
		rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
	}
}

/** One reading of a case: the clean change, or the change with the defect. */
interface Reading { readonly requests: number; readonly tokensIn: number; readonly tokensOut: number; readonly wallMs: number; readonly stopReason: string; readonly findings: number | null; readonly at?: { readonly kind: string; readonly line?: number; readonly title: string }; readonly error?: string }
interface CaseRun { readonly key: string; readonly passed: boolean; readonly found: boolean; readonly falsePositive: boolean; readonly place?: { readonly file: string; readonly line: number; readonly endLine: number }; readonly clean?: Reading; readonly withDefect?: Reading; readonly error?: string }

async function readCase(c: (typeof cases)[number], work: string): Promise<CaseRun> {
	const repo = path.join(work, c.key);
	try {
		await run('git', ['clone', '--quiet', '--no-checkout', c.repo, repo]);
		await run('git', ['-C', repo, 'checkout', '--quiet', '--detach', c.change]);
		const file = path.join(repo, c.defect.file);
		const planted = plantDefect(readFileSync(file, 'utf8'), c.defect);
		const status = (await run('git', ['-C', repo, 'diff', '--name-status', c.baseSha])).stdout.split('\n').filter(Boolean).map(line => line.split('\t'));
		// The same prompt both times, so the only difference the reader can see is the defect itself.
		const prompt = localReviewPrompt({ agent: c.title, goal: c.title, base: c.baseSha, files: status.map(([how, ...names]) => ({ path: names[names.length - 1], added: how === 'A', deleted: how === 'D' })) });
		const reading = async (which: string): Promise<{ reading: Reading; findings: ReturnType<typeof parseReviewFindings> }> => {
			const done = await turn(repo, prompt, 'plan');
			const findings = done.error ? undefined : parseReviewFindings(done.text);
			// A case takes two long turns: say when each ends, so a run is never silent for both.
			console.log(`${c.key}, ${which}: ${done.requests} requests, ${Math.round(done.wallMs / 1000)} s, ${findings?.length ?? '-'} findings${done.error ? `, error: ${done.error}` : ''}`);
			const at = findings?.find(f => (f.kind === 'bug' || f.kind === 'shouldFix') && f.file === planted.place.file && !!f.line && Math.abs(f.line - planted.place.line) <= 10);
			return { findings, reading: { requests: done.requests, tokensIn: done.tokensIn, tokensOut: done.tokensOut, wallMs: done.wallMs, stopReason: done.stopReason, findings: findings?.length ?? null, ...at ? { at: { kind: at.kind, line: at.line, title: at.title } } : {}, ...done.error ? { error: done.error } : {} } };
		};
		const clean = await reading('as its author wrote it');
		writeFileSync(file, planted.text);
		const withDefect = await reading('with the defect');
		// Plan mode is asked for, not enforced here: a reader that wrote to the folder read something else than the case.
		const dirty = (await run('git', ['-C', repo, 'status', '--porcelain'])).stdout.split('\n').filter(Boolean).map(line => line.slice(3));
		if (dirty.some(name => name !== c.defect.file)) {
			return { key: c.key, passed: false, found: false, falsePositive: false, place: planted.place, clean: clean.reading, withDefect: withDefect.reading, error: `the reader changed files: ${dirty.filter(name => name !== c.defect.file).join(', ')}` };
		}
		return { key: c.key, ...gradeReviewCase(withDefect.findings, clean.findings, planted.place), place: planted.place, clean: clean.reading, withDefect: withDefect.reading };
	} catch (err) {
		return { key: c.key, passed: false, found: false, falsePositive: false, error: err instanceof Error ? err.message : String(err) };
	} finally {
		rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
	}
}

const work = mkdtempSync(path.join(tmpdir(), 'geminicode-bench-review-'));
const runs: ReviewRun[] = [];
const caseRuns: CaseRun[] = [];
try {
	for (const c of cases) {
		const result = await readCase(c, work);
		caseRuns.push(result);
		const cost = [result.clean, result.withDefect].flatMap(r => r ? [r] : []);
		console.log(`${c.key}: ${result.passed ? 'passed' : 'failed'} (defect ${result.found ? 'found' : 'missed'}${result.falsePositive ? ', raised on the clean change too' : ''}), ${cost.reduce((n, r) => n + r.requests, 0)} requests, ${Math.round(cost.reduce((n, r) => n + r.wallMs, 0) / 1000)} s${result.error ? `, error: ${result.error}` : ''}`);
	}
	for (const task of tasks) {
		const result = await review(task, work);
		runs.push(result);
		console.log(`${task.key}: ${result.requests} requests, ${result.tokensIn} in / ${result.tokensOut} out, ${Math.round(result.wallMs / 1000)} s, ${result.findings ?? '-'} findings${result.error ? `, error: ${result.error}` : ''}`);
	}
} finally {
	rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
const mean = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
if (args.cases) {
	const readings = caseRuns.flatMap(r => [r.clean, r.withDefect]).flatMap(r => r && !r.error ? [r] : []);
	const summary = {
		ranAt: new Date().toISOString(), model: args.model, cases: caseRuns.length, passed: caseRuns.filter(r => r.passed).length, found: caseRuns.filter(r => r.found).length, falsePositives: caseRuns.filter(r => r.falsePositive).length,
		requestsPerReading: mean(readings.map(r => r.requests)), tokensInPerReading: mean(readings.map(r => r.tokensIn)), tokensOutPerReading: mean(readings.map(r => r.tokensOut)), runs: caseRuns,
	};
	console.log(`\n${summary.passed} of ${summary.cases} cases passed: the defect found in ${summary.found}, raised on the clean change in ${summary.falsePositives}; ${summary.requestsPerReading ?? '-'} requests per reading.`);
	if (args.out) {
		writeFileSync(path.resolve(args.out), `${JSON.stringify(summary, null, '\t')}\n`);
		console.log(`Written to ${args.out}.`);
	}
	process.exit(0);
}
const done = runs.filter(r => !r.error);
const summary = { ranAt: new Date().toISOString(), model: args.model, reviews: runs.length, requestsPerReview: mean(done.map(r => r.requests)), tokensInPerReview: mean(done.map(r => r.tokensIn)), tokensOutPerReview: mean(done.map(r => r.tokensOut)), runs };
console.log(`\n${done.length} of ${runs.length} reviews ended; ${summary.requestsPerReview ?? '-'} requests, ${summary.tokensInPerReview ?? '-'} tokens in and ${summary.tokensOutPerReview ?? '-'} out per review.`);
if (args.out) {
	writeFileSync(path.resolve(args.out), `${JSON.stringify(summary, null, '\t')}\n`);
	console.log(`Written to ${args.out}.`);
}
process.exit(0);
