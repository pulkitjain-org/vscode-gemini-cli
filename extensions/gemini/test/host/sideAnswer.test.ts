/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// How a side question is answered (src/host/chat/sideAnswer.ts), with a
// stand-in for the quick request: the conversation and the earlier side
// questions go with it, the answer streams, a failure says why, and a
// stopped question has no answer at all.

import { beforeAll, describe, expect, it } from 'vitest';
import type { SideAnswer, SideAsk } from '../../src/host/chat/sideAnswer';
import { hostExport } from '../webview/pages';

let sideAnswer: (ask: SideAsk) => Promise<SideAnswer>;

beforeAll(async () => {
	sideAnswer = await hostExport('src/host/chat/sideAnswer.ts', 'sideAnswer');
});

function ask(enhancerAsk: SideAsk['enhancer']['ask'], extra: Partial<SideAsk> = {}): { readonly ask: SideAsk; readonly texts: string[] } {
	const texts: string[] = [];
	return {
		texts,
		ask: {
			enhancer: { ask: enhancerAsk },
			items: [{ kind: 'user', id: 'u1', text: 'Add retry to the upload client' }] as unknown as SideAsk['items'],
			busy: true,
			question: 'Why backoff?',
			earlier: [{ question: 'What changed?', answer: 'upload.ts' }],
			signal: new AbortController().signal,
			onText: text => texts.push(text),
			...extra,
		},
	};
}

describe('a side question\'s answer', () => {
	it('comes from the conversation and the earlier side questions, streamed', async () => {
		let prompt = '';
		const { ask: input, texts } = ask(async (_system, text, _signal, onText) => {
			prompt = text;
			onText?.('Because');
			return 'Because the server limits bursts.';
		});
		const result = await sideAnswer(input);
		expect({
			result, texts,
			conversation: prompt.includes('Developer: Add retry to the upload client'),
			working: prompt.includes('status="the agent is still working"'),
			earlier: prompt.includes('Q: What changed?\nA: upload.ts'),
			question: prompt.endsWith('Side question: Why backoff?'),
		}).toEqual({ result: { answer: 'Because the server limits bursts.' }, texts: ['Because'], conversation: true, working: true, earlier: true, question: true });
	});

	it('says why there is none', async () => {
		const { ask: input } = ask(async () => {
			throw new Error('the request timed out');
		});
		expect(await sideAnswer(input)).toEqual({ error: 'Couldn\'t answer: the request timed out' });
	});

	it('is nothing once the question is stopped, whether the request then ends or fails', async () => {
		const results: SideAnswer[] = [];
		for (const fails of [false, true]) {
			const stopper = new AbortController();
			const { ask: input, texts } = ask(async (_system, _prompt, _signal, onText) => {
				stopper.abort();
				onText?.('late');
				if (fails) {
					throw new Error('aborted');
				}
				return 'late answer';
			}, { signal: stopper.signal });
			results.push(await sideAnswer(input), texts as unknown as SideAnswer);
		}
		expect(results).toEqual([undefined, [], undefined, []]);
	});

	it('reads the code only where workers can: without them the conversation answers', async () => {
		const { ask: input } = ask(async () => 'From the chat.', { readCode: true });
		expect(await sideAnswer(input)).toEqual({ answer: 'From the chat.' });
	});
});
