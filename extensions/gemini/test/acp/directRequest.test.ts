/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliBundleCache, cliEnvProject, detectAuth, DirectClient, DirectRequestError, parseQuota, readCliBundle, readEvents, refusalDetails, type StoredCliBundle } from '../../src/acp/directRequest';

let home: string;

beforeEach(async () => {
	home = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-'));
	await fs.mkdir(path.join(home, '.gemini'));
});

afterEach(() => fs.rm(home, { recursive: true, force: true }));

const writeGemini = (name: string, value: unknown) => fs.writeFile(path.join(home, '.gemini', name), JSON.stringify(value));

interface Call { readonly url: string; readonly init: RequestInit }

/** A fetch that answers each URL ending with a key of `answers`, and records the calls. */
function fakeFetch(answers: Record<string, () => Response>): { fetch: typeof fetch; calls: Call[] } {
	const calls: Call[] = [];
	const fetchFn = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		const key = Object.keys(answers).find(k => url.endsWith(k));
		if (!key) {
			throw new Error(`unexpected ${url}`);
		}
		return answers[key]();
	}) as unknown as typeof fetch;
	return { fetch: fetchFn, calls };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const answer = (text: string) => ({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text }] }, finishReason: 'STOP' }] });
const request = { model: 'gemini-2.5-flash', system: 'sys', prompt: 'hi' };

