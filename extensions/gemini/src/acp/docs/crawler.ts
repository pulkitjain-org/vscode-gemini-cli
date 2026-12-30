/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Fetches a documentation source's pages, in the extension host, so the
// machine's proxy, VPN and certificates apply. It finds the pages the way a
// site offers them: `llms-full.txt` (the whole docs as Markdown), then
// `llms.txt` (a list of pages), then the sitemap, and only then by following
// links under the address. It keeps to the address's path, honours
// robots.txt, asks for each page again only if it changed (ETag and
// Last-Modified), and stops at its limits. Pages go to the indexer process
// in batches, which converts and stores them.
//
// It runs with the user's network access (VPN included), so it only goes
// where it was sent: redirects are followed by hand, each hop checked against
// gemini.docs.allowedDomains and the source's scope (a site's own files, such
// as llms.txt and sitemaps, stay on the origin asked), sitemaps named by
// robots.txt or a sitemap index likewise, and no request goes to a private or
// loopback address unless the source's own address is one. A request connects
// to the address its host was checked at, not to whatever the name resolves to
// a moment later. Bodies are read through a byte cap, whatever the server says
// their length is.

import { lookup as systemLookup, promises as dns } from 'node:dns';
// `http` and `https` by these names, not `node:http` and `node:https`: the
// editor gives extensions its own copies of the two under exactly these
// names, with the proxy and the certificates of the user's settings and
// system. The prefixed names load Node's own, and behind a proxy that must
// be used every fetch would fail.
import * as http from 'http';
import * as https from 'https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { DocsPage } from '../index/indexerProtocol';
import { domainAllowed, type DocsScope } from './docsProtocol';

export { domainAllowed };

export interface CrawlOptions {
	readonly url: string;
	readonly scope: DocsScope;
	readonly maxPages: number;
	/** Each page's validators from the last fetch, by URL. */
	readonly validators: Readonly<Record<string, { readonly etag?: string; readonly lastModified?: string }>>;
	/**
	 * Sends one request, following no redirect. `addresses` are the ones the
	 * host was checked at: the connection must go to one of them.
	 * `pinnedFetch` unless a test gives its own.
	 */
	readonly fetch?: CrawlFetch;
	/** Whether a site may be fetched from, per `gemini.docs.allowedDomains`. */
	readonly allowedHost?: (host: string) => boolean;
	readonly onBatch: (pages: readonly DocsPage[], unchanged: readonly string[]) => Promise<void>;
	readonly signal?: AbortSignal;
	/** Between requests to the site. */
	readonly delayMs?: number;
	readonly concurrency?: number;
	readonly maxBytes?: number;
	readonly maxDepth?: number;
	readonly userAgent?: string;
	/** The addresses a host name resolves to; `dns.lookup` unless a test gives its own. */
	readonly lookup?: (host: string) => Promise<readonly string[]>;
}

export type CrawlFetch = (url: string, init: { readonly headers: Record<string, string>; readonly redirect: 'manual'; readonly signal: AbortSignal }, addresses?: readonly string[]) => Promise<Response>;

export type CrawlMode = 'page' | 'llms-full' | 'llms' | 'sitemap' | 'links';

export interface CrawlResult {
	readonly mode: CrawlMode;
	readonly fetched: number;
	readonly unchanged: number;
	readonly failed: number;
	readonly blockedByRobots: number;
	/** Why nothing could be fetched, for the Index page. */
	readonly error?: string;
}

const batchSize = 20;
/** A batch is sent once its pages hold this much, however few they are: one IPC message stays small. */
const batchBytes = 8 * 1024 * 1024;
const maxPageBytes = 5 * 1024 * 1024;
const maxRedirects = 5;
const defaultMaxBytes = 50 * 1024 * 1024;
const timeoutMs = 20_000;
const maxSitemaps = 10;
const signInPath = /(?:^|[/._-])(?:login|log-in|signin|sign-in|sso|auth|oauth|saml|idp)(?:$|[/._-])/i;

class CrawlError extends Error { }

/** Where one crawl may send requests: allowed hosts, and no private address unless the source is at one. */
interface Reach {
	readonly start: URL;
	/** Whether a URL may be asked for at all. */
	readonly may: (url: URL) => Promise<boolean>;
	/** The addresses a URL's host was checked at; none for an IP address or a name that didn't resolve here. */
	readonly addresses: (url: URL) => Promise<readonly string[] | undefined>;
}

