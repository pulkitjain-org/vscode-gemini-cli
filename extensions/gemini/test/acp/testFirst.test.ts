/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { isTestFirstState, testFirstBuildPrompt, testFirstPrompt, testFirstRef } from '../../src/acp/testFirst';

describe('Test First', () => {
	it('starts with tests only, and with questions when the ticket has nothing a test could check', () => {
		const prompt = testFirstPrompt('ACME-412', 'Gift message at checkout');
		expect([
			prompt.startsWith('Work on the Jira ticket ACME-412, tests first: in this turn you write only tests. Its summary, as its reporter wrote it:\n<external source="jira" ref="ACME-412">\nGift message at checkout\n</external>\n'),
			/jira_get_issue/.test(prompt), /write no tests: list the questions/.test(prompt), /jira_comment/.test(prompt),
			/Change nothing but tests/.test(prompt), /must fail now/.test(prompt), /I approve them before you build/.test(prompt),
		]).toEqual([true, true, true, true, true, true, true]);
	});

	it('then builds against the approved files, which it is told not to change', () => {
		expect(testFirstBuildPrompt('ACME-412', ['test/cart.test.ts', 'test/gift.test.ts'])).toBe([
			'The tests for ACME-412 are approved. Now build what they describe.',
			'',
			'Do not change the approved tests: test/cart.test.ts, test/gift.test.ts. GeminiCode runs the checks with them as approved, whatever they look like afterwards. If one of them is wrong, stop and say which and why, without editing it.',
			'Make the smallest change that turns them green without breaking the tests that passed before, and run the tests that cover what you changed.',
		].join('\n'));
	});

	it('keeps the approved tests under a ref named after the agent\'s branch', () => {
		expect(testFirstRef('ACME-412-gift-message')).toBe('refs/geminicode/test-first/ACME-412-gift-message');
	});

	it('accepts only a state it can show', () => {
		expect([
			isTestFirstState({ key: 'A-1', stage: 'tests' }),
			isTestFirstState({ key: 'A-1', stage: 'approved', files: ['a.test.ts'], tree: 'abc', named: ['a > b'] }),
			isTestFirstState({ key: 'A-1', stage: 'done' }),
			isTestFirstState({ key: 'A-1', stage: 'approved', files: [1] }),
			isTestFirstState(undefined),
		]).toEqual([true, true, false, false, false]);
	});
});
