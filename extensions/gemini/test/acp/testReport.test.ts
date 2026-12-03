/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { maxNames, parseJUnit, summarizeTests } from '../../src/acp/testReport';

// As Vitest and Jest write it: the suite names the file, a case its describe block.
const vitest = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="4" failures="1">
	<testsuite name="test/cart.test.ts" tests="3" failures="1">
		<testcase classname="test/cart.test.ts" name="cart &gt; adds a gift message" time="0.01">
			<failure message="expected &quot;&quot; to be 'hello'" type="AssertionError">at test/cart.test.ts:12</failure>
		</testcase>
		<testcase classname="test/cart.test.ts" name="cart &gt; keeps the total" time="0.002"/>
		<testcase classname="test/cart.test.ts" name="cart &gt; later">
			<skipped/>
		</testcase>
	</testsuite>
	<testsuite name="test/price.test.ts" tests="1">
		<testcase classname="test/price.test.ts" name="price rounds" time="0.001"></testcase>
	</testsuite>
</testsuites>`;

// As pytest and Maven write it: a class, and the file on the case or nowhere.
const pytest = `<testsuite name="pytest" errors="1" tests="2">
	<testcase classname="tests.test_cart.TestCart" name="test_gift" file="tests/test_cart.py" line="4"><error message="boom">Traceback</error></testcase>
	<testcase classname='com.acme.CartTest' name='total'/>
</testsuite>`;

describe('reading a JUnit report', () => {
	it('names each case with its group, its file and how it ended', () => {
		expect([parseJUnit(vitest), parseJUnit(pytest)]).toEqual([
			[
				{ name: 'test/cart.test.ts > cart > adds a gift message', file: 'test/cart.test.ts', status: 'failed' },
				{ name: 'test/cart.test.ts > cart > keeps the total', file: 'test/cart.test.ts', status: 'passed' },
				{ name: 'test/cart.test.ts > cart > later', file: 'test/cart.test.ts', status: 'skipped' },
				{ name: 'test/price.test.ts > price rounds', file: 'test/price.test.ts', status: 'passed' },
			],
			[
				{ name: 'tests.test_cart.TestCart > test_gift', file: 'tests/test_cart.py', status: 'failed' },
				{ name: 'com.acme.CartTest > total', status: 'passed' },
			],
		]);
	});

	it('reads nothing from what is no report', () => {
		expect([parseJUnit(''), parseJUnit('<html><body>502</body></html>'), parseJUnit('<testsuite><testcase/></testsuite>')]).toEqual([[], [], []]);
	});
});

describe('what a report says', () => {
	const cases = parseJUnit(vitest);

	it('counts, and names the failures', () => {
		expect(summarizeTests(cases)).toEqual({ passed: 2, skipped: 1, failed: ['test/cart.test.ts > cart > adds a gift message'], failedCount: 1 });
	});

	it('lists the tests of the new files that pass before anything is built, whatever folder the report names them from', () => {
		expect([
			summarizeTests(cases, { newFiles: ['test/cart.test.ts'] }).alreadyPass,
			summarizeTests(cases, { newFiles: ['packages/shop/test/price.test.ts'] }).alreadyPass,
			summarizeTests(cases, { newFiles: ['test/other.test.ts'] }).alreadyPass,
		]).toEqual([['test/cart.test.ts > cart > keeps the total'], ['test/price.test.ts > price rounds'], []]);
	});

	it('says where each approved test stands: passing, failing, or not in the report', () => {
		const named = ['test/cart.test.ts > cart > adds a gift message', 'test/price.test.ts > price rounds', 'test/cart.test.ts > cart > later', 'test/gone.test.ts > removed'];
		expect(summarizeTests(cases, { named }).named).toEqual({
			passed: 1, failed: ['test/cart.test.ts > cart > adds a gift message'], missing: ['test/cart.test.ts > cart > later', 'test/gone.test.ts > removed'],
		});
	});

	it('keeps a suite\'s failures to a list that can be read', () => {
		const many = Array.from({ length: maxNames + 20 }, (_each, i) => ({ name: `t${i}`, status: 'failed' as const }));
		const summary = summarizeTests(many);
		expect([summary.failed.length, summary.failedCount]).toEqual([maxNames, maxNames + 20]);
	});
});