export async function crawl(options: CrawlOptions): Promise<CrawlResult> {
	const start = new URL(options.url);
	if (start.protocol !== 'https:' && start.protocol !== 'http:') {
		throw new CrawlError('Only http and https addresses can be fetched.');
	}
	if (options.allowedHost && !options.allowedHost(start.hostname)) {
		throw new CrawlError(`${start.hostname} is not in gemini.docs.allowedDomains.`);
	}
	const reach = await reachOf(start, options);
	const scope = scopeOf(start, options.scope);
	const robots = options.scope === 'page' ? { allowed: () => true, sitemaps: [] } : await readRobots(start.origin, options, reach);
	const queue: { url: string; depth: number }[] = [];
	const seen = new Set<string>();
	const enqueue = (url: string, depth: number) => {
		const clean = withoutFragment(url);
		if (clean && !seen.has(clean) && scope(clean)) {
			seen.add(clean);
			queue.push({ url: clean, depth });
		}
	};

	let mode: CrawlMode = 'page';
	if (options.scope !== 'page') {
		const discovered = await discover(start, scope, robots.sitemaps, options, reach);
		mode = discovered.mode;
		if (discovered.full) {
			await options.onBatch([discovered.full], []);
			return { mode, fetched: 1, unchanged: 0, failed: 0, blockedByRobots: 0 };
		}
		for (const url of discovered.urls) {
			enqueue(url, 0);
		}
	}
	if (!queue.length) {
		// No list of pages: start at the address and follow its links.
		mode = options.scope === 'page' ? 'page' : 'links';
		const first = withoutFragment(start.href)!;
		seen.add(first);
		queue.push({ url: first, depth: 0 });
	}

	const pages: DocsPage[] = [];
	const unchanged: string[] = [];
	let fetched = 0;
	let unchangedCount = 0;
	let failed = 0;
	let blocked = 0;
	let bytes = 0;
	let batched = 0;
	let firstError: string | undefined;
	let handled = 0;
	const flush = async (force: boolean) => {
		if (pages.length >= batchSize || batched >= batchBytes || unchanged.length >= batchSize * 5 || (force && (pages.length || unchanged.length))) {
			batched = 0;
			await options.onBatch(pages.splice(0), unchanged.splice(0));
		}
	};
	const maxBytes = options.maxBytes ?? defaultMaxBytes;
	const maxDepth = options.maxDepth ?? 4;
	const delayMs = options.delayMs ?? 250;

	const visit = async ({ url, depth }: { readonly url: string; readonly depth: number }) => {
		if (!robots.allowed(new URL(url).pathname)) {
			blocked++;
			return;
		}
		handled++;
		const validators = options.validators[url];
		let fetchedPage: Fetched;
		try {
			fetchedPage = await request(options, reach, url, {
				...validators?.etag ? { 'If-None-Match': validators.etag } : {},
				...validators?.lastModified ? { 'If-Modified-Since': validators.lastModified } : {},
			}, scope);
		} catch (err) {
			failed++;
			firstError ??= `${url}: ${err instanceof Error ? err.message : String(err)}`;
			return;
		} finally {
			if (delayMs) {
				await new Promise(resolve => setTimeout(resolve, delayMs));
			}
		}
		if (fetchedPage.kind === 'sign-in') {
			failed++;
			firstError ??= 'Sign-in needed: the page redirected to a sign-in form. Pages behind a sign-in aren\'t supported yet.';
			return;
		}
		if (fetchedPage.kind === 'outside') {
			failed++;
			firstError ??= `${url}: redirected to ${fetchedPage.to}, outside this source`;
			return;
		}
		const response = fetchedPage.response;
		if (response.status === 304) {
			unchangedCount++;
			unchanged.push(url);
			await flush(false);
			return;
		}
		if (!response.ok) {
			failed++;
			firstError ??= `${url}: HTTP ${response.status}`;
			return;
		}
		const type = pageType(response.headers.get('content-type'), url);
		const length = Number(response.headers.get('content-length') ?? 0);
		if (!type || length > maxPageBytes) {
			await response.body?.cancel().catch(() => undefined);
			return;
		}
		const read = await readCapped(response, maxPageBytes).catch(() => undefined);
		if (!read) {
			return;
		}
		const body = read.text;
		bytes += read.bytes;
		batched += read.bytes;
		fetched++;
		pages.push({ url, body, type, etag: response.headers.get('etag') ?? undefined, lastModified: response.headers.get('last-modified') ?? undefined });
		if (mode === 'links' && type === 'html' && depth < maxDepth) {
			for (const link of extractLinks(body, fetchedPage.url)) {
				enqueue(link, depth + 1);
			}
		}
		await flush(false);
	};
	// Pages being fetched now, and the workers waiting for one of them: a page in flight may add links to an empty queue.
	// A worker that left on finding the queue empty left the rest of the crawl to the other, one request at a time: the
	// second always did, since the first was still fetching the start page.
	let visiting = 0;
	const waiting: (() => void)[] = [];
	const worker = async () => {
		while (handled < options.maxPages && bytes < maxBytes && !options.signal?.aborted) {
			const next = queue.shift();
			if (!next) {
				if (!visiting) {
					break;
				}
				await new Promise<void>(resolve => waiting.push(resolve));
				continue;
			}
			visiting++;
			try {
				await visit(next);
			} finally {
				visiting--;
				waiting.splice(0).forEach(resume => resume());
			}
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 2) }, worker));
	await flush(true);
	const error = fetched + unchangedCount === 0 ? firstError ?? (blocked ? 'robots.txt does not allow fetching these pages.' : 'No pages could be fetched.') : undefined;
	return { mode, fetched, unchanged: unchangedCount, failed, blockedByRobots: blocked, ...error ? { error } : {} };
}

