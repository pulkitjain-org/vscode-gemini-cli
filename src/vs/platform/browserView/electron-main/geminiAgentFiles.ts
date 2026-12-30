/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: holds every file a Gemini agent's page loads until the agent's file access policy
// allows it, and every site a local page of the agent's reaches for until the user has let the
// agent see that site (see common/geminiAgentFiles.ts). Each browser session gets one
// `onBeforeRequest` and one `onHeadersReceived` listener (Electron keeps one of each per session,
// so upstream's network filter for Agent sessions goes through here too):
// - A load from a page (a frame, object, script, image, fetch) carries the page's webContents.
//   For an agent's page, the page's window asks the Gemini extension, and a refused load fails.
// - A `file:` or local http(s) page may be the agent's own work, and Electron would let it fetch
//   any site with the browser's cookies. Its loads of other sites are asked about too, the
//   navigation itself included: a page that sends itself elsewhere (`location`, a meta refresh,
//   a form) would otherwise carry the cookies out before the extension sees where it went. A
//   page on a site the user allowed loads what it likes, as that site's own pages do in any
//   browser. Only a page that has loaded from a remote http(s) host counts as one: a page with
//   no address yet, an `about:` page and a `blob:` page a local page made are whatever wrote
//   them, so they are asked about like a local page (a blank popup as its opener would be).
//   WebSockets are held like any other load of a site. The first load of a page with no
//   address yet follows its redirects once it was let through (http to https, a sign-in
//   page), as the site it was let through to decides them; a local page's are each asked about.
// - Workers load files where neither listener nor the session's `file:` handler sees them, so an
//   agent's local documents (`file:`, and local http(s), a secure context) get
//   `worker-src 'none'`. A service worker registered before that fetches with no page; in a
//   session that has held an agent's page, such loads reach only this machine.
// - The session's `file:` handler (browserSession.ts) reads each file it serves through the
//   session again, also with no page: those reads are let through.

import electron from 'electron';
import { Event } from '../../../base/common/event.js';
import { validatedIpcMain } from '../../../base/parts/ipc/electron-main/ipcMain.js';
import { GeminiAgentFileAnswerChannel, GeminiAgentFileRequestChannel, geminiAgentOf, IGeminiAgentFileRequest } from '../common/geminiAgentFiles.js';
import type { BrowserView } from './browserView.js';

type RequestListener = (details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void) => void;

/** Asks the window `windowId` whether the agent may load the file at `url`. */
export type GeminiAgentFileQuestion = (windowId: number, agent: string, url: string) => Promise<boolean>;

/** The documents whose headers are set. */
const documentUrls = { urls: ['file://*/*', 'http://*/*', 'https://*/*'] };
/** The loads that are checked: documents and what they fetch, WebSockets included. */
const checkedUrls = { urls: [...documentUrls.urls, 'ws://*/*', 'wss://*/*'] };

/** Whether the http(s) or WebSocket URL `parsed` is on this machine; undefined for any other kind of URL. */
function isLoopback(parsed: URL): boolean | undefined {
	if (!/^(https?|wss?):$/.test(parsed.protocol)) {
		return undefined;
	}
	const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * Whether the http(s) URL `parsed` is on the local network: a private or link-local address, or an
 * mDNS name. A server the agent started on this machine answers at these too (its LAN address, its
 * `.local` name), so a page from one may be the agent's own work as much as one from localhost.
 */
function isNearby(parsed: URL): boolean {
	const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
		return /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
	}
	return host.endsWith('.local') || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}

function parse(url: string): URL | undefined {
	try {
		return new URL(url);
	} catch {
		return undefined;
	}
}

/** Whether `url` is a page the agent could have written, or a server it could have started: a file, or a site on this machine. */
function isLocalPage(url: string): boolean {
	if (url.startsWith('file:')) {
		return true;
	}
	const parsed = parse(url);
	return parsed !== undefined && isLoopback(parsed) === true;
}

/**
 * Whether the page at `url` is a site's own: one that loaded over http(s) from
 * a machine beyond the local network, or a `blob:` page such a site made. Anything else (no
 * address yet, `about:`, a `blob:` or `data:` page of a local page) is not.
 */
function isSitePage(url: string): boolean {
	const parsed = parse(url.startsWith('blob:') ? url.slice('blob:'.length) : url);
	return parsed !== undefined && /^https?:$/.test(parsed.protocol) && isLoopback(parsed) === false && !isNearby(parsed);
}

