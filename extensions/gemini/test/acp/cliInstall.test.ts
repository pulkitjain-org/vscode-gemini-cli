/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { checkIntegrity, cliCopiesToKeep, cliRegistry, Fetch, fetchCliVersions, installCli, markCliInUse, pruneCliVersions, readTar, tarballUrl, TarReader } from '../../src/acp/cliInstall';
import { cliPatchMarker } from '../../src/acp/cliPatches';
import { listManagedVersions, resolveCli } from '../../src/acp/cliResolution';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-cli-install-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** An npm-style tarball: everything under `package/`. */
function packTarball(files: Record<string, string>): Buffer {
	const root = path.join(dir, 'src');
	for (const [name, content] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, 'package', name)), { recursive: true });
		fs.writeFileSync(path.join(root, 'package', name), content);
	}
	const out = path.join(dir, 'package.tgz');
	// macOS's tar adds AppleDouble `._` entries for files with extended attributes; npm's tarballs have none.
	execFileSync('tar', ['czf', out, '-C', root, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
	fs.rmSync(root, { recursive: true });
	return fs.readFileSync(out);
}

function integrityOf(data: Buffer): string {
	return `sha512-${createHash('sha512').update(data).digest('base64')}`;
}

/**
 * A registry serving one package version, recording the URLs asked for. The
 * tarball comes whole, as `arrayBuffer`, or as a `body` stream of `chunkSize`
 * bytes at a time, as fetch gives it; its address is `tarballAt` when given.
 */
function fakeRegistry(tarball: Buffer, integrity = integrityOf(tarball), version = '0.62.0', options: { readonly chunkSize?: number; readonly tarballAt?: string } = {}) {
	const urls: string[] = [];
	const tarballAt = options.tarballAt ?? 'https://registry.example/gemini-cli.tgz';
	const fetch: Fetch = async url => {
		urls.push(url);
		const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
		if (url === 'https://registry.example/@google%2fgemini-cli') {
			return json({ 'dist-tags': { latest: '0.62.0' }, versions: { '0.61.0': {}, '0.62.0': {}, '0.63.0-preview.1': {}, '0.10.0': {} } });
		}
		if (url === 'https://registry.example/@google%2fgemini-cli/latest' || url === `https://registry.example/@google%2fgemini-cli/${version}`) {
			return json({ version, dist: { tarball: tarballAt, integrity } });
		}
		if (url === tarballAt) {
			const chunkSize = options.chunkSize;
			const chunks = chunkSize ? Array.from({ length: Math.ceil(tarball.length / chunkSize) }, (_, i) => tarball.subarray(i * chunkSize, (i + 1) * chunkSize)) : undefined;
			return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new Uint8Array(tarball).buffer, ...(chunks ? { body: Readable.toWeb(Readable.from(chunks)) as ReadableStream<Uint8Array> } : {}) };
		}
		return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
	};
	return { fetch, urls, registry: 'https://registry.example/' };
}

