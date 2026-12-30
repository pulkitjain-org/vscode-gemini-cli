/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The indexer: what runs in the indexer process (src/indexer.ts), one
// instance serving every folder this window indexes. Each folder's index is
// its own SQLite file under <base>/code/<id of the folder's real path>, so
// folders, worktrees and windows never share or overwrite one another's.
//
// Work runs one folder job at a time, in short slices with a yield between
// them, so queries are answered while a build runs. A build reads each
// file, and skips the parse when its hash is unchanged: reconciling after a
// branch switch or seeding a worktree from its repository's index costs a
// read per file, not a rebuild.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isInside } from '../fileAccess';
import { listFolder } from '../folderFiles';
import { GitIgnoreChecker } from '../gitIgnore';
import { cochangePairs } from './cochange';
import { fallbackRepoMap, PathFilter, ripgrepDefinitions, ripgrepSearch } from './fallbackSearch';
import { changedSince, gitHead } from './gitChanges';
import { IndexLock } from './indexLock';
import { workspaceId } from './indexPaths';
import { IndexStore, isCorruption, moveAside } from './indexStore';
import type { Answer, IndexSettings, IndexState, IndexStatus } from './indexerProtocol';
import { canInclude, InventoryFile, SkipRules, statInFolder, takeInventory } from './inventory';
import { languageName } from './languages';
import { parseFile, parserVersion } from './parse';
import { filesNamed, findSymbol, hasFile, relatedFiles, RelatedResult, search, SearchQuery, SearchResult, SymbolResult } from './query';
import { repoMap } from './repoMap';
import { KnownFiles, resolveImport } from './resolve';

export interface IndexerOptions {
	/** Where indexes live: ~/.geminicode/index. */
	readonly baseDir: string;
	readonly ripgrep?: string;
	readonly onStatus?: (status: IndexStatus) => void;
	readonly onIdle?: (idle: boolean) => void;
	readonly log?: (message: string) => void;
	readonly now?: () => number;
}

/** A slice of work runs this long before yielding to queries. */
const sliceMs = 40;
/** Files read at once. */
const readBatch = 48;
/** Status events during a build, at most this often. */
const statusEveryMs = 500;
/** An index no window used for this long is deleted. */
const unusedMs = 30 * 24 * 60 * 60 * 1000;
/** Skipped files kept for the Index page. */
const maxSkippedKept = 2_000;
/** More changed paths than this at once are handled by reconciling the whole folder. */
const maxPathsPerUpdate = 300;
/** The most paths the @-mention list gets from an index. */
const maxListedFiles = 50_000;
/** A folder's index nobody asked anything of for this long is closed, until it is needed again. */
const idleCloseMs = 10 * 60 * 1000;
/** After an index failed to open (busy, disk full), it is tried again this long after. */
const reopenAfterMs = 30_000;
const defaultSettings: IndexSettings = { exclude: [], maxFileBytes: 1024 * 1024 };
/** What Rebuild and Remove answer in a window that only reads the index: the window that writes it would go on from a deleted file. */
const heldElsewhere = 'Another GeminiCode window keeps this index up to date. Rebuild or remove it there.';

interface Workspace {
	readonly root: string;
	readonly dir: string;
	readonly file: string;
	settings: IndexSettings;
	store: IndexStore | undefined;
	lock: IndexLock | undefined;
	state: IndexState;
	/** Paths to look at again, folder-relative. */
	readonly pending: Set<string>;
	needsReconcile: boolean;
	paused: boolean;
	running: Promise<void> | undefined;
	opening: Promise<void> | undefined;
	known: Known | undefined;
	rules: SkipRules | undefined;
	lastStatusAt: number;
	skipped: { path: string; reason: string }[];
	/**
	 * The files the index leaves out for their kind or size (images, PDFs,
	 * lock files, large ones), which the @-mention list still offers: from
	 * the last reconcile, kept current by each change applied since.
	 * Undefined until this process reconciled the folder.
	 */
	unindexed: Set<string> | undefined;
	/** The folder's real path, for telling where links lead. */
	realRoot: string | undefined;
	/** The window wants this index kept current: it was opened to build or read. */
	wanted: boolean;
	/** Closed for being idle, not for a failure: nothing was missed meanwhile, since changes reopen it. */
	evicted: boolean;
	/** When a request last touched it, for closing idle ones. */
	usedAt: number;
	/** The commit the last turn-end update looked from. */
	turnHead: string | undefined;
	reopenTimer: ReturnType<typeof setTimeout> | undefined;
	/** How often the store was closed, so a job whose store went under it knows not to report the error. */
	closed: number;
	/** The index file a read-only store has open (device and inode), and when it was last compared with the one on disk. */
	fileId?: string;
	fileCheckedAt?: number;
}

/** How often a window that only reads an index checks that the file it has open is still the one on disk. */
const readerCheckMs = 5_000;

/** The file at `file` as the file system tells files apart; undefined when there is none. */
async function fileIdOf(file: string): Promise<string | undefined> {
	return fs.stat(file).then(stat => `${stat.dev}:${stat.ino}`, () => undefined);
}

/** The folder's files for import resolution: a set, and paths by file name. */
class Known implements KnownFiles {
	private readonly paths = new Set<string>();
	private readonly byName = new Map<string, string[]>();

	constructor(paths: Iterable<string>) {
		for (const p of paths) {
			this.add(p);
		}
	}

	has(relative: string): boolean {
		return this.paths.has(relative);
	}

	named(base: string): readonly string[] {
		return this.byName.get(base) ?? [];
	}