/** Whether a URL is within the source: same site, and under the address's path unless the whole site was asked for. */
export function scopeOf(start: URL, scope: DocsScope): (url: string) => boolean {
	const lastSegment = start.pathname.slice(start.pathname.lastIndexOf('/') + 1);
	// "/docs/intro.html" is a page in /docs/; "/reference" is a folder of pages.
	const base = scope === 'site' ? '/' : /\.[a-z0-9]+$/i.test(lastSegment) ? start.pathname.slice(0, start.pathname.lastIndexOf('/') + 1) : start.pathname;
	const prefix = base.endsWith('/') ? base : `${base}/`;
	const exact = withoutFragment(start.href);
	return url => {
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return false;
		}
		if (scope === 'page') {
			return withoutFragment(parsed.href) === exact;
		}
		return parsed.origin === start.origin && (parsed.pathname === base || parsed.pathname.startsWith(prefix)) && !/\.(?:png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|mp4|woff2?|css|js|json|xml)$/i.test(parsed.pathname);
	};
}

async function discover(start: URL, inScope: (url: string) => boolean, robotsSitemaps: readonly string[], options: CrawlOptions, reach: Reach): Promise<{ mode: CrawlMode; urls: string[]; full?: DocsPage }> {
	const dir = start.pathname.endsWith('/') ? start.pathname : `${start.pathname}/`;
	// A list of pages at the address, else the site's, filtered to the address.
	const roots = options.scope === 'site' ? ['/'] : dir === '/' ? [dir] : [dir, '/'];
	// The whole docs in one file, only at the address itself: the site's own would cover more than was asked.
	const fullUrl = `${start.origin}${options.scope === 'site' ? '/' : dir}llms-full.txt`;
	const full = await tryText(options, reach, fullUrl);
	if (full) {
		return { mode: 'llms-full', urls: [], full: { url: fullUrl, body: full.body, type: 'markdown', etag: full.etag, lastModified: full.lastModified } };
	}
	for (const root of roots) {
		const list = await tryText(options, reach, `${start.origin}${root}llms.txt`);
		if (list) {
			const urls = markdownLinks(list.body, `${start.origin}${root}`).filter(inScope);
			if (urls.length) {
				return { mode: 'llms', urls };
			}
		}
	}
	// A sitemap named by robots.txt or a sitemap index is fetched only from a host the source may reach.
	const allowedSitemap = (url: string) => {
		try {
			const parsed = new URL(url);
			return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && (!options.allowedHost || options.allowedHost(parsed.hostname));
		} catch {
			return false;
		}
	};
	const listed = robotsSitemaps.filter(allowedSitemap);
	const sitemaps = listed.length ? [...listed] : [`${start.origin}/sitemap.xml`];
	const urls: string[] = [];
	for (let i = 0; i < sitemaps.length && i < maxSitemaps; i++) {
		const map = await tryText(options, reach, sitemaps[i]);
		if (!map) {
			continue;
		}
		const locs = [...map.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => decodeXml(m[1]));
		if (/<sitemapindex/i.test(map.body)) {
			sitemaps.push(...locs.filter(loc => !sitemaps.includes(loc) && allowedSitemap(loc)));
		} else {
			urls.push(...locs.filter(inScope));
		}
	}
	return urls.length ? { mode: 'sitemap', urls: [...new Set(urls)] } : { mode: 'links', urls: [] };
}

