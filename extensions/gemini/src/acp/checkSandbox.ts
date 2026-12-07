/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The sandbox GeminiCode's own checks run in for a contained agent (Verify, a
// Run's check step). The agent's shell commands are bounded by the CLI's
// per-command sandbox (containment.ts); the checks run what the agent wrote
// (its test script, its tests), so run outside one they would be the way out.
// Like the CLI's, this bounds what a command writes, not what it reads:
// the folder checked, the temp folders, and the caches the usual build tools
// download into. macOS only, where containment is offered. Editor-free.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** The system's sandbox on macOS. */
export const sandboxExec = '/usr/bin/sandbox-exec';

/**
 * Under the home folder: where the usual build tools keep what they download
 * and build, which a test run cannot do without. None is a place a tool
 * reads settings or scripts from (`~/.gradle/init.d`, `~/.cargo/config.toml`
 * and `~/.npmrc` stay read-only).
 */
const homeCaches: readonly string[] = [
	'Library/Caches', '.cache',
	'.npm/_cacache', '.npm/_logs', '.pnpm-store', 'Library/pnpm/store', '.yarn/berry/cache', '.bun/install/cache',
	'.gradle/caches', '.gradle/daemon', '.gradle/native', '.gradle/wrapper', '.gradle/workers', '.gradle/notifications', '.gradle/kotlin', '.gradle/jdks', '.gradle/.tmp',
	'.m2/repository', '.cargo/registry', '.cargo/git', 'go/pkg', '.nuget/packages',
];

/** `folder` as the sandbox names it: with links resolved (`/tmp` is `/private/tmp`), or as given when it is not there. */
function real(folder: string): Promise<string> {
	return fs.realpath(folder).catch(() => path.resolve(folder));
}

/** A path as a string of the profile's language. */
function quoted(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The profile for a check that may write in `writable` (the folder checked):
 * everything else is allowed as usual, and no write lands outside those
 * folders, the temp folders and the build tools' caches.
 */
export async function checkSandboxProfile(writable: readonly string[], home: string = os.homedir(), tmp: string = os.tmpdir()): Promise<string> {
	const realHome = await real(home);
	const folders = [...new Set([
		...await Promise.all(writable.map(real)),
		'/private/tmp', '/private/var/tmp', '/private/var/folders', await real(tmp),
		...homeCaches.map(each => path.join(realHome, each)),
	])];
	return [
		'(version 1)',
		'(allow default)',
		'(deny file-write*)',
		`(allow file-write* ${folders.map(folder => `(subpath ${quoted(folder)})`).join(' ')})`,
		// What a program writes to that is no file: the null device, its terminal, its own streams.
		'(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper") (regex #"^/dev/(ttys[0-9]+|fd/[0-9]+|ptmx)$"))',
	].join('\n');
}

/**
 * How to run `command` through `shell` so that it writes only in `writable`
 * and the shared folders `checkSandboxProfile` names. Undefined where there
 * is no such sandbox (anything but macOS), and containment is not offered.
 */
export async function sandboxedShell(command: string, writable: readonly string[], shell: string = process.env.SHELL || '/bin/sh', platform: NodeJS.Platform = process.platform): Promise<{ readonly file: string; readonly args: readonly string[] } | undefined> {
	if (platform !== 'darwin') {
		return undefined;
	}
	return { file: sandboxExec, args: ['-p', await checkSandboxProfile(writable), shell, '-c', command] };
}