	/** Adds a file; whether it is new. */
	add(relative: string): boolean {
		if (this.paths.has(relative)) {
			return false;
		}
		this.paths.add(relative);
		const base = relative.slice(relative.lastIndexOf('/') + 1);
		const list = this.byName.get(base);
		if (list) {
			list.push(relative);
		} else {
			this.byName.set(base, [relative]);
		}
		return true;
	}

	delete(relative: string): void {
		if (this.paths.delete(relative)) {
			const base = relative.slice(relative.lastIndexOf('/') + 1);
			this.byName.set(base, (this.byName.get(base) ?? []).filter(p => p !== relative));
		}
	}
}

export { workspaceId };

async function exists(file: string): Promise<boolean> {
	return fs.access(file).then(() => true, () => false);
}

/** Deletes an index's files and leaves its lock, which whoever deletes them holds until a new index is there or the folder is gone. */
async function clearIndex(dir: string): Promise<void> {
	for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
		if (!name.startsWith('index.lock')) {
			await fs.rm(path.join(dir, name), { recursive: true, force: true });
		}
	}
}

export class Indexer {

	private readonly workspaces = new Map<string, Promise<Workspace>>();
	private readonly ignored = new GitIgnoreChecker();
	private readonly now: () => number;
	private busy = 0;
	private readonly idleTimer: ReturnType<typeof setInterval>;

	constructor(private readonly options: IndexerOptions) {
		this.now = options.now ?? Date.now;
		this.idleTimer = setInterval(() => void this.closeIdle(), 60_000);
		this.idleTimer.unref?.();
	}

	// --- Folder lifecycle

	/** Opens `root`'s index when it has one (reconciling it), or starts building one when `build`. */
	async ensure({ root, settings, build }: { root: string; settings: IndexSettings; build: boolean }): Promise<IndexStatus> {
		const workspace = await this.workspace(root, settings);
		if (!workspace.store) {
			if (build || workspace.wanted || await exists(workspace.file)) {
				workspace.wanted = true;
				await this.open(workspace);
				workspace.needsReconcile = true;
			}
		} else if (workspace.state.kind === 'failed') {
			workspace.needsReconcile = true;
		}
		await this.touchUsed(workspace);
		this.schedule(workspace);
		return this.statusOf(workspace);
	}

	async update({ root, paths }: { root: string; paths: readonly string[] }): Promise<void> {
		const workspace = await this.reopened(root);
		if (!workspace) {
			return;
		}
		for (const absoluteOrRelative of paths) {
			const relative = relativeTo(workspace.root, absoluteOrRelative);
			if (relative === undefined) {
				continue;
			}
			if (relative === '.geminiignore' || relative === '.gitignore' || relative.endsWith('/.gitignore')) {
				workspace.rules = undefined;
				// A running `git check-ignore` keeps the rules it read: the next save is checked by a fresh one.
				this.ignored.reset();
				workspace.needsReconcile = true;
			}
			workspace.pending.add(relative);
		}
		this.schedule(workspace);
	}

	async reconcile({ root }: { root: string }): Promise<void> {
		const workspace = await this.reopened(root);
		if (workspace) {
			workspace.needsReconcile = true;
			this.schedule(workspace);
		}
	}

	/**
	 * An agent's turn ended in `root`, a folder no watcher sees: applies what
	 * git says changed (the worktree's changes and the commits since the last
	 * look), or reconciles when that is many files or git can't tell.
	 */
	async turnEnded({ root }: { root: string }): Promise<void> {
		const workspace = await this.reopened(root);
		if (!workspace) {
			return;
		}
		const since = workspace.turnHead ?? workspace.store?.meta('head');
		const changes = await changedSince(root, since);
		if (!changes || changes.paths.length > maxPathsPerUpdate) {
			workspace.needsReconcile = true;
		} else {
			for (const file of changes.paths) {
				const relative = relativeTo(workspace.root, file);
				if (relative !== undefined) {
					workspace.pending.add(relative);
				}
			}
		}
		workspace.turnHead = changes?.head;
		this.schedule(workspace);
	}

	/**
	 * Builds `root`'s index anew. Only the window that holds its lock may: the
	 * files are deleted under the lock, which is kept for the new index, so no
	 * other window's writer goes on from a file that is gone.
	 */
	async rebuild({ root, settings }: { root: string; settings: IndexSettings }): Promise<IndexStatus> {
		const workspace = await this.workspace(root, settings);
		// A job under way stops at its next slice; closing the store under it would fail it instead.
		workspace.paused = true;
		try {
			await workspace.running;
			await workspace.opening;
			if (!await this.holdLock(workspace)) {
				// What the paused job left undone is looked at again.
				workspace.needsReconcile = true;
				throw new Error(heldElsewhere);
			}
			this.closeFile(workspace);
			await clearIndex(workspace.dir);
			workspace.state = { kind: 'none' };
		} finally {
			// Whatever failed above, the folder is not left paused: nothing would lift it but a Resume nobody is offered.
			workspace.paused = false;
			this.schedule(workspace);
		}
		return this.ensure({ root, settings, build: true });
	}

	async pause({ root }: { root: string }): Promise<IndexStatus> {
		const workspace = await this.workspaces.get(root);
		if (!workspace) {
			return { root, state: { kind: 'none' }, readOnly: false };
		}
		workspace.paused = true;
		if (workspace.state.kind === 'building') {
			this.setState(workspace, { kind: 'paused', done: workspace.state.done, total: workspace.state.total }, true);
		}
		return this.statusOf(workspace);
	}

	async resume({ root }: { root: string }): Promise<IndexStatus> {
		const workspace = await this.workspaces.get(root);
		if (!workspace) {
			return { root, state: { kind: 'none' }, readOnly: false };
		}
		workspace.paused = false;
		workspace.needsReconcile = true;
		this.schedule(workspace);
		return this.statusOf(workspace);
	}