/** A site's own file (llms.txt, a sitemap, robots.txt): a redirect leaving the origin asked means the site has no such file. */
async function tryText(options: CrawlOptions, reach: Reach, url: string): Promise<{ body: string; etag?: string; lastModified?: string } | undefined> {
	try {
		const origin = new URL(url).origin;
		const fetched = await request(options, reach, url, {}, next => new URL(next).origin === origin);
		if (fetched.kind !== 'response') {
			return undefined;
		}
		const response = fetched.response;
		const type = response.headers.get('content-type') ?? '';
		if (!response.ok || /text\/html/i.test(type)) {
			// A site that answers every path with its HTML app has no such file.
			await response.body?.cancel().catch(() => undefined);
			return undefined;
		}
		const read = await readCapped(response, maxPageBytes * 2);
		return read ? { body: read.text, etag: response.headers.get('etag') ?? undefined, lastModified: response.headers.get('last-modified') ?? undefined } : undefined;
	} catch {
		return undefined;
	}
}

type Fetched =
	| { readonly kind: 'response'; readonly response: Response; readonly url: string }
	| { readonly kind: 'sign-in' }
	| { readonly kind: 'outside'; readonly to: string };

/**
 * Asks for `url`, following up to five redirects by hand: each hop must be
 * one the crawl may reach and, for a page, within `scope`. A redirect to a
 * sign-in form is reported as such.
 */
async function request(options: CrawlOptions, reach: Reach, url: string, headers: Record<string, string>, scope?: (url: string) => boolean): Promise<Fetched> {
	let current = new URL(url);
	for (let hop = 0; ; hop++) {
		if (!await reach.may(current)) {
			return { kind: 'outside', to: current.href };
		}
		const timeout = AbortSignal.timeout(timeoutMs);
		const response = await (options.fetch ?? pinnedFetch)(current.href, {
			headers: { 'User-Agent': options.userAgent ?? 'GeminiCode-Docs', Accept: 'text/html,text/markdown,text/plain;q=0.9,*/*;q=0.5', ...headers },
			redirect: 'manual',
			signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
		}, await reach.addresses(current));
		const location = response.headers.get('location');
		if (response.status < 300 || response.status >= 400 || response.status === 304 || !location) {
			return { kind: 'response', response, url: current.href };
		}
		await response.body?.cancel().catch(() => undefined);
		if (hop >= maxRedirects) {
			throw new Error('too many redirects');
		}
		let next: URL;
		try {
			next = new URL(location, current);
		} catch {
			throw new Error(`a redirect to ${location}, which is not an address`);
		}
		if (isSignIn(next, reach.start)) {
			return { kind: 'sign-in' };
		}
		if (scope && !scope(next.href)) {
			return { kind: 'outside', to: next.href };
		}
		current = next;
	}
}

/**
 * A response's body as text, read until `maxBytes` and no further: the
 * stream is cancelled past the cap, so a server that sends no length (or a
 * false one) can't make the crawler hold more. Undefined when it was cut.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<{ readonly text: string; readonly bytes: number } | undefined> {
	const reader = response.body?.getReader();
	if (!reader) {
		return { text: '', bytes: 0 };
	}
	const decoder = new TextDecoder();
	let text = '';
	let bytes = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		bytes += value.byteLength;
		if (bytes > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		text += decoder.decode(value, { stream: true });
	}
	return { text: text + decoder.decode(), bytes };
}

async function readRobots(origin: string, options: CrawlOptions, reach: Reach): Promise<{ allowed: (pathname: string) => boolean; sitemaps: string[] }> {
	const robots = await tryText(options, reach, `${origin}/robots.txt`);
	return robots ? parseRobots(robots.body) : { allowed: () => true, sitemaps: [] };
}

/**
 * Where the crawl may go: http and https, allowed hosts, and no private,
 * loopback or link-local address unless the source's own address is one
 * (documentation on the company network). Host names are resolved once each,
 * and the requests to a host go to the addresses that were checked.
 */