/** Whether the document at `url` may be the agent's own work: a local page, or one from the local network. Reaching the latter is still asked about. */
function mayBeAgentsOwn(url: string): boolean {
	const parsed = parse(url);
	return isLocalPage(url) || (parsed !== undefined && /^https?:$/.test(parsed.protocol) && isNearby(parsed));
}

/**
 * Where a page's content comes from: its address, or for a page that has none
 * yet (a popup its opener writes into) the address of the page that opened it.
 */
function contentUrl(webContents: Electron.WebContents): string {
	const url = webContents.getURL();
	return url && !url.startsWith('about:') ? url : webContents.opener?.url || url;
}

/** The site a WebSocket reaches, as the http(s) address the extension knows sites by. */
function siteUrl(url: string): string {
	return url.replace(/^ws(s?):/i, 'http$1:');
}

/** How many navigations' redirects are followed at once; older ones have long finished. */
const maxFollowed = 64;

/** What an agent's local documents may not do: start workers, whose loads nothing here sees. */
const agentDocumentPolicy = 'worker-src \'none\'';

export class GeminiAgentFiles {

	/** The browser's pages, by webContents id. */
	private readonly views = new Map<number, BrowserView>();
	/** Sessions that hold or held a Gemini agent's page. */
	private readonly agentSessions = new WeakSet<Electron.Session>();
	/** Upstream's network filter, for each Agent session whose network policy is on. */
	private readonly networkFilters = new WeakMap<Electron.Session, RequestListener>();
	/** The latest navigations of pages with no address yet that were let through, by request id: their redirects follow. */
	private readonly followed = new Set<number>();
	/** The session's own reads of files it serves, by session and URL, while they run. */
	private readonly ownReads = new WeakMap<Electron.Session, Map<string, object[]>>();

	constructor(private readonly ask: GeminiAgentFileQuestion) { }

	/** Watches a page of the browser until it closes, before it loads anything. */
	track(view: BrowserView): void {
		const id = view.webContents.id;
		const session = view.session.electronSession;
		this.views.set(id, view);
		const mark = () => {
			if (geminiAgentOf(view.owner) !== undefined) {
				this.agentSessions.add(session);
			}
		};
		mark();
		const ownerChanges = view.onDidChangeOwner(mark);
		Event.once(view.onDidClose)(() => {
			ownerChanges.dispose();
			this.views.delete(id);
		});
	}

	/** Sets `session`'s listeners, keeping the network filter it has. */
	listen(session: Electron.Session): void {
		const filter = this.networkFilters.get(session);
		const check: RequestListener = (details, callback) => {
			this.mayLoad(session, details).then(allowed => callback({ cancel: !allowed }), () => callback({ cancel: true }));
		};
		if (filter) {
			// The network filter lets every file through (IAgentNetworkFilterService.isUriAllowed), so files skip it; a site is checked here first, then by the filter.
			session.webRequest.onBeforeRequest((details, callback) => details.url.startsWith('file:') ? check(details, callback) : check(details, response => response.cancel ? callback(response) : filter(details, callback)));
		} else {
			session.webRequest.onBeforeRequest(checkedUrls, check);
		}
		session.webRequest.onHeadersReceived(documentUrls, (details, callback) => callback(this.headers(details)));
	}

	/** Upstream's network filter for an Agent session, or `null` when its policy is off. */
	setNetworkFilter(session: Electron.Session, filter: RequestListener | null): void {
		if (filter) {
			this.networkFilters.set(session, filter);
		} else {
			this.networkFilters.delete(session);
		}
		this.listen(session);
	}

	/** Runs `read`, the session's own read of the file it serves at `url`, which the check lets through. */
	async readOwn<T>(session: Electron.Session, url: string, read: () => Promise<T>): Promise<T> {
		let reads = this.ownReads.get(session);
		if (!reads) {
			reads = new Map();
			this.ownReads.set(session, reads);
		}
		const token = {};
		reads.set(url, [...reads.get(url) ?? [], token]);
		try {
			return await read();
		} finally {
			const left = (reads.get(url) ?? []).filter(t => t !== token);
			if (left.length) {
				reads.set(url, left);
			} else {
				reads.delete(url);
			}
		}
	}