	/** Deletes `root`'s index, under its lock as `rebuild` does: a window that only reads it is refused. */
	async remove({ root }: { root: string }): Promise<void> {
		const workspace = await this.workspaces.get(root);
		const dir = workspace?.dir ?? path.join(this.options.baseDir, 'code', await workspaceId(root));
		let lock: IndexLock | undefined;
		if (workspace) {
			workspace.paused = true;
			try {
				await workspace.running;
				await workspace.opening;
				if (!await this.holdLock(workspace)) {
					workspace.needsReconcile = true;
					throw new Error(heldElsewhere);
				}
			} catch (err) {
				workspace.paused = false;
				this.schedule(workspace);
				throw err;
			}
			lock = workspace.lock;
			workspace.lock = undefined;
			workspace.wanted = false;
			clearTimeout(workspace.reopenTimer);
			this.closeFile(workspace);
			this.workspaces.delete(root);
		} else if (await exists(dir)) {
			lock = await this.takeLock(dir);
			if (!lock) {
				throw new Error(heldElsewhere);
			}
		}
		await clearIndex(dir);
		await lock?.release();
		// Not what another window put there since the lock went.
		await fs.rmdir(dir).catch(() => undefined);
		this.options.onStatus?.({ root, state: { kind: 'none' }, readOnly: false });
	}

	/**
	 * Starts `to`'s index (a new worktree) as a copy of `from`'s (its
	 * repository's folder), then reconciles it: only files that differ are
	 * parsed again.
	 */
	async seed({ from, to, settings }: { from: string; to: string; settings: IndexSettings }): Promise<IndexStatus> {
		const target = await this.workspace(to, settings);
		if (!target.store && !await exists(target.file)) {
			const source = (await this.workspaces.get(from))?.store;
			const sourceFile = path.join(this.options.baseDir, 'code', await workspaceId(from), 'index.db');
			try {
				await fs.mkdir(target.dir, { recursive: true });
				if (source) {
					await source.copyTo(target.file);
				} else if (await exists(sourceFile)) {
					const copy = await IndexStore.open(sourceFile, { readOnly: true });
					try {
						await copy.copyTo(target.file);
					} finally {
						copy.close();
					}
				}
			} catch (err) {
				this.options.log?.(`Could not copy the index of ${from}: ${err instanceof Error ? err.message : String(err)}`);
				await fs.rm(target.file, { force: true });
			}
		}
		return this.ensure({ root: to, settings, build: true });
	}

	async status({ roots }: { roots: readonly string[] }): Promise<IndexStatus[]> {
		return Promise.all(roots.map(async root => {
			const workspace = await this.workspaces.get(root);
			if (workspace) {
				return this.statusOf(workspace);
			}
			const file = path.join(this.options.baseDir, 'code', await workspaceId(root), 'index.db');
			if (!await exists(file)) {
				return { root, state: { kind: 'none' }, readOnly: false } satisfies IndexStatus;
			}
			try {
				const store = await IndexStore.open(file, { readOnly: true });
				try {
					return { root, state: await readyState(store), readOnly: false } satisfies IndexStatus;
				} finally {
					store.close();
				}
			} catch {
				return { root, state: { kind: 'none' }, readOnly: false } satisfies IndexStatus;
			}
		}));
	}

	async skipped({ root }: { root: string }): Promise<{ path: string; reason: string; includable: boolean }[]> {
		const workspace = await this.workspaces.get(root);
		if (!workspace?.store) {
			return [];
		}
		const fromContent = workspace.store.statement('SELECT path, skipped AS reason FROM files WHERE skipped IS NOT NULL ORDER BY path LIMIT 1000').all() as { path: string; reason: string }[];
		return [...workspace.skipped, ...fromContent].sort((a, b) => a.path < b.path ? -1 : 1).map(file => ({ ...file, includable: canInclude(file.path, file.reason) }));
	}

	/**
	 * The folder's files for the @-mention list: every indexed file, and the
	 * files the index leaves out for what they are (an image, a PDF, a lock
	 * file, one over the size limit), which can still be attached. Secret
	 * files, what `.geminiignore` or `gemini.index.exclude` names, links that
	 * lead out of the folder and what git ignores stay out.
	 */
	async files({ root }: { root: string }): Promise<string[] | undefined> {
		const workspace = await this.workspaces.get(root);
		if (!workspace?.store || !built(workspace)) {
			return undefined;
		}
		workspace.usedAt = this.now();
		const store = workspace.store;
		const files = (store.statement('SELECT path FROM files ORDER BY path LIMIT ?').all(maxListedFiles) as { path: string }[]).map(row => row.path);
		if (files.length >= maxListedFiles) {
			return files;
		}
		// What this process's reconcile and the changes since found; a window that only reads the index lists the folder instead.
		const unindexed = workspace.lock?.held && workspace.unindexed || await this.listUnindexed(workspace, new Set(files));
		for (const relative of unindexed) {
			files.push(relative);
		}
		return files.sort().slice(0, maxListedFiles);
	}

	/** The folder's files that aren't in its index and aren't kept from the model, as a listing of the folder tells them. */
	private async listUnindexed(workspace: Workspace, indexed: ReadonlySet<string>): Promise<string[]> {
		const rules = await this.rules(workspace);
		const realRoot = workspace.realRoot ??= await fs.realpath(workspace.root).catch(() => workspace.root);
		const found: string[] = [];
		// Left out by the path alone, so never looked at; the rest (too large, a link, or not a file at all) are told apart by looking.
		const unread: string[] = [];
		for (const relative of (await listFolder(workspace.root, maxListedFiles)).files) {
			if (indexed.has(relative) || rules.hidden(relative)) {
				continue;
			}
			(rules.pathReason(relative) ? found : unread).push(relative);
		}
		for (let at = 0; at < unread.length && found.length < maxListedFiles; at += readBatch) {
			const batch = unread.slice(at, at + readBatch);
			const stats = await Promise.all(batch.map(relative => statInFolder(realRoot, workspace.root, relative)));
			found.push(...batch.filter((_, i) => stats[i]?.stat?.isFile()));
		}
		return found;
	}