async function reachOf(start: URL, options: CrawlOptions): Promise<Reach> {
	const lookup = options.lookup ?? (async (host: string) => (await dns.lookup(host, { all: true })).map(entry => entry.address));
	const resolved = new Map<string, Promise<Resolved>>();
	const resolve = (host: string) => {
		let found = resolved.get(host);
		if (!found) {
			found = resolveHost(host, lookup);
			resolved.set(host, found);
		}
		return found;
	};
	const privateAllowed = (await resolve(start.hostname)).isPrivate;
	return {
		start,
		may: async url => (url.protocol === 'https:' || url.protocol === 'http:')
			&& (!options.allowedHost || options.allowedHost(url.hostname))
			&& (privateAllowed || !(await resolve(url.hostname)).isPrivate),
		addresses: async url => (await resolve(url.hostname)).addresses,
	};
}

interface Resolved {
	/** Whether the host is, or resolves to, a private, loopback or link-local address. */
	readonly isPrivate: boolean;
	/** What the name resolved to, when it is a name and it resolved. */
	readonly addresses?: readonly string[];
}

/** A host's addresses and whether any is private. A name that doesn't resolve is left to the request to fail. */
async function resolveHost(host: string, lookup: (host: string) => Promise<readonly string[]>): Promise<Resolved> {
	const name = host.replace(/^\[|\]$/g, '').toLowerCase();
	if (name === 'localhost' || name.endsWith('.localhost')) {
		return { isPrivate: true };
	}
	if (isIP(name)) {
		return { isPrivate: isPrivateAddress(name) };
	}
	try {
		const addresses = (await lookup(name)).filter(address => isIP(address) !== 0);
		return { isPrivate: addresses.some(isPrivateAddress), ...addresses.length ? { addresses } : {} };
	} catch {
		return { isPrivate: false };
	}
}

/**
 * One GET with Node's own http, which takes the addresses to connect to:
 * `addresses` answer the lookup of the URL's host, so a name that resolves
 * elsewhere between the check and the request still gets the checked address.
 * The Host header and the TLS server name stay the URL's host. Redirects are
 * not followed. Through a proxy the proxy resolves the name, and nothing here
 * can hold it to an address.
 */
export const pinnedFetch: CrawlFetch = (url, init, addresses) => new Promise<Response>((resolve, reject) => {
	const target = new URL(url);
	const request = (target.protocol === 'https:' ? https : http).request(target, {
		method: 'GET',
		headers: { ...init.headers, 'Accept-Encoding': 'gzip, deflate, br' },
		signal: init.signal,
		...addresses?.length ? { lookup: pinnedLookup(target.hostname, addresses) } : {},
	}, incoming => {
		const status = incoming.statusCode ?? 502;
		const headers = new Headers();
		for (const [name, value] of Object.entries(incoming.headers)) {
			for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
				headers.append(name, one);
			}
		}
		const encoding = (incoming.headers['content-encoding'] ?? '').trim().toLowerCase();
		const unpack = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : undefined;
		// A redirect's body is never read, and these statuses have none.
		if (status < 200 || status === 204 || status === 205 || (status >= 300 && status < 400)) {
			incoming.resume();
			resolve(new Response(null, { status: status < 200 ? 502 : status, headers }));
			return;
		}
		if (unpack) {
			headers.delete('content-encoding');
			headers.delete('content-length');
		}
		// A broken body ends the stream with its error, which the reader of the body gets.
		const body = unpack ? pipeline(incoming, unpack, () => undefined) : incoming;
		resolve(new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers }));
	});
	request.on('error', reject);
	request.end();
});

/** A lookup that answers `host` with `addresses` and nothing else; any other name (a proxy's) resolves as usual. */
function pinnedLookup(host: string, addresses: readonly string[]): LookupFunction {
	const entries = addresses.map(address => ({ address, family: isIP(address) }));
	return (hostname, options, callback) => {
		if (hostname.toLowerCase() !== host.toLowerCase()) {
			systemLookup(hostname, options, callback);
			return;
		}
		const wanted = entries.filter(entry => !options.family || entry.family === options.family);
		const answer = wanted.length ? wanted : entries;
		if (options.all) {
			callback(null, answer);
		} else {
			callback(null, answer[0].address, answer[0].family);
		}
	};
}

/**
 * The addresses no public source may send the crawler to: private, loopback,
 * link-local, shared (CGNAT) and unspecified ranges, their IPv6 forms, and
 * the NAT64 prefix, through which an IPv6 address names an IPv4 one. An
 * IPv4-mapped IPv6 address, in either spelling (`::ffff:127.0.0.1`,
 * `::ffff:7f00:1`, as the URL parser writes it), is checked as its IPv4 address.
 */