describe('detectAuth', () => {
	it('follows the CLI settings, then the environment', async () => {
		const env = { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' };
		expect(await detectAuth(env)).toEqual({ kind: 'apiKey', apiKey: 'k' });
		await writeGemini('settings.json', { security: { auth: { selectedType: 'oauth-personal' } } });
		expect(await detectAuth(env)).toEqual({ kind: 'google', credsFile: path.join(home, '.gemini', 'oauth_creds.json') });
		await writeGemini('settings.json', { selectedAuthType: 'vertex-ai' });
		expect(await detectAuth(env)).toEqual({ kind: 'unsupported', reason: 'vertex' });
	});
});

describe('DirectClient', () => {
	it('calls the Gemini API with an API key and skips thinking on Flash', async () => {
		const { fetch, calls } = fakeFetch({ '/v1beta/models/gemini-2.5-flash:generateContent': () => json(answer('done')) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k', GOOGLE_GEMINI_BASE_URL: 'http://fake' }, fetch });
		expect(await client.generate(request)).toBe('done');
		expect(calls[0].url).toBe('http://fake/v1beta/models/gemini-2.5-flash:generateContent');
		expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('k');
		expect(JSON.parse(calls[0].init.body as string).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
	});

	it('asks Gemini 3 Flash models for little thinking', async () => {
		const { fetch, calls } = fakeFetch({ ':generateContent': () => json(answer('done')) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' }, fetch });
		await client.generate({ ...request, model: 'gemini-3.8-flash' });
		await client.generate({ ...request, model: 'gemini-2.5-pro' });
		expect(JSON.parse(calls[0].init.body as string).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
		expect(JSON.parse(calls[1].init.body as string).generationConfig.thinkingConfig).toBeUndefined();
	});

	it('calls Code Assist with the saved sign-in, asking for the project once', async () => {
		await writeGemini('oauth_creds.json', { access_token: 'tok', refresh_token: 'r', expiry_date: Date.now() + 3_600_000 });
		const { fetch, calls } = fakeFetch({
			':loadCodeAssist': () => json({ cloudaicompanionProject: 'proj-1' }),
			':generateContent': () => json({ response: answer('edited') }),
		});
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake' }, fetch });
		expect(await client.generate(request)).toBe('edited');
		expect(await client.generate(request)).toBe('edited');
		expect(calls.map(c => c.url)).toEqual(['http://fake/v1internal:loadCodeAssist', 'http://fake/v1internal:generateContent', 'http://fake/v1internal:generateContent']);
		expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer tok');
		expect(JSON.parse(calls[1].init.body as string)).toMatchObject({ model: 'gemini-2.5-flash', project: 'proj-1' });
	});

	it('sends what the CLI sends with each request: its User-Agent, a prompt id and a session id', async () => {
		await writeGemini('oauth_creds.json', { access_token: 'tok', expiry_date: Date.now() + 3_600_000 });
		const { fetch, calls } = fakeFetch({ ':generateContent': () => json({ response: answer('x') }) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake' }, fetch, projectId: () => 'p', cliVersion: async () => '0.62.0' });
		await client.generate({ ...request, model: 'gemini-3.8-flash' });
		await client.generate(request);
		const [first, second] = calls.map(c => JSON.parse(c.init.body as string));
		expect((calls[0].init.headers as Record<string, string>)['user-agent']).toBe(`GeminiCLI-geminicode/0.62.0/gemini-3.8-flash (${process.platform}; ${process.arch}; acp)`);
		expect(first.user_prompt_id).toBe(`${first.request.session_id}########1`);
		expect(second.user_prompt_id).toBe(`${first.request.session_id}########2`);
		expect(second.request.session_id).toBe(first.request.session_id);
	});

	it('uses the configured project', async () => {
		await writeGemini('oauth_creds.json', { access_token: 'tok', expiry_date: Date.now() + 3_600_000 });
		const { fetch, calls } = fakeFetch({ ':generateContent': () => json({ response: answer('x') }) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake' }, fetch, projectId: () => 'mine' });
		await client.generate(request);
		expect(calls).toHaveLength(1);
		expect(JSON.parse(calls[0].init.body as string).project).toBe('mine');
	});

	it('refreshes an expired sign-in in memory with the CLI client', async () => {
		const creds = { access_token: 'old', refresh_token: 'r', expiry_date: Date.now() - 1000 };
		await writeGemini('oauth_creds.json', creds);
		const { fetch, calls } = fakeFetch({
			'/token': () => json({ access_token: 'new', expires_in: 3600 }),
			':generateContent': () => json({ response: answer('x') }),
		});
		const client = new DirectClient({
			env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake', GEMINI_OAUTH_TOKEN_URL: 'http://fake/token' },
			fetch, projectId: () => 'p', oauthClient: async () => ({ id: 'id', secret: 's' }),
		});
		await client.generate(request);
		expect(new URLSearchParams(calls[0].init.body as string).get('refresh_token')).toBe('r');
		expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer new');
		// The CLI's file is left alone.
		expect(JSON.parse(await fs.readFile(path.join(home, '.gemini', 'oauth_creds.json'), 'utf8'))).toEqual(creds);
	});

	it('says what failed', async () => {
		const env = { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' };
		const fails = async (response: () => Response) => {
			const client = new DirectClient({ env, fetch: fakeFetch({ ':generateContent': response }).fetch });
			return client.generate(request).catch((err: DirectRequestError) => ({ kind: err.kind, message: err.message, status: err.status }));
		};
		expect(await fails(() => json({ error: { message: 'bad key' } }, 403))).toEqual({ kind: 'auth', message: 'Gemini answered 403: bad key', status: 403 });
		expect(await fails(() => json({}, 404))).toMatchObject({ kind: 'other', status: 404 });
		expect(await fails(() => json({}, 429))).toMatchObject({ kind: 'quota' });
		expect(await fails(() => { throw new Error('offline'); })).toMatchObject({ kind: 'network' });
		expect(await new DirectClient({ env: { GEMINI_CLI_HOME: home } }).generate(request).catch((err: DirectRequestError) => err.kind)).toBe('auth');
	});

	it('keeps why a request was refused and when to try again', async () => {
		const env = { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' };
		const error = {
			code: 429, message: 'You have exhausted your capacity on this model.', details: [
				{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'MODEL_CAPACITY_EXHAUSTED', domain: 'cloudcode-pa.googleapis.com' },
				{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '1.5s' },
			],
		};
		const client = new DirectClient({ env, fetch: fakeFetch({ ':generateContent': () => json({ error }, 429) }).fetch });
		const err = await client.generate(request).catch((e: DirectRequestError) => e);
		expect(err).toBeInstanceOf(DirectRequestError);
		expect((err as DirectRequestError).details).toEqual({ reason: 'MODEL_CAPACITY_EXHAUSTED', retryDelayMs: 1500 });
	});
});

describe('refusalDetails', () => {
	it('reads the quota that ran out', () => {
		const error = { details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProject' }] }] };
		expect(refusalDetails(error, '')).toEqual({ quotaId: 'GenerateRequestsPerMinutePerProject' });
	});

	it('takes the delay from the message when there are no details', () => {
		expect(refusalDetails(undefined, 'You have exhausted your capacity on this model. Your quota will reset after 55s.')).toEqual({ retryDelayMs: 55_000 });
		expect(refusalDetails({ details: [] }, 'Please retry in 200ms.')).toEqual({ retryDelayMs: 200 });
		expect(refusalDetails(null, 'Too many requests')).toEqual({});
	});
});

describe('quota', () => {
	it('reads the quota with the saved sign-in and project', async () => {
		await writeGemini('oauth_creds.json', { access_token: 'tok', expiry_date: Date.now() + 3_600_000 });
		const { fetch, calls } = fakeFetch({
			':retrieveUserQuota': () => json({ buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.25, resetTime: '2026-10-05T00:00:00Z' }] }),
		});
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake' }, fetch, projectId: () => 'p' });
		expect(await client.quota()).toEqual([{ model: 'gemini-2.5-pro', used: 0.75, resetTime: '2026-10-05T00:00:00Z' }]);
		expect(JSON.parse(calls[0].init.body as string)).toEqual({ project: 'p' });
	});

	it('has none with an API key', async () => {
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' }, fetch: fakeFetch({}).fetch });
		expect(await client.quota()).toBeUndefined();
	});

	it('keeps the most used bucket per model, most used first, and skips odd ones', () => {
		expect(parseQuota({
			buckets: [
				{ modelId: 'flash', remainingFraction: 0.9 },
				{ modelId: 'pro', remainingFraction: 0.5 },
				{ modelId: 'flash', remainingFraction: 0.6, tokenType: 'OUTPUT' },
				{ modelId: 'odd' },
				null,
			],
		})).toEqual([{ model: 'pro', used: 0.5 }, { model: 'flash', used: 0.4 }]);
		expect(parseQuota(undefined)).toEqual([]);
	});
});

describe('readCliBundle', () => {
	it('reads the OAuth client and Flash models from the CLI bundle next to its entry', async () => {
		const bundle = path.join(home, 'bundle');
		await fs.mkdir(bundle);
		await fs.writeFile(path.join(bundle, 'gemini.js'), 'import "./chunk-A.js";');
		await fs.writeFile(path.join(bundle, 'other.js'), 'var LATEST_GEMINI_FLASH_MODEL = "wrong";');
		await fs.writeFile(path.join(bundle, 'chunk-A.js'), [
			'var BASE_GEMINI_FLASH_MODEL = "gemini-3.5-flash";',
			'var LATEST_GEMINI_FLASH_MODEL = "gemini-3.8-flash";',
			'var LEGACY_CCPA_FLASH_MODEL = "gemini-3-flash";',
			'var OAUTH_CLIENT_ID = "123-abc.apps.googleusercontent.com";',
			'var OAUTH_CLIENT_SECRET = "test-secret";',
		].join('\n'));
		await fs.writeFile(path.join(home, 'package.json'), JSON.stringify({ name: '@google/gemini-cli', version: '0.62.0' }));
		const link = path.join(home, 'gemini');
		await fs.symlink(path.join(bundle, 'gemini.js'), link);
		expect(await readCliBundle(link)).toEqual({
			oauthClient: { id: '123-abc.apps.googleusercontent.com', secret: 'test-secret' },
			latestFlash: 'gemini-3.8-flash',
			baseFlash: 'gemini-3.5-flash',
			codeAssistFlash: 'gemini-3-flash',
			version: '0.62.0',
		});
	});
});

describe('CliBundleCache', () => {
	it('reads a CLI\'s bundle once, across launches too, and again when the CLI changed', async () => {
		const entry = path.join(home, 'gemini.js');
		await fs.writeFile(entry, '// 1');
		let stored: StoredCliBundle | undefined;
		const store = { get: () => stored, set: (value: StoredCliBundle) => void (stored = value) };
		const reads: string[] = [];
		const read = async (file: string) => {
			reads.push(await fs.readFile(file, 'utf8'));
			return { oauthClient: { id: 'id', secret: 'public' }, latestFlash: `flash-${reads.length}` };
		};
		const cache = new CliBundleCache(store, read);
		const first = [await cache.get(entry), await cache.get(entry)].map(info => info.latestFlash);
		// The next launch: nothing in memory, the kept values answer.
		const next = (await new CliBundleCache(store, read).get(entry)).latestFlash;
		await fs.writeFile(entry, '// 2, a longer file');
		const updated = (await cache.get(entry)).latestFlash;
		expect({ first, next, updated, reads }).toEqual({ first: ['flash-1', 'flash-1'], next: 'flash-1', updated: 'flash-2', reads: ['// 1', '// 2, a longer file'] });
	});

	it('does not keep a reading that found nothing, or one that failed', async () => {
		const entry = path.join(home, 'gemini.js');
		await fs.writeFile(entry, '');
		let stored: StoredCliBundle | undefined;
		let calls = 0;
		const cache = new CliBundleCache({ get: () => stored, set: value => void (stored = value) }, async () => {
			if (++calls === 1) {
				throw new Error('busy');
			}
			return {};
		});
		const failed = await cache.get(entry).then(() => 'read', () => 'failed');
		await cache.get(entry);
		await new CliBundleCache({ get: () => stored, set: value => void (stored = value) }, async () => ({ version: `${++calls}` })).get(entry);
		expect({ failed, calls, stored }).toEqual({ failed: 'failed', calls: 3, stored: undefined });
	});
});

describe('cliEnvProject', () => {
	it('reads the project from the .env file the CLI would load', async () => {
		const repo = path.join(home, 'code', 'app');
		await fs.mkdir(path.join(repo, 'src'), { recursive: true });
		expect(await cliEnvProject(path.join(repo, 'src'), home)).toBeUndefined();
		await fs.writeFile(path.join(home, '.gemini', '.env'), 'GOOGLE_CLOUD_PROJECT="home-proj"\n');
		expect(await cliEnvProject(path.join(repo, 'src'), home)).toBe('home-proj');
		await fs.writeFile(path.join(repo, '.env'), '# app\nexport GOOGLE_CLOUD_PROJECT=app-proj\n');
		expect(await cliEnvProject(path.join(repo, 'src'), home)).toBe('app-proj');
		// Only the first file found counts, even without a project in it.
		await fs.writeFile(path.join(repo, 'src', '.env'), 'OTHER=1\n');
		expect(await cliEnvProject(path.join(repo, 'src'), home)).toBeUndefined();
	});
});

/** A server-sent events answer that arrives in the given pieces, split anywhere. */
function sse(...pieces: string[]): Response {
	const encoder = new TextEncoder();
	return new Response(new ReadableStream({
		start(controller) {
			pieces.forEach(piece => controller.enqueue(encoder.encode(piece)));
			controller.close();
		},
	}));
}

const event = (value: unknown) => `data: ${JSON.stringify(value)}\r\n\r\n`;

describe('streaming', () => {
	it('streams with an API key, reporting the text so far', async () => {
		const first = event(answer('Hel'));
		const { fetch, calls } = fakeFetch({ ':streamGenerateContent?alt=sse': () => sse(first.slice(0, 20), first.slice(20), event(answer('lo'))) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k', GOOGLE_GEMINI_BASE_URL: 'http://fake' }, fetch });
		const seen: string[] = [];
		expect(await client.generate({ ...request, onText: text => seen.push(text) })).toBe('Hello');
		expect(seen).toEqual(['Hel', 'Hello']);
		expect(calls[0].url).toBe('http://fake/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
	});

	it('unwraps Code Assist events', async () => {
		await writeGemini('oauth_creds.json', { access_token: 'tok', expiry_date: Date.now() + 3_600_000 });
		const { fetch, calls } = fakeFetch({ ':streamGenerateContent?alt=sse': () => sse(event({ response: answer('a') }), event({ response: answer('b') })) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, CODE_ASSIST_ENDPOINT: 'http://fake' }, fetch, projectId: () => 'p' });
		const seen: string[] = [];
		expect(await client.generate({ ...request, onText: text => seen.push(text) })).toBe('ab');
		expect(seen).toEqual(['a', 'ab']);
		expect(calls[0].url).toBe('http://fake/v1internal:streamGenerateContent?alt=sse');
	});

	it('fails a stream the server refuses like a plain request', async () => {
		const { fetch } = fakeFetch({ ':streamGenerateContent?alt=sse': () => json({ error: { code: 403, message: 'no' } }, 403) });
		const client = new DirectClient({ env: { GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'k' }, fetch });
		await expect(client.generate({ ...request, onText: () => undefined })).rejects.toBeInstanceOf(DirectRequestError);
	});
});

describe('readEvents', () => {
	it('joins multi-line data and skips other fields', () => {
		const seen: string[] = [];
		readEvents('event: x\ndata: {"a":\ndata: 1}\n\n: comment\n\ndata:2\n\n', data => seen.push(data));
		expect(seen).toEqual(['{"a":\n1}', '2']);
	});
});