	private async mayLoad(session: Electron.Session, details: Electron.OnBeforeRequestListenerDetails): Promise<boolean> {
		const view = details.webContentsId !== undefined ? this.views.get(details.webContentsId) : undefined;
		if (!details.url.startsWith('file:')) {
			if (details.webContentsId === undefined && this.agentSessions.has(session) && !isLocalPage(details.url)) {
				// A service worker's fetch, with no page to ask for: nothing beyond this machine.
				return false;
			}
			return this.mayReach(view, details);
		}
		if (view) {
			const agent = geminiAgentOf(view.owner);
			return agent === undefined || this.ask(view.host.windowId, agent, details.url);
		}
		if (details.webContentsId === undefined && this.takeOwnRead(session, details.url)) {
			return true;
		}
		// A service worker, or a page this has not seen: nobody to ask.
		return !this.agentSessions.has(session);
	}

	/**
	 * Whether a page may reach a site: a load of another site by an agent's
	 * local page is asked about, since the page may be the agent's own work and
	 * the browser's cookies go with the request. The page's own navigation is
	 * held the same way: the extension answers for a site the user already let
	 * the agent see, which a navigation the agent asked for has arranged before
	 * the load starts, and a page that sends itself to any other site is
	 * stopped before the request leaves. Where a page on an allowed site goes
	 * is the extension's to check once the page is there. A page is on a site
	 * only once it has loaded from one ({@link isSitePage}).
	 */
	private async mayReach(view: BrowserView | undefined, details: Electron.OnBeforeRequestListenerDetails): Promise<boolean> {
		const agent = view ? geminiAgentOf(view.owner) : undefined;
		if (!view || agent === undefined || isLocalPage(details.url)) {
			return true;
		}
		const page = contentUrl(view.webContents);
		if (isSitePage(page)) {
			return true;
		}
		const follows = details.resourceType === 'mainFrame' && typeof details.id === 'number' && !isLocalPage(page);
		if (follows && this.followed.has(details.id)) {
			return true;
		}
		const allowed = await this.ask(view.host.windowId, agent, siteUrl(details.url));
		if (allowed && follows) {
			this.followed.add(details.id);
			if (this.followed.size > maxFollowed) {
				this.followed.delete(this.followed.values().next().value!);
			}
		}
		return allowed;
	}

	private takeOwnRead(session: Electron.Session, url: string): boolean {
		const reads = this.ownReads.get(session)?.get(url);
		if (!reads?.length) {
			return false;
		}
		reads.shift();
		return true;
	}

	private headers(details: Electron.OnHeadersReceivedListenerDetails): Electron.HeadersReceivedResponse {
		const view = details.webContentsId !== undefined ? this.views.get(details.webContentsId) : undefined;
		if (!view || geminiAgentOf(view.owner) === undefined || !mayBeAgentsOwn(details.url)) {
			// A page on a site the user allowed keeps its workers, as in any browser.
			return {};
		}
		const headers = { ...details.responseHeaders };
		const name = Object.keys(headers).find(key => key.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
		headers[name] = [...headers[name] ?? [], agentDocumentPolicy];
		return { responseHeaders: headers };
	}
}

/** How long a window has to answer; a load nobody answers for is refused. */
const answerTimeoutMs = 10_000;

const pendingAnswers = new Map<number, { readonly window: Electron.WebContents; readonly resolve: (allowed: boolean) => void }>();
let lastQuestion = 0;
let listeningForAnswers = false;

function onAnswer(event: Electron.IpcMainEvent, id: unknown, allowed: unknown): void {
	const pending = typeof id === 'number' ? pendingAnswers.get(id) : undefined;
	if (pending && pending.window === event.sender) {
		pendingAnswers.delete(id as number);
		pending.resolve(allowed === true);
	}
}

const askWindow: GeminiAgentFileQuestion = (windowId, agent, url) => {
	const window = electron.BrowserWindow.fromId(windowId);
	if (!window || window.isDestroyed()) {
		return Promise.resolve(false);
	}
	if (!listeningForAnswers) {
		listeningForAnswers = true;
		validatedIpcMain.on(GeminiAgentFileAnswerChannel, onAnswer);
	}
	const id = ++lastQuestion;
	return new Promise<boolean>(resolve => {
		const timeout = setTimeout(() => {
			pendingAnswers.delete(id);
			resolve(false);
		}, answerTimeoutMs);
		pendingAnswers.set(id, {
			window: window.webContents, resolve: allowed => {
				clearTimeout(timeout);
				resolve(allowed);
			}
		});
		const request: IGeminiAgentFileRequest = { id, agent, url };
		window.webContents.send(GeminiAgentFileRequestChannel, request);
	});
};

export const geminiAgentFiles = new GeminiAgentFiles(askWindow);
