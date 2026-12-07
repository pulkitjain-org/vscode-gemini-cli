/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { IgnoreRules } from '../../../src/acp/index/ignore';
import { limitMs, medianMs } from '../../timing';

// The regular expression the matcher used to make from a pattern, kept here as
// what the matcher is compared with. Only ever run on the short table below.
function formerPattern(line: string): { pattern: RegExp; negated: boolean; directoryOnly: boolean } | undefined {
	let text = line.replace(/(?<!\\)\s+$/, '');
	if (!text || text.startsWith('#')) {
		return undefined;
	}
	const negated = text.startsWith('!');
	text = negated ? text.slice(1) : text;
	const directoryOnly = text.endsWith('/');
	text = directoryOnly ? text.slice(0, -1) : text;
	const anchored = text.includes('/');
	text = text.replace(/^\//, '');
	if (!text) {
		return undefined;
	}
	const escape = (char: string) => /[.+^${}()|[\]\\/]/.test(char) ? `\\${char}` : char;
	const glob = text.replace(/\*{3,}/g, '**').replace(/(?:\*\*\/)+/g, '**/').replace(/(?:\/\*\*)+$/g, '/**');
	let globstars = 0;
	let out = '';
	for (let i = 0; i < glob.length; i++) {
		const char = glob[i];
		if (char === '*') {
			if (glob[i + 1] === '*' && globstars++ >= 2) {
				out += '[^/]*';
				i++;
			} else if (glob[i + 1] === '*') {
				const slashAfter = glob[i + 2] === '/';
				out += slashAfter ? '(?:.*/)?' : '.*';
				i += slashAfter ? 2 : 1;
			} else {
				out += '[^/]*';
			}
		} else if (char === '?') {
			out += '[^/]';
		} else if (char === '[') {
			const end = glob.indexOf(']', i + 1);
			if (end > i) {
				out += `[${glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
				i = end;
			} else {
				out += '\\[';
			}
		} else if (char === '\\' && i + 1 < glob.length) {
			out += escape(glob[++i]);
		} else {
			out += escape(char);
		}
	}
	let pattern: RegExp;
	try {
		pattern = new RegExp(anchored ? `^${out}$` : `(?:^|/)${out}$`);
	} catch {
		const literal = text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
		pattern = new RegExp(anchored ? `^${literal}$` : `(?:^|/)${literal}$`);
	}
	return { pattern, negated, directoryOnly };
}

function formerIgnores(lines: readonly string[], relative: string): boolean {
	const rules = lines.map(formerPattern).filter(rule => !!rule);
	const matches = (path: string, directory: boolean) => {
		let ignored = false;
		for (const rule of rules) {
			if ((!rule.directoryOnly || directory) && rule.pattern.test(path)) {
				ignored = !rule.negated;
			}
		}
		return ignored;
	};
	const segments = relative.split('/');
	for (let i = 1; i < segments.length; i++) {
		if (matches(segments.slice(0, i).join('/'), true)) {
			return true;
		}
	}
	return matches(relative, false);
}

const patterns = [
	'*.log', '/dist', 'dist', 'tmp/', '/tmp/', 'docs/**/draft-*.md', '!keep.log', '# comment', '', '   ', '/', '!',
	'*', '**', '/**', '**/', '**/x', 'x/**', 'a/**/b', 'a/**/**/b', 'a/**/**', 'a**b', 'a***b', '**/a/**/b/**/c/**/d.ts', 'a**b**c**d**e',
	'?', 'a?c', '?.ts', 'src/?/x.ts', 'a*a*a*b', '*a', 'a*', '*a*', 'src/*.ts', 'src/*/x.ts', 'src/*', '*/x.ts',
	'[abc].ts', '[a-c].ts', '[!a].ts', '[!a-c]x', '[z-a].ts', '[', 'a[', 'a]', '[]', '[!]', '[^a].ts', '[a\\].ts', 'x[a-c]*[!d]',
	'\\#hash', '\\!bang', 'a\\ ', 'a\\  ', 'a  ', 'a\\[b', 'a\\\\b', 'a\\b', 'a\\', 'a.b', 'a+b', '(x)', '*(x', 'a|b', '^a$', '{a}',
	'node_modules', 'node_modules/', '.env*', '.*', '*.min.*', 'build/**/*.map', '**/*.snap', 'x.ts/', 'a/b/c', 'a//b', '/a/b/',
];

const paths = [
	'a.log', 'src/b.log', 'keep.log', 'dist', 'dist/x.js', 'src/dist/x.js', 'tmp', 'tmp/a.txt', 'src/tmp/a.txt', 'tmpfile',
	'docs/draft-1.md', 'docs/a/b/draft-1.md', 'docs/draft.md', 'x', 'a/x', 'x/a', 'a/b', 'a/c/b', 'a/c/d/b', 'ab', 'acb', 'a/cb', 'ac/b', 'axxb',
	'a/b/c/d.ts', 'q/a/r/b/s/c/d.ts', 'abcde', 'a1b2c3d4e', 'a/b/c/d/e', 'a', 'abc', 'a/c', 'b.ts', 'src/a/x.ts', 'src/x.ts', 'src/a/b/x.ts', 'src/a.ts',
	'aaab', 'aaa', 'aab/x', 'a.ts', 'c.ts', 'd.ts', 'dx', 'ax', '[z-a].ts', '[', 'a[', 'a]', '[]', '\\.ts', 'xad', 'xbzzc', 'xb/c',
	'#hash', '!bang', 'a ', 'a  ', 'a\\ ', 'a[b', 'a\\b', 'a\\', 'a.b', 'aXb', 'a+b', 'aab', '(x)', 'a(x', 'a|b', '^a$', '{a}',
	'node_modules', 'node_modules/p/index.js', 'p/node_modules/q.js', '.env', '.env.local', 'config/.envrc', '.git', 'app.min.js', 'x/app.min.css',
	'build/a.map', 'build/x/y/a.map', 'out/a.map', 'a.snap', 't/u/a.snap', 'x.ts', 'x.ts/y', 'a/b/c', 'a/b/c/d', 'z/a/b/c', 'a//b',
];

describe('IgnoreRules matching', () => {
	it('answers as the regular expression it replaced did, for each pattern alone and for all of them together', () => {
		const different: string[] = [];
		for (const pattern of patterns) {
			const rules = new IgnoreRules([pattern]);
			for (const path of paths) {
				if (rules.ignores(path) !== formerIgnores([pattern], path)) {
					different.push(`${pattern} on ${path}`);
				}
			}
		}
		const all = new IgnoreRules(patterns);
		const reversed = new IgnoreRules([...patterns].reverse());
		for (const path of paths) {
			if (all.ignores(path) !== formerIgnores(patterns, path) || reversed.ignores(path) !== formerIgnores([...patterns].reverse(), path)) {
				different.push(`all on ${path}`);
			}
		}
		expect(different).toEqual([]);
	});

	it('keeps `*` and `?` in a segment, lets `**` cross them, and reads classes, slashes, negation and escapes as .gitignore does', () => {
		const ignored = (lines: string[], candidates: string[]) => candidates.filter(path => new IgnoreRules(lines).ignores(path));
		expect({
			star: ignored(['src/*.ts'], ['src/a.ts', 'src/a/b.ts', 'lib/src/a.ts']),
			question: ignored(['a?c'], ['abc', 'a/c', 'x/abc', 'abbc']),
			globstar: ignored(['a/**/b'], ['a/b', 'a/x/b', 'a/x/y/b', 'a/xb', 'z/a/b']),
			leadingGlobstar: ignored(['**/x'], ['x', 'a/x', 'a/b/x', 'ax']),
			trailingGlobstar: ignored(['x/**'], ['x', 'x/a', 'x/a/b', 'y/x/a']),
			classes: ignored(['[a-c].ts', '[!x]1'], ['a.ts', 'c.ts', 'd.ts', 'y1', 'x1']),
			anchored: ignored(['/dist'], ['dist', 'dist/a.js', 'src/dist']),
			anyDepth: ignored(['dist'], ['dist', 'dist/a.js', 'src/dist', 'src/dist/a.js', 'distant']),
			folderOnly: ignored(['tmp/'], ['tmp', 'tmp/a', 'src/tmp/a']),
			negation: ignored(['*.log', '!keep.log', 'logs/', '!logs/keep.log'], ['a.log', 'keep.log', 'logs/keep.log']),
			escapes: ignored(['\\#a', '\\!b', 'c\\ ', 'd\\*', 'e\\?', 'f\\[g'], ['#a', '!b', 'c ', 'c', 'd*', 'dd', 'dx', 'e?', 'ex', 'f[g']),
		}).toEqual({
			star: ['src/a.ts'],
			question: ['abc', 'x/abc'],
			globstar: ['a/b', 'a/x/b', 'a/x/y/b'],
			leadingGlobstar: ['x', 'a/x', 'a/b/x'],
			trailingGlobstar: ['x/a', 'x/a/b'],
			classes: ['a.ts', 'c.ts', 'y1'],
			anchored: ['dist', 'dist/a.js'],
			anyDepth: ['dist', 'dist/a.js', 'src/dist', 'src/dist/a.js'],
			folderOnly: ['tmp/a', 'src/tmp/a'],
			negation: ['a.log', 'logs/keep.log'],
			escapes: ['#a', '!b', 'c ', 'd*', 'e?', 'f[g'],
		});
	});

	it('answers at once for a pattern of many stars on a long name that does not match', () => {
		const eight = new IgnoreRules(['a*a*a*a*a*a*a*a*b']);
		const twelve = new IgnoreRules([`${'a*'.repeat(12)}b`, `${'*a'.repeat(12)}?b`, `**/${'a*'.repeat(12)}b/**/${'[a-c]*'.repeat(12)}d`]);
		const name = 'a'.repeat(60);
		expect([eight.ignores('a'.repeat(40)), eight.ignores(`${'a'.repeat(40)}b`), twelve.ignores(name), twelve.ignores(`${name}b`), twelve.ignores(`x/${name}/${name}`)])
			.toEqual([false, true, false, true, false]);
		expect(medianMs(5, () => {
			eight.ignores('a'.repeat(40));
			twelve.ignores(name);
			twelve.ignores(`x/${name}/${name}`);
		})).toBeLessThan(limitMs(20));
	});

	it('stays fast on a long pattern, a long path and a long line of spaces', () => {
		const long = new IgnoreRules([`${'*a?'.repeat(400)}z`, `${'/**'.repeat(2000)}x`, `${' '.repeat(50000)}x`]);
		const path = `${'a/'.repeat(1500)}${'ab'.repeat(500)}`;
		expect(long.ignores(path)).toBe(false);
		expect(medianMs(3, () => long.ignores(path))).toBeLessThan(limitMs(500));
		expect(medianMs(3, () => new IgnoreRules([`${'/**'.repeat(2000)}x`, `${' '.repeat(50000)}x`]))).toBeLessThan(limitMs(100));
	});
});