describe('installCli', () => {
	it('installs a version that the resolver then picks', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': 'console.log(1)', 'bundle/chunk.js': 'x', 'README.md': 'docs' });
		const managedDir = path.join(dir, 'managed');
		const version = await installCli({ ...fakeRegistry(tarball), managedDir, version: 'latest' });
		expect(version).toBe('0.62.0');
		expect(fs.readdirSync(path.join(managedDir, '0.62.0')).sort()).toEqual(['bundle', 'package.json']);
		expect(fs.readFileSync(path.join(managedDir, '0.62.0', 'bundle', 'chunk.js'), 'utf8')).toBe('x');
		expect(await resolveCli({ cliPath: undefined, version: undefined, managedDir })).toMatchObject({ source: 'managed', version: '0.62.0' });
	});

	it('caps tool output in ACP mode in the copy it installs', async () => {
		const acp = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'acp-run-tool.txt'), 'utf8');
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '', 'bundle/gemini-ABC123.js': acp, 'bundle/chunk-ABC123.js': acp });
		const managedDir = path.join(dir, 'managed');
		await installCli({ ...fakeRegistry(tarball), managedDir, version: 'latest' });
		const read = (name: string) => fs.readFileSync(path.join(managedDir, '0.62.0', 'bundle', name), 'utf8');
		expect([read('gemini-ABC123.js').includes(cliPatchMarker), read('chunk-ABC123.js') === acp]).toEqual([true, true]);
	});

	it('installs from the download as it streams in, holding no archive', async () => {
		const acp = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'acp-run-tool.txt'), 'utf8');
		const long = `bundle/${'b'.repeat(120)}/deep.js`;
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': acp.repeat(3), [long]: 'deep', 'bundle/chunk.js': 'x', 'node_modules/big.node': 'z'.repeat(5000) });
		const managedDir = path.join(dir, 'managed');
		expect(await installCli({ ...fakeRegistry(tarball, integrityOf(tarball), '0.62.0', { chunkSize: 1000 }), managedDir, version: 'latest' })).toBe('0.62.0');
		const read = (name: string) => fs.readFileSync(path.join(managedDir, '0.62.0', name), 'utf8');
		expect({ kept: fs.readdirSync(path.join(managedDir, '0.62.0')).sort(), gemini: read('bundle/gemini.js').length, deep: read(long), chunk: read('bundle/chunk.js') })
			.toEqual({ kept: ['bundle', 'package.json'], gemini: acp.repeat(3).length, deep: 'deep', chunk: 'x' });
	});

	it('rejects a streamed download that does not match the checksum, leaving nothing behind', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '' });
		const managedDir = path.join(dir, 'managed');
		await expect(installCli({ ...fakeRegistry(tarball, integrityOf(Buffer.from('other')), '0.62.0', { chunkSize: 100 }), managedDir, version: 'latest' })).rejects.toThrow(/checksum/);
		expect(fs.readdirSync(managedDir)).toEqual([]);
	});

	it('refuses a download the manifest points away from the registry, without fetching it', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '' });
		for (const tarballAt of ['https://other.example/gemini-cli.tgz', 'http://registry.example/gemini-cli.tgz', 'https://user:pw@registry.example/gemini-cli.tgz']) {
			const registry = fakeRegistry(tarball, integrityOf(tarball), '0.62.0', { tarballAt });
			await expect(installCli({ ...registry, managedDir: path.join(dir, 'managed'), version: 'latest' })).rejects.toThrow(/refused/);
			expect(registry.urls).not.toContain(tarballAt);
		}
	});

	it('does not download a version that is already installed', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '' });
		const managedDir = path.join(dir, 'managed');
		await installCli({ ...fakeRegistry(tarball), managedDir, version: '0.62.0' });
		const registry = fakeRegistry(tarball);
		await installCli({ ...registry, managedDir, version: '0.62.0' });
		expect(registry.urls).not.toContain('https://registry.example/gemini-cli.tgz');
	});

	it('keeps the copy another window installed while this one was downloading, and leaves no folder of its own', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': 'console.log("mine")' });
		const managedDir = path.join(dir, 'managed');
		const registry = fakeRegistry(tarball);
		const theirs = path.join(managedDir, '0.62.0', 'bundle', 'gemini.js');
		// The other window's copy lands after this install found none and began its download.
		const fetch: Fetch = async (url, init) => {
			if (url === 'https://registry.example/gemini-cli.tgz') {
				fs.mkdirSync(path.dirname(theirs), { recursive: true });
				fs.writeFileSync(theirs, 'console.log("theirs")');
			}
			return registry.fetch(url, init);
		};
		expect({
			version: await installCli({ ...registry, fetch, managedDir, version: '0.62.0' }),
			kept: fs.readFileSync(theirs, 'utf8'),
			folders: fs.readdirSync(managedDir),
		}).toEqual({ version: '0.62.0', kept: 'console.log("theirs")', folders: ['0.62.0'] });
	});

	it('rejects a download that does not match the checksum, leaving nothing behind', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '' });
		const managedDir = path.join(dir, 'managed');
		await expect(installCli({ ...fakeRegistry(tarball, integrityOf(Buffer.from('other'))), managedDir, version: 'latest' })).rejects.toThrow(/checksum/);
		expect(fs.existsSync(managedDir) ? fs.readdirSync(managedDir) : []).toEqual([]);
	});

	it('rejects a package without the CLI entry point', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/other.js': '' });
		await expect(installCli({ ...fakeRegistry(tarball), managedDir: path.join(dir, 'managed'), version: 'latest' })).rejects.toThrow(/gemini\.js/);
	});

	it('reports a version the registry does not have', async () => {
		const tarball = packTarball({ 'package.json': '{}', 'bundle/gemini.js': '' });
		await expect(installCli({ ...fakeRegistry(tarball), managedDir: path.join(dir, 'managed'), version: '9.9.9' })).rejects.toThrow(/no @google\/gemini-cli/);
	});
});