	// --- Queries

	search({ root, query }: { root: string; query: SearchQuery }): Promise<Answer<SearchResult>> {
		return this.answer(root, store => search(store, query), async () => ripgrepSearch(this.options.ripgrep, root, query.query, Math.min(query.limit ?? 8, 20), query.path, await this.shown(root)));
	}

	findSymbol({ root, name, kind, references }: { root: string; name: string; kind?: string; references?: boolean }): Promise<Answer<SymbolResult>> {
		return this.answer<SymbolResult>(root, store => findSymbol(store, name, { kind, references }), async () => {
			const found = await ripgrepDefinitions(this.options.ripgrep, root, name.slice(name.lastIndexOf('.') + 1), await this.shown(root));
			return { definitions: found.map(f => ({ name, kind: 'definition', path: f.path, line: f.line, endLine: f.line, exported: true, signature: f.text })), similar: [], references: [], referenceTotal: 0 };
		});
	}

	related({ root, path: file }: { root: string; path: string }): Promise<Answer<RelatedResult & { known: boolean; suggestions: readonly string[] }>> {
		const relative = relativeTo(root, file) ?? file;
		return this.answer(root, store => {
			const known = hasFile(store, relative);
			return { ...relatedFiles(store, relative), known, suggestions: known ? [] : filesNamed(store, relative) };
		}, async () => ({ imports: [], importedBy: [], tests: [], changedWith: [], known: false, suggestions: [] }));
	}

	repoMap({ root, path: subfolder, depth, maxChars }: { root: string; path?: string; depth?: number; maxChars?: number }): Promise<Answer<string>> {
		return this.answer(root, store => repoMap(store, root, { path: subfolder, depth, maxChars }), async () => fallbackRepoMap(root, maxChars, await this.shown(root)));
	}

	/**
	 * What live search may show of `root`: the files the index would cover,
	 * so secret files, .geminiignore and gemini.index.exclude apply before
	 * the first build as they do after it.
	 */
	private async shown(root: string): Promise<PathFilter> {
		const workspace = await this.workspaces.get(root);
		const rules = workspace ? await this.rules(workspace) : await SkipRules.forFolder(root, defaultSettings);
		return relative => !rules.pathReason(relative);
	}

	/**
	 * Answers from the folder's index when it is built, else from `fallback`
	 * (live search) with how far the build is. A damaged index is rebuilt and
	 * this answer comes from live search.
	 */
	private async answer<T>(root: string, query: (store: IndexStore) => T | Promise<T>, fallback: () => Promise<T>): Promise<Answer<T>> {
		const store = await this.queryable(root);
		if (store) {
			try {
				const result = await query(store);
				return store.meta('truncated') === '1' ? { result, partial: true } : { result };
			} catch (err) {
				if (!isCorruption(err)) {
					throw err;
				}
				await this.recover(root, err);
			}
		}
		return { result: await fallback(), fallback: await this.progress(root) };
	}

	/** Moves a damaged index aside and builds a new one. */
	private async recover(root: string, err: unknown): Promise<void> {
		const workspace = await this.workspaces.get(root);
		if (!workspace) {
			return;
		}
		this.options.log?.(`The index of ${root} is damaged and is being rebuilt: ${err instanceof Error ? err.message : String(err)}`);
		await this.closeStore(workspace);
		await moveAside(workspace.file);
		await this.open(workspace);
		workspace.needsReconcile = true;
		this.schedule(workspace);
	}

	/** Deletes indexes no window has used for 30 days, unless a live process holds them. */
	async collectUnused(): Promise<void> {
		const codeDir = path.join(this.options.baseDir, 'code');
		for (const name of await fs.readdir(codeDir).catch(() => [] as string[])) {
			const dir = path.join(codeDir, name);
			// No mark: an index from before marks, or half made; judge it by its folder.
			const used = (await fs.stat(path.join(dir, 'used')).catch(() => fs.stat(dir)).catch(() => undefined))?.mtimeMs;
			if (used === undefined || this.now() - used < unusedMs) {
				continue;
			}
			const lock = await IndexLock.acquire(dir);
			if (lock) {
				await lock.release();
				await fs.rm(dir, { recursive: true, force: true });
			}
		}
	}

	async dispose(): Promise<void> {
		clearInterval(this.idleTimer);
		const workspaces = await Promise.all(this.workspaces.values());
		this.workspaces.clear();
		for (const workspace of workspaces) {
			workspace.paused = true;
			clearTimeout(workspace.reopenTimer);
			await this.closeStore(workspace);
		}
		this.ignored.dispose();
	}

	/**
	 * Closes the indexes nobody used for ten minutes, with nothing to do: an
	 * open one holds a database connection and its cache. The next request or
	 * file change opens it again.
	 */
	async closeIdle(): Promise<void> {
		for (const pending of [...this.workspaces.values()]) {
			const workspace = await pending;
			if (workspace.store && !workspace.running && !workspace.opening && !workspace.pending.size && !workspace.needsReconcile && this.now() - workspace.usedAt >= idleCloseMs) {
				await this.closeStore(workspace);
				workspace.evicted = true;
			}
		}
	}

	// --- Internals