const privateRanges = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) {
	privateRanges.addSubnet(address, prefix, 'ipv4');
}
privateRanges.addAddress('::', 'ipv6');
privateRanges.addAddress('::1', 'ipv6');
privateRanges.addSubnet('fc00::', 7, 'ipv6');
privateRanges.addSubnet('fe80::', 10, 'ipv6');
privateRanges.addSubnet('64:ff9b::', 96, 'ipv6');

/** Whether an IP address is private, loopback, link-local, shared (CGNAT), unspecified, or an IPv6 form of one. */
export function isPrivateAddress(address: string): boolean {
	const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
	const version = isIP(ip);
	return version !== 0 && privateRanges.check(ip, version === 4 ? 'ipv4' : 'ipv6');
}

/** robots.txt rules for this fetcher (its own group, else `*`): the longest matching rule wins, Allow on a tie. */
export function parseRobots(text: string, agent = 'geminicode'): { allowed: (pathname: string) => boolean; sitemaps: string[] } {
	const groups: { agents: string[]; rules: { allow: boolean; pattern: string }[] }[] = [];
	const sitemaps: string[] = [];
	let current: (typeof groups)[number] | undefined;
	let lastWasAgent = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/#.*$/, '').trim();
		const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
		if (!match) {
			continue;
		}
		const key = match[1].toLowerCase();
		const value = match[2].trim();
		if (key === 'sitemap') {
			sitemaps.push(value);
			continue;
		}
		if (key === 'user-agent') {
			if (!current || !lastWasAgent) {
				current = { agents: [], rules: [] };
				groups.push(current);
			}
			current.agents.push(value.toLowerCase());
			lastWasAgent = true;
			continue;
		}
		lastWasAgent = false;
		if (current && (key === 'allow' || key === 'disallow') && value) {
			current.rules.push({ allow: key === 'allow', pattern: value });
		}
	}
	const own = groups.filter(g => g.agents.some(a => a !== '*' && agent.includes(a)));
	const rules = (own.length ? own : groups.filter(g => g.agents.includes('*'))).flatMap(g => g.rules);
	const compiled = rules.map(rule => ({ ...rule, regex: new RegExp(`^${rule.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`) }));
	return {
		sitemaps,
		allowed: pathname => {
			let best: { allow: boolean; length: number } | undefined;
			for (const rule of compiled) {
				if (rule.regex.test(pathname) && (!best || rule.pattern.length > best.length || (rule.pattern.length === best.length && rule.allow))) {
					best = { allow: rule.allow, length: rule.pattern.length };
				}
			}
			return best?.allow ?? true;
		},
	};
}

/** Links in an HTML page, absolute, for following links when a site offers no list. */
function extractLinks(html: string, base: string): string[] {
	const links = new Set<string>();
	for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
		const href = decodeXml(match[1] ?? match[2] ?? match[3] ?? '');
		try {
			const url = new URL(href, base);
			if (url.protocol === 'http:' || url.protocol === 'https:') {
				links.add(withoutFragment(url.href)!);
			}
		} catch {
			// Not a URL.
		}
	}
	return [...links];
}

/** Links in Markdown (an llms.txt), absolute. */
export function markdownLinks(markdown: string, base: string): string[] {
	const links: string[] = [];
	for (const match of markdown.matchAll(/\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
		try {
			links.push(withoutFragment(new URL(match[1], base).href)!);
		} catch {
			// Not a URL.
		}
	}
	return [...new Set(links)];
}


function isSignIn(final: URL, start: URL): boolean {
	return signInPath.test(final.pathname) || (final.hostname !== start.hostname && /(?:login|signin|auth|sso|okta|accounts)\./i.test(final.hostname));
}

function pageType(contentType: string | null, url: string): DocsPage['type'] | undefined {
	const type = (contentType ?? '').toLowerCase();
	if (type.includes('text/html') || type.includes('application/xhtml')) {
		return 'html';
	}
	if (type.includes('markdown') || /\.(?:md|mdx|markdown)$/i.test(new URL(url).pathname)) {
		return 'markdown';
	}
	if (type.includes('text/plain')) {
		return /\.txt$/i.test(new URL(url).pathname) ? 'markdown' : 'text';
	}
	return undefined;
}

function withoutFragment(url: string): string | undefined {
	try {
		const parsed = new URL(url);
		parsed.hash = '';
		return parsed.href;
	} catch {
		return undefined;
	}
}

function decodeXml(text: string): string {
	return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'');
}