describe('fetchCliVersions', () => {
	it('lists releases newest first, without prereleases', async () => {
		const result = await fetchCliVersions(fakeRegistry(Buffer.alloc(0)));
		expect(result).toEqual({ versions: ['0.62.0', '0.61.0', '0.10.0'], latest: '0.62.0' });
	});
});

describe('tarballUrl', () => {
	it('accepts the registry\'s own host over https, or its own http on this machine, and refuses the rest', () => {
		const accepted = (tarball: string, registry: string) => {
			try {
				return tarballUrl(tarball, registry, '1.0.0');
			} catch (err) {
				return (err as Error).message;
			}
		};
		expect([
			accepted('https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-1.0.0.tgz', 'https://registry.npmjs.org'),
			accepted('https://npm.example.com/api/npm/npm-remote/@google/gemini-cli/-/gemini-cli-1.0.0.tgz', 'https://npm.example.com/api/npm/npm-remote'),
			accepted('http://localhost:4873/@google/gemini-cli/-/gemini-cli-1.0.0.tgz', 'http://localhost:4873'),
			accepted('https://cdn.example.com/gemini-cli-1.0.0.tgz', 'https://registry.npmjs.org'),
			accepted('http://registry.npmjs.org/gemini-cli-1.0.0.tgz', 'https://registry.npmjs.org'),
			accepted('https://registry.npmjs.org:8443/gemini-cli-1.0.0.tgz', 'https://registry.npmjs.org'),
			accepted('not a url', 'https://registry.npmjs.org'),
		]).toEqual([
			'https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-1.0.0.tgz',
			'https://npm.example.com/api/npm/npm-remote/@google/gemini-cli/-/gemini-cli-1.0.0.tgz',
			'http://localhost:4873/@google/gemini-cli/-/gemini-cli-1.0.0.tgz',
			'The registry points the download of @google/gemini-cli 1.0.0 at https://cdn.example.com, not at https://registry.npmjs.org; the install was refused.',
			'The registry points the download of @google/gemini-cli 1.0.0 at http://registry.npmjs.org, not at https://registry.npmjs.org; the install was refused.',
			'The registry points the download of @google/gemini-cli 1.0.0 at https://registry.npmjs.org:8443, not at https://registry.npmjs.org; the install was refused.',
			'The registry gave no usable download address for @google/gemini-cli 1.0.0.',
		]);
	});
});

describe('readTar', () => {
	it('reads long paths and strips the package folder', async () => {
		const long = `bundle/${'a'.repeat(120)}/file.js`;
		const tarball = packTarball({ 'package.json': '{}', [long]: 'deep' });
		const files = readTar(execFileSync('gzip', ['-dc', path.join(dir, 'package.tgz')]));
		expect(files.map(f => f.path).sort()).toEqual([long, 'package.json'].sort());
		expect(tarball.length).toBeGreaterThan(0);
	});

	it('reads the same files from an archive given in pieces of any size, keeping only the wanted ones', async () => {
		const long = `bundle/${'a'.repeat(120)}/file.js`;
		packTarball({ 'package.json': '{}', [long]: 'deep', 'bundle/big.js': 'y'.repeat(3000), 'README.md': 'docs', 'empty.txt': '' });
		const tar = execFileSync('gzip', ['-dc', path.join(dir, 'package.tgz')]);
		const whole = readTar(tar);
		const shown = (files: { path: string; data: Buffer }[]) => files.map(f => [f.path, f.data.length]).sort();
		for (const size of [1, 7, 512, 1000]) {
			const reader = new TarReader(file => file !== 'README.md');
			const pieces: ReturnType<typeof readTar> = [];
			for (let at = 0; at < tar.length; at += size) {
				pieces.push(...reader.read(tar.subarray(at, at + size)));
			}
			expect(shown(pieces)).toEqual(shown(whole.filter(f => f.path !== 'README.md')));
		}
		expect(whole.map(f => f.path).sort()).toEqual(['README.md', 'bundle/big.js', 'empty.txt', long, 'package.json'].sort());
	});

	it('rejects a path that leaves the package', async () => {
		const header = Buffer.alloc(512);
		header.write('package/../../evil.js', 0);
		header.write('0000644\0', 100);
		header.write('00000000000\0', 124);
		header.write('0', 156);
		expect(() => readTar(Buffer.concat([header, Buffer.alloc(1024)]))).toThrow(/unsafe path/);
	});
});