	private workspace(root: string, settings: IndexSettings): Promise<Workspace> {
		let pending = this.workspaces.get(root);
		if (!pending) {
			pending = workspaceId(root).then(id => {
				const dir = path.join(this.options.baseDir, 'code', id);
				return {
					root, dir, file: path.join(dir, 'index.db'), settings, store: undefined, lock: undefined, state: { kind: 'none' },
					pending: new Set(), needsReconcile: false, paused: false, running: undefined, opening: undefined, known: undefined, rules: undefined, lastStatusAt: 0, skipped: [], unindexed: undefined,
					realRoot: undefined, wanted: false, evicted: false, usedAt: this.now(), turnHead: undefined, reopenTimer: undefined, closed: 0,
				} satisfies Workspace;
			});
			this.workspaces.set(root, pending);
			return pending;
		}
		return pending.then(workspace => {
			workspace.usedAt = this.now();
			if (JSON.stringify(workspace.settings) !== JSON.stringify(settings)) {
				workspace.settings = settings;
				workspace.rules = undefined;
				workspace.needsReconcile = true;
			}
			return workspace;
		});
	}

	/**
	 * A folder this window keeps current, its index open: opened again when it
	 * was closed for being idle, or failed to open before.
	 */
	private async reopened(root: string): Promise<Workspace | undefined> {
		const workspace = await this.workspaces.get(root);
		if (!workspace || (!workspace.store && !workspace.wanted)) {
			return undefined;
		}
		workspace.usedAt = this.now();
		if (!workspace.store) {
			const evicted = workspace.evicted;
			await this.open(workspace);
			// After a failure, what changed meanwhile is unknown.
			workspace.needsReconcile ||= !evicted;
		}
		return workspace.store ? workspace : undefined;
	}

	/** Opens the folder's index, once however many requests ask at the same time. */
	private open(workspace: Workspace): Promise<void> {
		return workspace.opening ??= this.openNow(workspace).finally(() => workspace.opening = undefined);
	}

	private async openNow(workspace: Workspace): Promise<void> {
		if (workspace.store) {
			return;
		}
		try {
			await fs.mkdir(workspace.dir, { recursive: true });
			// A rebuild keeps its lock from the old index to the new one.
			workspace.lock = workspace.lock?.held ? workspace.lock : await this.takeLock(workspace.dir);
			if (!workspace.lock && !await exists(workspace.file)) {
				// Another window holds the lock and hasn't written the file yet: read it once it is there.
				throw new Error('Another window is building this index.');
			}
			workspace.store = workspace.lock
				? await IndexStore.open(workspace.file)
				: await IndexStore.open(workspace.file, { readOnly: true });
			if (workspace.store.readOnly) {
				workspace.fileId = await fileIdOf(workspace.file);
				workspace.fileCheckedAt = this.now();
				workspace.state = await readyState(workspace.store);
			} else {
				await fs.writeFile(path.join(workspace.dir, 'root'), workspace.root);
				workspace.state = built(workspace) ? await readyState(workspace.store) : { kind: 'building', done: 0, total: 0, first: true };
			}
			workspace.evicted = false;
		} catch (err) {
			await workspace.lock?.release();
			workspace.lock = undefined;
			workspace.store = undefined;
			this.setState(workspace, { kind: 'failed', message: err instanceof Error ? err.message : String(err) }, true);
			// A passing problem (the file busy, the disk full): the file is kept, and opened again soon.
			this.options.log?.(`Could not open the index of ${workspace.root}: ${err instanceof Error ? err.message : String(err)}`);
			clearTimeout(workspace.reopenTimer);
			workspace.reopenTimer = setTimeout(() => {
				workspace.reopenTimer = undefined;
				if (workspace.wanted && !workspace.store && this.workspaces.has(workspace.root)) {
					void this.reconcile({ root: workspace.root });
				}
			}, reopenAfterMs);
			workspace.reopenTimer.unref?.();
		}
	}

	private async closeStore(workspace: Workspace): Promise<void> {
		this.closeFile(workspace);
		await workspace.lock?.release();
		workspace.lock = undefined;
	}

	/** Closes the index file and keeps the lock, for the caller to release or to open a new file under. */
	private closeFile(workspace: Workspace): void {
		workspace.closed++;
		workspace.store?.close();
		workspace.store = undefined;
		workspace.known = undefined;
		workspace.pending.clear();
	}

	/** The lock of the index in `dir`, by this indexer's clock, or undefined when a live window holds it. */
	private takeLock(dir: string): Promise<IndexLock | undefined> {
		return IndexLock.acquire(dir, process.pid, 'index.lock', { now: this.now });
	}

	/** Whether this process holds the folder's lock, taking it when no live window does. */
	private async holdLock(workspace: Workspace): Promise<boolean> {
		if (!workspace.lock?.held) {
			await fs.mkdir(workspace.dir, { recursive: true });
			workspace.lock = await this.takeLock(workspace.dir);
		}
		return !!workspace.lock;
	}

	/**
	 * Another window writes the index this one had open for writing (it took
	 * the lock over after this process stopped refreshing it): the file is
	 * opened again, to read. A reader is checked against the file on disk
	 * (`dropReplaced`), which a writer's connection never is, so without this
	 * a rebuild in that window would leave this one answering from the
	 * deleted file for good.
	 */
	private async reopenAfterLockLost(workspace: Workspace): Promise<void> {
		await this.closeStore(workspace);
		await this.open(workspace);
		if (workspace.store) {
			if (workspace.lock) {
				// Nobody held it after all: what changed while the lock was lost is unknown.
				workspace.needsReconcile = true;
			}
			this.setState(workspace, workspace.state, true);
		}
	}

