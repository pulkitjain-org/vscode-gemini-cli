/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { checkExpression, environmentGuard, isPlainCondition, isPlainPath, joinCondition, languageOf, readsWholeEnvironment } from '../../../src/acp/debug/expressions';

describe('expressions', () => {
	it('knows a plain path per language', () => {
		expect({
			js: ['cart.total', 'a?.b', 'a["k"]', 'items[0].price', 'a?.[0]', '$el.value', 'this.state'].map(e => isPlainPath(e, 'javascript')),
			jsNot: ['items.map(i => i.price)', 'a + b', 'a = 1', '`${a}`', 'a[b]', 'deleteAll()', '', 'a.b.'].map(e => isPlainPath(e, 'javascript')),
			python: ['order.total', 'items[0]', 'd["k"]', `d['k']`, 'self.cart'].map(e => isPlainPath(e, 'python')),
			pythonNot: ['a?.b', 'len(items)', '$x', 'a.b()'].map(e => isPlainPath(e, 'python')),
			go: ['req.URL.Path', 'items[0]', 'm["k"]'].map(e => isPlainPath(e, 'go')),
			goNot: ['a?.b', '*p', 'f()'].map(e => isPlainPath(e, 'go')),
			java: ['this.cart.total', 'items[0]'].map(e => isPlainPath(e, 'java')),
			javaNot: ['m["k"]', 'a?.b', 'get()'].map(e => isPlainPath(e, 'java')),
		}).toEqual({
			js: [true, true, true, true, true, true, true],
			jsNot: [false, false, false, false, false, false, false, false],
			python: [true, true, true, true, true],
			pythonNot: [false, false, false, false],
			go: [true, true, true],
			goNot: [false, false, false],
			java: [true, true],
			javaNot: [false, false, false],
		});
	});

	it('asks for anything else, with why, and treats the environment specially', () => {
		expect([
			checkExpression('cart.total', 'typescript'),
			checkExpression('items.map(i => i.price).join(",")', 'typescript'),
			checkExpression('a = 1', 'javascript'),
			checkExpression('`${a}`', 'javascript'),
			checkExpression('fetch(url)', 'javascript'),
			checkExpression('a + 1', 'javascript'),
			checkExpression('process.env.PORT', 'javascript'),
			checkExpression('process.env["PORT"]', 'javascript'),
			checkExpression('process.env', 'javascript'),
			checkExpression('os.environ', 'python'),
			checkExpression('os.environ["PORT"]', 'python'),
			checkExpression('System.getenv("PORT")', 'java'),
			checkExpression('  ', 'go'),
		]).toEqual([
			{ kind: 'plain' },
			{ kind: 'asks', why: 'It defines a function.' },
			{ kind: 'asks', why: 'It assigns.' },
			{ kind: 'asks', why: 'It is a template string.' },
			{ kind: 'asks', why: 'It calls something.' },
			{ kind: 'asks', why: 'It is not a plain property path (a.b[0].c).' },
			{ kind: 'asks', why: 'process.env holds the program\'s environment, which can include credentials.' },
			{ kind: 'asks', why: 'process.env holds the program\'s environment, which can include credentials.' },
			{ kind: 'refused', why: 'The whole environment is never shown: name the one variable you need, such as process.env.PORT.' },
			{ kind: 'refused', why: 'The whole environment is never shown: name the one variable you need, such as process.env.PORT.' },
			{ kind: 'asks', why: 'os.environ holds the program\'s environment, which can include credentials.' },
			{ kind: 'refused', why: 'The whole environment is never shown: name the one variable you need, such as process.env.PORT.' },
			{ kind: 'refused', why: 'The expression is empty.' },
		]);
	});

	it('refuses the whole environment wherever the expression reaches it', () => {
		const kinds = (language: Parameters<typeof checkExpression>[1], expressions: string[]) => expressions.map(e => checkExpression(e, language).kind);
		expect({
			js: kinds('javascript', [
				'globalThis.process.env', 'global.process.env', 'globalThis["process"]["env"]', 'process?.env', 'process["env"]', 'process\n\t.env', 'process /* x */ .env',
				'process // x\n.env', 'require("process").env', '(await import("node:process")).env', '{...process.env}', '[...Object.entries(process.env)]',
				'JSON.stringify(process.env)', 'Object.keys(process.env)', 'Object.assign({}, process.env)', 'for (const k in process.env) k', 'n > 1 && process.env',
				'process.env[Object.keys(process.env)[0]]', '"//" + JSON.stringify(process.env)', 'process.env.toString()', 'process.env()', 'a.b(process.env).c',
				'import.meta.env', 'Object.values(import.meta.env)', 'Deno.env', 'Deno.env.toObject()', 'globalThis.Deno.env.toObject()',
			]),
			python: kinds('python', [
				'os.environ', 'environ', 'os . environ', 'sys.modules["os"].environ', '__import__("os").environ', 'importlib.import_module("os").environ', 'dict(os.environ)',
				'os.environ.copy()', 'os.environ.items()', 'list(os.environ.keys())', '{**os.environ}', '[k for k in os.environ]', 'os.environ._data', 'os.environb',
				'getattr(os, "environ")', 'os.environ # ["PORT"]', 'os \\\n.environ',
			]),
			go: kinds('go', ['os.Environ()', 'os.Environ', 'len(os.Environ())', 'os.Environ()[0]', 'syscall.Environ()', 'strings.Join(os.Environ(), ",")']),
			java: kinds('java', ['System.getenv()', 'System.getenv', 'java.lang.System.getenv()', 'System.getenv().get("PORT")', 'System.getenv().toString()', 'System . getenv ()']),
		}).toEqual({
			js: Array.from({ length: 27 }, () => 'refused'),
			python: Array.from({ length: 17 }, () => 'refused'),
			go: Array.from({ length: 6 }, () => 'refused'),
			java: Array.from({ length: 6 }, () => 'refused'),
		});
		expect([
			readsWholeEnvironment('sys.modules["os"].environ'), readsWholeEnvironment('globalThis.process.env'), readsWholeEnvironment('System.getenv()'), readsWholeEnvironment('os.Environ()'),
			readsWholeEnvironment('process.env.PORT'), readsWholeEnvironment('cart.total'), readsWholeEnvironment('os.environ', 'javascript'),
		]).toEqual([true, true, true, true, false, false, false]);
	});

	it('still asks for one named variable of the environment, and leaves names that only look like it alone', () => {
		const processEnv = { kind: 'asks', why: 'process.env holds the program\'s environment, which can include credentials.' };
		const osEnviron = { kind: 'asks', why: 'os.environ holds the program\'s environment, which can include credentials.' };
		expect([
			checkExpression('process.env.PORT', 'typescript'),
			checkExpression('process.env?.["PORT"]', 'typescript'),
			checkExpression('process.env[name]', 'javascript'),
			checkExpression('globalThis.process.env.PORT', 'javascript'),
			checkExpression('process.env.PATH.split(":")', 'javascript'),
			checkExpression('process.env.PORT === "80" && n > 1', 'javascript'),
			checkExpression('Number(process.env.PORT) + 1', 'javascript'),
			checkExpression('import.meta.env.MODE', 'typescript'),
			checkExpression('Deno.env.get("PORT")', 'typescript'),
			checkExpression('os.environ.get("PORT")', 'python'),
			checkExpression('__import__("os").environ["PORT"]', 'python'),
			checkExpression('environ["PORT"]', 'python'),
		]).toEqual([
			processEnv, processEnv, processEnv, processEnv, processEnv, processEnv, processEnv,
			{ kind: 'asks', why: 'import.meta.env holds the program\'s environment, which can include credentials.' },
			{ kind: 'asks', why: 'Deno.env holds the program\'s environment, which can include credentials.' },
			osEnviron, osEnviron, osEnviron,
		]);
		expect({
			js: ['config.env', 'this.env', 'subprocess.env', 'process.environment', 'process.envs', 'process.argv', 'environ', 'os.environ'].map(e => checkExpression(e, 'javascript').kind),
			python: ['environment', 'self.environment.name', 'os.path', 'process.env'].map(e => checkExpression(e, 'python').kind),
			go: ['cfg.Environment', 'os.Args'].map(e => checkExpression(e, 'go').kind),
			java: ['this.env', 'config.getenvName'].map(e => checkExpression(e, 'java').kind),
			conditions: ['process.env.PORT === "80"', 'globalThis.process.env === x', 'a.process.env > 1'].map(c => isPlainCondition(c, 'javascript')),
		}).toEqual({
			js: ['plain', 'plain', 'plain', 'plain', 'plain', 'plain', 'plain', 'plain'],
			python: ['plain', 'plain', 'plain', 'plain'],
			go: ['plain', 'plain'],
			java: ['plain', 'plain'],
			conditions: [true, false, false],
		});
	});

	it('accepts a condition that only compares plain paths and literals, joined by the language\'s and', () => {
		expect({
			js: ['n > 1', 'cart.items.length === 2 && user.id !== "x"', 'a == null', '(a > 1) && (b < 2)'].map(c => isPlainCondition(c, 'javascript')),
			jsNot: ['n', 'f() > 1', 'a > 1 || b', 'a > 1 and b', 'process.env > 1', 'a = 1'].map(c => isPlainCondition(c, 'javascript')),
			python: ['n > 1 and x is None', 'order.total >= 10'].map(c => isPlainCondition(c, 'python')),
			pythonNot: ['n > 1 && x', 'len(x) > 1'].map(c => isPlainCondition(c, 'python')),
		}).toEqual({
			js: [true, true, true, true],
			jsNot: [false, false, false, false, false, false],
			python: [true, true],
			pythonNot: [false, false],
		});
	});

	it('joins the environment guard with the agent\'s condition in the language\'s syntax', () => {
		expect({
			node: joinCondition('javascript', environmentGuard('javascript', 'gc7f3a'), 'n > 1'),
			python: joinCondition('python', environmentGuard('python', 'gc7f3a'), 'n > 1'),
			guardOnly: joinCondition('typescript', environmentGuard('typescript', 'gc7f3a'), ''),
			conditionOnly: joinCondition('go', environmentGuard('go', 'gc7f3a'), 'n > 1'),
			none: joinCondition('java', undefined, undefined),
			languages: ['a.ts', 'b.tsx', 'c.mjs', 'd.py', 'e.go', 'f.java', 'g.vue', 'h.rb'].map(languageOf),
		}).toEqual({
			node: '(process.env.GEMINI_DEBUG === "gc7f3a") && (n > 1)',
			python: '(__import__("os").environ.get("GEMINI_DEBUG") == "gc7f3a") and (n > 1)',
			guardOnly: 'process.env.GEMINI_DEBUG === "gc7f3a"',
			conditionOnly: 'n > 1',
			none: undefined,
			languages: ['typescript', 'typescript', 'javascript', 'python', 'go', 'java', 'javascript', undefined],
		});
	});
});