describe('checkIntegrity', () => {
	it('accepts a matching SHA-512 and rejects anything else', async () => {
		const data = Buffer.from('hello');
		expect(() => checkIntegrity(data, `sha1-abc ${integrityOf(data)}`)).not.toThrow();
		expect(() => checkIntegrity(data, 'sha1-abc')).toThrow(/SHA-512/);
	});
});

describe('pruneCliVersions', () => {
	const copy = (name: string) => {
		fs.mkdirSync(path.join(dir, name, 'bundle'), { recursive: true });
		fs.writeFileSync(path.join(dir, name, 'bundle', 'gemini.js'), '');
	};

	it('keeps the given versions and removes the rest and leftovers', async () => {
		['0.60.0', '0.61.0', '0.62.0', '.tmp-0.63.0-abc', 'notes'].forEach(copy);
		const later = Date.now() + 2 * 60 * 60 * 1000;
		expect((await pruneCliVersions(dir, ['0.62.0', '0.61.0'], () => true, later)).sort()).toEqual(['.tmp-0.63.0-abc', '0.60.0']);
		expect((await listManagedVersions(dir)).sort()).toEqual(['0.61.0', '0.62.0']);
		expect(fs.existsSync(path.join(dir, 'notes'))).toBe(true);
	});

	it('leaves the copy another window runs, and an install in progress', async () => {
		['0.60.0', '0.61.0', '0.62.0', '.tmp-0.63.0-abc'].forEach(copy);
		await markCliInUse(dir, ['0.60.0'], 100);
		await markCliInUse(dir, ['0.61.0'], 200);
		// Window 200 is gone; window 100 still runs 0.60.0.
		const removed = await pruneCliVersions(dir, ['0.62.0'], pid => pid === 100);
		expect({ removed, left: fs.readdirSync(dir).sort(), marks: fs.readdirSync(path.join(dir, '.in-use')) })
			.toEqual({ removed: ['0.61.0'], left: ['.in-use', '.tmp-0.63.0-abc', '0.60.0', '0.62.0'], marks: ['100'] });
	});

	it('removes a window\'s mark when it stops using a managed copy', async () => {
		['0.60.0', '0.62.0'].forEach(copy);
		await markCliInUse(dir, ['0.60.0'], 100);
		await markCliInUse(dir, [], 100);
		expect(await pruneCliVersions(dir, ['0.62.0'], () => true)).toEqual(['0.60.0']);
	});
});

describe('cliCopiesToKeep', () => {
	const installed = ['0.62.0', '0.63.0', '0.64.0'];

	it('keeps only the installed copy in use', async () => {
		expect(cliCopiesToKeep(installed, { source: 'managed', version: '0.64.0' })).toEqual(['0.64.0']);
	});

	it('keeps none when the bundled CLI runs, except a pinned version', async () => {
		expect(cliCopiesToKeep(installed, { source: 'bundled', version: '0.64.0' })).toEqual([]);
		expect(cliCopiesToKeep(installed, { source: 'bundled', version: '0.64.0' }, '0.63.0')).toEqual(['0.63.0']);
		expect(cliCopiesToKeep(installed, { source: 'path' }, '0.70.0')).toEqual([]);
	});

	it('keeps the newest when it is not known which CLI runs', async () => {
		expect(cliCopiesToKeep(installed, undefined)).toEqual(['0.64.0']);
		expect(cliCopiesToKeep([], undefined)).toEqual([]);
	});
});

describe('cliRegistry', () => {
	it('uses an https mirror, or http on this machine, and the public registry otherwise', () => {
		expect([
			cliRegistry('https://npm.example.com/api/npm/npm-remote/'),
			cliRegistry('  https://npm.example.com  '),
			cliRegistry('http://localhost:4873'),
			cliRegistry(undefined),
			cliRegistry(''),
			cliRegistry('http://npm.example.com'),
			cliRegistry('https://user:secret@npm.example.com'),
			cliRegistry('https://npm.example.com/?token=x'),
			cliRegistry('npm.example.com'),
		]).toEqual([
			'https://npm.example.com/api/npm/npm-remote',
			'https://npm.example.com',
			'http://localhost:4873',
			...Array(6).fill('https://registry.npmjs.org'),
		]);
	});
});