	/** Takes the lock and reopens for writing, for a window whose index another window was writing. */
	private async takeOver(workspace: Workspace): Promise<boolean> {
		if (workspace.lock?.held) {
			return true;
		}
		// Another window took over a lock this process stopped refreshing.
		workspace.lock = undefined;
		const lock = await this.takeLock(workspace.dir);
		if (!lock) {
			if (workspace.store && !workspace.store.readOnly) {
				await this.reopenAfterLockLost(workspace);
			}
			return !!workspace.lock;
		}
		workspace.store?.close();
		workspace.lock = lock;
		try {
			workspace.store = await IndexStore.open(workspace.file);
		} catch (err) {
			await lock.release();
			workspace.lock = undefined;
			workspace.store = undefined;
			this.setState(workspace, { kind: 'failed', message: err instanceof Error ? err.message : String(err) }, true);
			return false;
		}
		workspace.needsReconcile = true;
		return true;
	}

	/** The folder's index when it can answer: open and built at least once. */
	private async queryable(root: string): Promise<IndexStore | undefined> {
		let workspace = await this.workspaces.get(root);
		if (!workspace) {
			if (!await exists(path.join(this.options.baseDir, 'code', await workspaceId(root), 'index.db'))) {
				return undefined;
			}
			workspace = await this.workspace(root, defaultSettings);
		}
		workspace.usedAt = this.now();
		await this.dropReplaced(workspace);
		if (!workspace.store) {
			await this.open(workspace);
		}
		return workspace.store && built(workspace) ? workspace.store : undefined;
	}

	/**
	 * A window that only reads keeps the file it opened, though the window
	 * that writes may have built the index anew or moved a damaged one aside:
	 * its answers would come from a file nobody updates. Every few seconds the
	 * open file is compared with the one at the path, and closed when it is
	 * another, so this request opens the current one.
	 */
	private async dropReplaced(workspace: Workspace): Promise<void> {
		if (!workspace.store || workspace.running || workspace.opening) {
			return;
		}
		if (!workspace.store.readOnly) {
			if (!workspace.lock?.held) {
				await this.reopenAfterLockLost(workspace);
				this.schedule(workspace);
			}
			return;
		}
		if (this.now() - (workspace.fileCheckedAt ?? 0) < readerCheckMs) {
			return;
		}
		workspace.fileCheckedAt = this.now();
		const store = workspace.store;
		if (await fileIdOf(workspace.file) !== workspace.fileId && workspace.store === store) {
			await this.closeStore(workspace);
		}
	}

	private async progress(root: string): Promise<{ done: number; total: number }> {
		const state = (await this.workspaces.get(root))?.state;
		return state && (state.kind === 'building' || state.kind === 'paused') ? { done: state.done, total: state.total } : { done: 0, total: 0 };
	}

	private async touchUsed(workspace: Workspace): Promise<void> {
		if (!workspace.store || workspace.store.readOnly) {
			return;
		}
		const mark = path.join(workspace.dir, 'used');
		const at = new Date(this.now());
		// Only used for cleaning up.
		await fs.utimes(mark, at, at).catch(() => fs.writeFile(mark, '')).catch(() => undefined);
	}

	private schedule(workspace: Workspace): void {
		if (workspace.running || workspace.paused || !workspace.store) {
			return;
		}
		if (!workspace.needsReconcile && !workspace.pending.size) {
			return;
		}
		this.setBusy(1);
		const closed = workspace.closed;
		workspace.running = (async () => {
			while (!workspace.paused && workspace.store && (workspace.needsReconcile || workspace.pending.size)) {
				if (!await this.takeOver(workspace)) {
					// Another window writes this index; it sees the same changes.
					workspace.needsReconcile = false;
					workspace.pending.clear();
					break;
				}
				if (workspace.needsReconcile) {
					workspace.needsReconcile = false;
					workspace.pending.clear();
					await this.runReconcile(workspace);
				} else {
					const paths = [...workspace.pending];
					workspace.pending.clear();
					await this.applyPaths(workspace, paths);
				}
			}
		})().catch(async err => {
			if (workspace.closed !== closed) {
				// The store was closed under the job (a rebuild, a recovery): the next job starts from the new one.
				return;
			}
			if (isCorruption(err)) {
				await this.recover(workspace.root, err);
				return;
			}
			this.options.log?.(`Indexing ${workspace.root} failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
			this.setState(workspace, { kind: 'failed', message: err instanceof Error ? err.message : String(err) }, true);
		}).finally(() => {
			workspace.running = undefined;
			this.setBusy(-1);
			// Changes that came in during the last slice.
			this.schedule(workspace);
		});
	}

	private setBusy(delta: number): void {
		const was = this.busy > 0;
		this.busy += delta;
		if (was !== this.busy > 0) {
			this.options.onIdle?.(this.busy === 0);
		}
	}

	private async rules(workspace: Workspace): Promise<SkipRules> {
		return workspace.rules ??= await SkipRules.forFolder(workspace.root, workspace.settings);
	}

	private async runReconcile(workspace: Workspace): Promise<void> {
		const store = workspace.store!;
		const first = !built(workspace);
		const headBefore = store.meta('head');
		const inventory = await takeInventory(workspace.root, workspace.settings);
		workspace.rules = undefined;
		this.ignored.reset();
		workspace.skipped = inventory.skipped.slice(0, maxSkippedKept).map(s => ({ path: s.path, reason: s.reason }));
		const states = store.fileStates();
		const listed = new Set(inventory.files.map(f => f.path));
		const rules = await this.rules(workspace);
		// Secret files, excluded ones and links out of the folder are kept from the @-mention list too.
		workspace.unindexed = new Set(inventory.skipped.filter(file => canInclude(file.path, file.reason) && !rules.hidden(file.path)).slice(0, maxListedFiles).map(file => file.path));
		// Written by a parser that cut files otherwise: every file is parsed again, once, or text the old cuts dropped stays unsearchable.
		const reparse = store.meta('parser') !== String(parserVersion);
		// A file left out for what it held is read again once the user includes it.
		const changed = reparse ? inventory.files : inventory.files.filter(file => {
			const state = states.get(file.path);
			return !state || state.size !== file.size || state.mtime !== file.mtime || (!!state.skipped && rules.forced(file.path));
		});
		const removed = [...states.keys()].filter(p => !listed.has(p));
		// Imports written now resolve against every listed file; older ones may name a file new since.
		const added = inventory.files.filter(file => !states.has(file.path)).map(file => file.path);
		const known = workspace.known = new Known(listed);
		this.setState(workspace, { kind: 'building', done: 0, total: changed.length, first }, true);

		let done = 0;
		for (let at = 0; at < changed.length; at += readBatch) {
			if (workspace.paused || workspace.store !== store) {
				return;
			}
			const batch = changed.slice(at, at + readBatch);
			const contents = await Promise.all(batch.map(file => fs.readFile(path.join(workspace.root, file.path)).catch(() => undefined)));
			await this.writeSliced(store, batch.map((file, i) => ({ file, content: contents[i] })), states, known, rules, reparse);
			done += batch.length;
			this.setState(workspace, { kind: 'building', done, total: changed.length, first }, false);
		}
		if (workspace.store !== store) {
			return;
		}
		await this.removeSliced(store, removed, known);
		if (!first) {
			this.resolveImports(store, known, added);
		}
		store.setMeta('truncated', inventory.truncated ? '1' : '0');
		const head = await gitHead(workspace.root);
		if (first || head !== headBefore || !store.meta('cochange_at')) {
			const pairs = await cochangePairs(workspace.root);
			store.transaction(() => store.replaceCochange(pairs));
			store.setMeta('cochange_at', String(this.now()));
		}
		if (head) {
			store.setMeta('head', head);
		}
		// The next turn-end update looks from what this reconcile saw.
		workspace.turnHead = undefined;
		store.setMeta('parser', String(parserVersion));
		store.setMeta('built_at', String(this.now()));
		store.setMeta('root', workspace.root);
		this.setState(workspace, await readyState(store), true);
	}

	private async applyPaths(workspace: Workspace, paths: readonly string[]): Promise<void> {
		if (paths.length > maxPathsPerUpdate) {
			// A burst (a checkout, a generator): one inventory is cheaper than this many checks.
			workspace.needsReconcile = true;
			return;
		}
		const store = workspace.store!;
		const rules = await this.rules(workspace);
		const known = workspace.known ??= new Known((store.statement('SELECT path FROM files').all() as { path: string }[]).map(r => r.path));
		const realRoot = workspace.realRoot ??= await fs.realpath(workspace.root).catch(() => workspace.root);
		// Only the changed paths: a save in a large repository must not read the whole index.
		const states = store.fileStates(paths);
		const toWrite: { file: InventoryFile; content: Buffer | undefined }[] = [];
		const toRemove: string[] = [];
		// The changed paths, and the files of each folder among them as it is met.
		const queue = [...paths];
		const queued = new Set(paths);
		for (let at = 0; at < queue.length; at++) {
			const relative = queue[at];
			// Through links too: a path from a file event may lead out of the folder.
			const found = await statInFolder(realRoot, workspace.root, relative, true);
			const stat = found?.stat;
			if (stat?.isDirectory()) {
				// A folder appeared. One nothing is indexed from (dist/x, node_modules/y) costs these two checks.
				if (rules.folderIgnored(relative) || await this.ignored.isIgnored(path.join(workspace.root, relative), workspace.root)) {
					continue;
				}
				// Otherwise its own files are looked at, not the whole folder's: a reconcile reads every file's size and time.
				const under = await listFolder(workspace.root, maxPathsPerUpdate + 1, relative);
				const fresh = under.files.filter(file => !queued.has(file));
				if (under.truncated || queue.length + fresh.length > maxPathsPerUpdate) {
					// A checkout or a copy of many files: one inventory is cheaper.
					workspace.needsReconcile = true;
					return;
				}
				for (const [file, state] of store.fileStates(fresh)) {
					states.set(file, state);
				}
				for (const file of fresh) {
					queued.add(file);
					queue.push(file);
				}
				// Files the index has under it that are gone now (the folder was replaced) go too.
				toRemove.push(...store.filesUnder(relative).filter(file => !queued.has(file)));
				continue;
			}
			if (!stat && !states.has(relative)) {
				// A folder went (rm -rf src/legacy is one event): its files go with it.
				toRemove.push(...store.filesUnder(relative));
				for (const file of workspace.unindexed ?? []) {
					if (file === relative || file.startsWith(`${relative}/`)) {
						workspace.unindexed!.delete(file);
					}
				}
				continue;
			}
			const leftOut = !!stat && (!!rules.pathReason(relative) || !!rules.sizeReason(relative, stat.size));
			const ignored = !!stat && await this.ignored.isIgnored(path.join(workspace.root, relative), workspace.root);
			// Left out for its kind or size alone: still a file to mention.
			if (leftOut && !ignored && stat!.isFile() && !rules.hidden(relative)) {
				workspace.unindexed?.add(relative);
			} else {
				workspace.unindexed?.delete(relative);
			}
			if (!stat || leftOut || ignored) {
				if (states.has(relative)) {
					toRemove.push(relative);
				}
				continue;
			}
			const state = states.get(relative);
			const mtime = Math.floor(stat.mtimeMs);
			if (state && state.size === stat.size && state.mtime === mtime) {
				continue;
			}
			toWrite.push({ file: { path: relative, size: stat.size, mtime }, content: await fs.readFile(path.join(workspace.root, relative)).catch(() => undefined) });
		}
		if (workspace.store !== store) {
			return;
		}
		await this.removeSliced(store, toRemove, known);
		const added = await this.writeSliced(store, toWrite, states, known, rules);
		if (toWrite.length || toRemove.length) {
			this.resolveImports(store, known, added);
			this.setState(workspace, await readyState(store), true);
		}
	}

	/** Removes files in transactions of about `sliceMs` each, yielding between them, as `writeSliced` writes. */
	private async removeSliced(store: IndexStore, paths: readonly string[], known: Known): Promise<void> {
		let at = 0;
		while (at < paths.length) {
			const started = this.now();
			store.transaction(() => {
				while (at < paths.length && (this.now() - started < sliceMs)) {
					const relative = paths[at++];
					store.removeFile(relative);
					known.delete(relative);
				}
			});
			await new Promise<void>(resolve => setImmediate(resolve));
		}
	}

	/** Writes files in transactions of about `sliceMs` each, yielding between them. The files new to the index. */
	private async writeSliced(store: IndexStore, items: readonly { file: InventoryFile; content: Buffer | undefined }[], states: ReadonlyMap<string, { hash: string; skipped?: string }>, known: Known, rules: SkipRules, reparse = false): Promise<string[]> {
		const added: string[] = [];
		let at = 0;
		while (at < items.length) {
			const started = this.now();
			store.transaction(() => {
				while (at < items.length && (this.now() - started < sliceMs)) {
					const { file, content } = items[at++];
					if (!content) {
						if (states.has(file.path)) {
							store.removeFile(file.path);
						}
						known.delete(file.path);
						continue;
					}
					if (known.add(file.path)) {
						added.push(file.path);
					}
					const hash = createHash('sha1').update(content).digest('hex');
					const state = states.get(file.path);
					if (!reparse && state?.hash === hash && !(state.skipped && rules.forced(file.path))) {
						store.touchFile(file.path, file.size, file.mtime);
						continue;
					}
					const text = content.toString('utf8');
					const skipped = rules.contentReason(file.path, text);
					const record = { path: file.path, lang: languageName(file.path), size: file.size, mtime: file.mtime, hash, skipped };
					if (skipped) {
						store.writeFile(record, undefined);
						continue;
					}
					const parsed = parseFile(file.path, text);
					store.writeFile(record, parsed, parsed.imports.map(spec => resolveImport(file.path, spec, parsed.lang, known)));
				}
			});
			await new Promise<void>(resolve => setImmediate(resolve));
		}
		return added;
	}

	/**
	 * Points imports at files that exist now, such as one added after the file
	 * importing it. Only when files were added, and only the imports that can
	 * name one of them: a save changes no file's existence.
	 */
	private resolveImports(store: IndexStore, known: Known, added: readonly string[]): void {
		if (!added.length) {
			return;
		}
		const unresolved = store.unresolvedImports(importNames(added));
		if (!unresolved.length) {
			return;
		}
		store.transaction(() => {
			for (const row of unresolved) {
				const target = resolveImport(row.path, row.spec, row.lang, known);
				if (target) {
					store.setImportTarget(row.id, target);
				}
			}
		});
	}

	private statusOf(workspace: Workspace): IndexStatus {
		let state = workspace.state;
		if (state.kind === 'ready' && workspace.store && !workspace.store.readOnly) {
			// The counts as the store has them now, so a status asked between a commit and its event doesn't lag it.
			state = { ...state, ...workspace.store.counts() };
		}
		return { root: workspace.root, state, readOnly: !!workspace.store && !workspace.lock?.held };
	}

	private setState(workspace: Workspace, state: IndexState, force: boolean): void {
		workspace.state = state;
		const now = this.now();
		if (force || now - workspace.lastStatusAt >= statusEveryMs) {
			workspace.lastStatusAt = now;
			this.options.onStatus?.(this.statusOf(workspace));
		}
	}
}

function built(workspace: Workspace): boolean {
	return !!workspace.store?.meta('built_at');
}

/** The folder-relative path of `file` (absolute, or relative to `root`), or undefined outside `root`. */
function relativeTo(root: string, file: string): string | undefined {
	const absolute = path.isAbsolute(file) ? file : path.join(root, file);
	if (!isInside(root, absolute) || absolute === root) {
		return undefined;
	}
	return path.relative(root, absolute).split(path.sep).join('/');
}

async function readyState(store: IndexStore): Promise<IndexState> {
	const counts = store.counts();
	let bytes = 0;
	for (const suffix of ['', '-wal']) {
		bytes += (await fs.stat(store.file + suffix).catch(() => undefined))?.size ?? 0;
	}
	return { kind: 'ready', ...counts, bytes, updatedAt: Number(store.meta('built_at') ?? 0) };
}

/**
 * The names an import of one of `files` can carry: a file's name before its
 * first dot (`cart` for cart.service.ts, `Cart` for Cart.java), and the
 * folder's name for a folder's own module (index.ts, __init__.py, mod.rs).
 */
export function importNames(files: readonly string[]): Set<string> {
	const names = new Set<string>();
	for (const file of files) {
		const parts = file.split('/');
		const stem = parts[parts.length - 1].split('.')[0];
		if (stem) {
			names.add(stem);
		}
		if ((stem === 'index' || stem === '__init__' || stem === 'mod') && parts.length > 1) {
			names.add(parts[parts.length - 2]);
		}
	}
	return names;
}
