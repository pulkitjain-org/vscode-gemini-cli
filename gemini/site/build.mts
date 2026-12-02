/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Builds the GeminiCode site for GitHub Pages from the latest GitHub Release:
// `index.html` (the landing page), `notes/<version>.html` for every published
// release and `notes.html` for the latest (rendered from the markdown written in
// the release, each with a `.md` copy beside it),
// `docs/` (the user docs, from gemini/docs/guide/, see docs.mts), and
// `latest.json`, which the app's update notice reads. Run on every release and
// on changes to this folder or the guide (.github/workflows/gemini-pages.yml).
//
// The landing page's sections are written out in `renderPage`; edit them by
// hand when the product changes, and keep every sentence true to
// gemini/README.md and gemini/docs/guide/. Its screenshots live in
// `gemini/site/media/`, each in a -dark and a -light copy (`mediaFiles`); a
// missing one leaves a labelled placeholder frame (see MEDIA-TODO.md).
// `site.css` holds the two palettes (Paper and Charcoal) as one token set,
// `landing.css` and `docs.css` each page's own parts; `page.mts` runs the theme
// switch, the reveals and the web fonts (`fonts.css`, loaded after the first
// paint), `landing.mts` the hero and the showcase card,
// `docs-page.mts` the docs' search, code copy and "On this page". The .mts
// files are served as plain JavaScript modules. The Geist, Geist Mono and
// Newsreader fonts in `gemini/site/fonts/` are served with the page. Each docs
// page and the release notes are also written as Markdown, which Copy as
// Markdown copies.
//
// Every page's <head> says what the page is to search engines, link previews and AI tools
// (`PageMeta`): a canonical address, Open Graph and Twitter tags with a preview image from
// `media/og/`, and schema.org JSON-LD. The build also writes `sitemap.xml`, `llms.txt` (what
// GeminiCode is, with links to the docs' Markdown) and `404.html`; check-seo.mts checks them.
//
//   node gemini/site/build.mts <out-dir>            # needs GITHUB_REPOSITORY, uses GITHUB_TOKEN if set
//   node gemini/site/build.mts <out-dir> --sample   # a made-up release, to preview the page
//   node gemini/site/build.mts <out-dir> --none     # the page before the first release

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { docGroups, docPages, featureIndex, markdownForCopy, renderMarkdown, type DocPage, type RenderedDoc } from './docs.mts';
import { featureMedia, featurePages, renderFeature } from './features.mts';

/** What `latest.json` holds. The app reads `version`, `url` and `notesUrl`; keep those stable. */
export interface LatestRelease {
	readonly schema: 1;
	/** Without the `v`, such as `0.1.0`; null before the first release. */
	readonly version: string | null;
	readonly name?: string;
	readonly publishedAt?: string;
	/** Whether the build is signed and notarized by Apple. */
	readonly signed?: boolean;
	/** The download page. */
	readonly url: string;
	/** The release on GitHub. */
	readonly notesUrl?: string;
	readonly downloads: {
		readonly 'darwin-arm64'?: { readonly name: string; readonly url: string; readonly size: number; readonly sha256?: string };
	};
}

interface GitHubAsset { readonly name: string; readonly browser_download_url: string; readonly size: number }
interface GitHubRelease {
	readonly tag_name: string;
	readonly draft?: boolean;
	readonly prerelease?: boolean;
	readonly name: string | null;
	readonly html_url: string;
	readonly published_at: string;
	readonly body?: string;
	readonly body_html?: string;
	readonly assets: readonly GitHubAsset[];
}

const siteDir = import.meta.dirname;
const guideDir = path.join(siteDir, '..', 'docs', 'guide');

/** The Code - OSS release and the Gemini CLI a build is made from, for llms.txt and the landing page's JSON-LD. */
const builtOn = {
	codeOss: (JSON.parse(fs.readFileSync(path.join(siteDir, '..', 'upstream.json'), 'utf8')) as { tag: string }).tag,
	cli: (JSON.parse(fs.readFileSync(path.join(siteDir, '..', '..', 'extensions', 'gemini', 'package.json'), 'utf8')) as { bundledCli: { version: string } }).bundledCli.version,
};

/**
 * Google Search Console's proof that the site is ours, on the landing page (the property's
 * address). It is public by design; keep it, or Search Console loses the site.
 */
const googleSiteVerification = 'jWfKW_dLBk62vzPu616ATIHNRtywScD-e8Ir5rktWXE';

/** The landing page's description, also the start of llms.txt. */
const siteDescription = 'GeminiCode is an open-source Mac code editor built on VS Code, with the Gemini CLI as its agent. Run Gemini agents side by side and review every change.';
const dmgPattern = /^GeminiCode-.+-arm64(-unsigned)?\.dmg$/;
/**
 * The landing page's screenshots in `media/`: `<name>-dark.webp` and
 * `<name>-light.webp`, with their pixel size. The showcase clip sits beside
 * them as `showcase-work-<theme>.mp4`. The docs' images are in `media/` and
 * `media/docs/`, named by the guide's Markdown.
 */
const mediaFiles = {
	'showcase-work': { width: 2000, height: 1250 },
	'showcase-review': { width: 2000, height: 1250 },
	'project-threads': { width: 2000, height: 1250 },
	'browser-page': { width: 2000, height: 1250 },
	'agents-pane': { width: 2000, height: 1250 },
	'agent-links': { width: 2000, height: 1250 },
	'agent-files': { width: 2000, height: 1250 },
	'fork-list': { width: 2000, height: 1250 },
	'mr-review-diff': { width: 2000, height: 1250 },
	'run-command': { width: 2000, height: 1250 },
	'reactions': { width: 2000, height: 1250 },
	'plan-review': { width: 2000, height: 1250 },
	'try-scm': { width: 2000, height: 1250 },
	'confluence-review': { width: 2000, height: 1250 },
} as const;
type Media = keyof typeof mediaFiles;

async function main(outDir: string | undefined, mode: string | undefined): Promise<void> {
	if (!outDir) {
		throw new Error('usage: build.mts <out-dir> [--sample | --none]');
	}
	const repo = process.env.GITHUB_REPOSITORY ?? 'pulkitjain-org/vscode-gemini-cli';
	const [owner, name] = repo.split('/');
	const pageUrl = `https://${owner.toLowerCase()}.github.io/${name}/`;
	const release = mode === '--sample' ? sampleRelease(repo) : mode === '--none' ? undefined : await fetchLatestRelease(repo);
	const latest = await toLatest(release, pageUrl);

	fs.mkdirSync(outDir, { recursive: true });
	// Every published release keeps a page of its own, notes/<version>.html; notes.html shows the latest.
	const releases = mode === '--sample' ? sampleReleases(repo) : mode === '--none' ? [] : await fetchReleases(repo);
	const allNotes: ReleaseNotes[] = [];
	for (const each of releases) {
		allNotes.push({ info: await releaseInfo(each, pageUrl), html: await copyNotesImages(each.body_html ?? '', outDir), body: each.body });
	}
	const latestNotes = allNotes.find(notes => notes.info.version === latest.version)
		?? (release && latest.version ? { info: latest, html: await copyNotesImages(release.body_html ?? '', outDir), body: release.body } : undefined);
	const mediaDir = path.join(siteDir, 'media');
	const available = new Set(fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir) : []);
	if (available.size) {
		fs.cpSync(mediaDir, path.join(outDir, 'media'), { recursive: true });
	}
	fs.mkdirSync(path.join(outDir, 'media'), { recursive: true });
	// The clips have no speech; this empty captions track says so to assistive technology.
	fs.writeFileSync(path.join(outDir, 'media', 'silent.vtt'), 'WEBVTT\n\nNOTE This clip has no speech.\n');
	fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify(latest, null, '\t') + '\n');
	fs.writeFileSync(path.join(outDir, 'index.html'), renderPage(latest, repo, available));
	fs.writeFileSync(path.join(outDir, 'notes.html'), renderNotesPage(latest, latestNotes, allNotes, repo, ''));
	fs.writeFileSync(path.join(outDir, 'notes.md'), notesMarkdown(latestNotes?.info ?? latest, latestNotes?.body));
	if (allNotes.length) {
		fs.mkdirSync(path.join(outDir, 'notes'), { recursive: true });
	}
	for (const notes of allNotes) {
		fs.writeFileSync(path.join(outDir, 'notes', `${notes.info.version}.html`), renderNotesPage(latest, notes, allNotes, repo, '../'));
		fs.writeFileSync(path.join(outDir, 'notes', `${notes.info.version}.md`), notesMarkdown(notes.info, notes.body));
	}
	writeDocs(outDir, latest, repo, pageUrl, mediaDir, await guideDates(repo));
	writeFeatures(outDir, latest, repo, mediaDir);
	fs.writeFileSync(path.join(outDir, '404.html'), renderNotFound(latest, repo));
	// Written last: they list what the pages above are.
	fs.writeFileSync(path.join(outDir, 'sitemap.xml'), sitemap(latest));
	fs.writeFileSync(path.join(outDir, 'llms.txt'), llmsText(latest, repo));
	for (const file of ['site.css', 'landing.css', 'docs.css', 'features.css', 'fonts.css']) {
		fs.copyFileSync(path.join(siteDir, file), path.join(outDir, file));
	}
	for (const script of ['page', 'landing', 'docs-page']) {
		fs.writeFileSync(path.join(outDir, `${script}.js`), toJavaScript(fs.readFileSync(path.join(siteDir, `${script}.mts`), 'utf8')));
	}
	fs.cpSync(path.join(siteDir, 'fonts'), path.join(outDir, 'fonts'), { recursive: true });
	fs.writeFileSync(path.join(outDir, 'icon.svg'), favicon());
	fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
	console.log(latest.version ? `Built the page for GeminiCode ${latest.version}.` : 'Built the page; there is no release yet.');
}

/**
 * sitemap.xml: every page layout() wrote that is its own canonical address and isn't marked
 * noindex, with when it last changed where that is known: the release notes from their release,
 * the docs pages from their Markdown's last commit.
 */
function sitemap(latest: LatestRelease): string {
	const urls = [...indexedPages].sort(([a], [b]) => a.localeCompare(b)).map(([at, modified]) => `\t<url><loc>${text(`${latest.url}${at}`)}</loc>${modified ? `<lastmod>${modified}</lastmod>` : ''}</url>`);
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * llms.txt (llmstxt.org): what GeminiCode is in a few plain lines, then links to the docs as
 * Markdown and to the feature pages, for AI tools that answer questions about it.
 */
function llmsText(latest: LatestRelease, repo: string): string {
	const c = context(latest, repo);
	const site = c.siteUrl;
	const facts = [
		'Runs on: a Mac with Apple silicon, macOS 26 or later. Windows, Linux and Intel Macs can build it from source.',
		'Needs: a Google account with a Gemini Code Assist license, and a Google Cloud project to bill usage to.',
		`Built on: Code - OSS ${builtOn.codeOss} (VS Code's open-source core), with Gemini CLI ${builtOn.cli} included and run over the Agent Client Protocol.`,
		'License: MIT. Not affiliated with or endorsed by Microsoft or Google.',
		...c.version && c.dmg ? [`Latest version: ${c.version}${c.releasedLong ? `, released ${c.releasedLong}` : ''}. Download: ${c.dmg.url}`] : [],
		`Source: ${c.repoUrl}`,
	];
	const docs = docPages.map(page => `- [${page.title}](${site}docs/${page.slug}.md): ${page.description}`);
	const features = featurePages.map(page => `- [${page.name}](${site}features/${page.slug}.html): ${page.description}`);
	return [
		'# GeminiCode',
		'',
		`> ${siteDescription}`,
		'',
		'GeminiCode runs the official `gemini` CLI inside the editor, so it uses the CLI\'s agent, sign-in and settings. Each agent works in its own tab and folder, optionally on its own branch, and asks before every edit and command unless you choose a looser approval mode.',
		'',
		...facts.map(fact => `- ${fact}`),
		'',
		'## Docs',
		'',
		...docs,
		'',
		'## Features',
		'',
		...features,
		'',
		'## Optional',
		'',
		`- [All docs in one file](${site}docs/all.md): every docs page above, as one Markdown file`,
		`- [Release notes](${site}notes.md): what changed in the latest version`,
		`- [Architecture](${c.repoUrl}/blob/main/gemini/docs/ARCHITECTURE.md): how GeminiCode works, and its security model`,
		'',
	].join('\n');
}

/** Every published release, newest first: no drafts or prereleases. */
async function fetchReleases(repo: string): Promise<GitHubRelease[]> {
	const headers: Record<string, string> = { accept: 'application/vnd.github.full+json', 'x-github-api-version': '2022-11-28' };
	if (process.env.GITHUB_TOKEN) {
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	}
	const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers });
	if (!response.ok) {
		throw new Error(`GitHub answered HTTP ${response.status} for the list of releases.`);
	}
	return (await response.json() as GitHubRelease[]).filter(each => !each.draft && !each.prerelease);
}

async function fetchLatestRelease(repo: string): Promise<GitHubRelease | undefined> {
	// `full` has the notes both as HTML, for the page, and as written, for Copy as Markdown.
	const headers: Record<string, string> = { accept: 'application/vnd.github.full+json', 'x-github-api-version': '2022-11-28' };
	if (process.env.GITHUB_TOKEN) {
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	}
	// `latest` skips drafts and prereleases.
	const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
	if (response.status === 404) {
		return undefined;
	}
	if (!response.ok) {
		throw new Error(`GitHub answered HTTP ${response.status} for the latest release.`);
	}
	const latest = await response.json() as GitHubRelease;
	if (hasDmg(latest)) {
		return latest;
	}
	// A release published by hand has no .dmg until gemini-release.yml uploads
	// it, which takes a while, and that upload rebuilds the page again. Until
	// then keep offering the newest release that has one, rather than "No
	// release yet" (and a latest.json without a version).
	const listed = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, { headers });
	if (!listed.ok) {
		throw new Error(`GitHub answered HTTP ${listed.status} for the list of releases.`);
	}
	const previous = (await listed.json() as GitHubRelease[]).find(release => !release.draft && !release.prerelease && hasDmg(release));
	console.log(`${latest.tag_name} has no .dmg yet; ${previous ? `showing ${previous.tag_name} until it does` : 'no earlier release has one either'}.`);
	return previous ?? latest;
}

function hasDmg(release: GitHubRelease): boolean {
	return release.assets.some(asset => dmgPattern.test(asset.name));
}

// Images pasted into release notes come back in `body_html` as
// private-user-images.githubusercontent.com links whose token expires five
// minutes later, so the page would show broken images from then on. Copy each
// one next to the page while its link still works and point the notes, both
// the image and the link GitHub wraps it in, at the copy. If a copy fails, use
// the image's permanent github.com/user-attachments link, which GitHub
// redirects to a fresh one.
const privateImagePattern = /(\s(?:src|href)=")(https:\/\/private-user-images\.githubusercontent\.com\/[^"]+)(")/g;
const attachmentIdPattern = /\/\d+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]+)?\?/i;

export async function copyNotesImages(notesHtml: string, outDir: string): Promise<string> {
	const sources = new Set(Array.from(notesHtml.matchAll(privateImagePattern), match => decodeEntities(match[2])));
	const replacements = new Map<string, string>();
	for (const source of sources) {
		const id = attachmentIdPattern.exec(source);
		if (!id) {
			continue;
		}
		const file = `notes/${id[1]}${id[2]?.toLowerCase() ?? ''}`;
		try {
			const response = await fetch(source);
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			fs.mkdirSync(path.join(outDir, 'notes'), { recursive: true });
			fs.writeFileSync(path.join(outDir, file), Buffer.from(await response.arrayBuffer()));
			replacements.set(source, file);
		} catch (err) {
			console.warn(`Could not copy release notes image ${id[1]} (${err}); linking to GitHub instead.`);
			replacements.set(source, `https://github.com/user-attachments/assets/${id[1]}`);
		}
	}
	return notesHtml.replace(privateImagePattern, (match, before: string, source: string, after: string) => {
		const replacement = replacements.get(decodeEntities(source));
		return replacement ? `${before}${attr(replacement)}${after}` : match;
	});
}

function decodeEntities(value: string): string {
	return value.replace(/&amp;/g, '&');
}

async function toLatest(release: GitHubRelease | undefined, pageUrl: string): Promise<LatestRelease> {
	return release && hasDmg(release) ? releaseInfo(release, pageUrl) : { schema: 1, version: null, url: pageUrl, downloads: {} };
}

/** A release as latest.json describes one; an old release without a .dmg has no downloads. */
async function releaseInfo(release: GitHubRelease, pageUrl: string): Promise<LatestRelease> {
	const dmg = release.assets.find(asset => dmgPattern.test(asset.name));
	const checksum = dmg && release.assets.find(asset => asset.name === `${dmg.name}.sha256`);
	const sha256 = checksum ? await fetchChecksum(checksum.browser_download_url) : undefined;
	return {
		schema: 1,
		version: release.tag_name.replace(/^v/, ''),
		name: release.name ?? release.tag_name,
		publishedAt: release.published_at,
		...dmg ? { signed: !dmg.name.endsWith('-unsigned.dmg') } : {},
		url: pageUrl,
		notesUrl: release.html_url,
		downloads: dmg ? { 'darwin-arm64': { name: dmg.name, url: dmg.browser_download_url, size: dmg.size, ...(sha256 ? { sha256 } : {}) } } : {},
	};
}

async function fetchChecksum(url: string): Promise<string | undefined> {
	if (url.startsWith('sample:')) {
		return url.slice('sample:'.length);
	}
	try {
		const response = await fetch(url);
		const hash = response.ok ? /^[0-9a-f]{64}/.exec(await response.text())?.[0] : undefined;
		return hash;
	} catch {
		return undefined;
	}
}

// ---- Shared page parts ----

interface Context {
	/** The site's address, ending in `/`. */
	readonly siteUrl: string;
	readonly repoUrl: string;
	readonly version: string | null;
	readonly dmg: LatestRelease['downloads']['darwin-arm64'];
	readonly sizeMb?: string;
	readonly releasedLong?: string;
	readonly releasedShort?: string;
}

function context(latest: LatestRelease, repo: string): Context {
	const dmg = latest.version ? latest.downloads['darwin-arm64'] : undefined;
	const date = latest.publishedAt ? new Date(latest.publishedAt) : undefined;
	const format = (month: 'long' | 'short') => date?.toLocaleDateString('en-GB', { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' });
	return {
		siteUrl: latest.url,
		repoUrl: `https://github.com/${repo}`,
		version: dmg ? latest.version : null,
		dmg,
		sizeMb: dmg ? (dmg.size / 1024 / 1024).toFixed(0) : undefined,
		releasedLong: format('long'),
		releasedShort: format('short'),
	};
}

// Icons from Lucide (lucide.dev, ISC License), drawn on a 24 × 24 grid.
const icons = {
	'download': '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
	'github': '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>',
	'sun': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
	'moon': '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
	'monitor': '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
	'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
	'arrow-down': '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
	'external': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
	'book': '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
	'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
	'copy': '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
	'check': '<path d="M20 6 9 17l-5-5"/>',
	'chevron-down': '<path d="m6 9 6 6 6-6"/>',
	'chevron-right': '<path d="m9 18 6-6-6-6"/>',
	'chevrons-up-down': '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
	'menu': '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
	'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
	'maximize': '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>',
	'fullscreen': '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>',
	'pointer': '<path d="M12.586 12.586 19 19"/><path d="M3.688 3.037a.497.497 0 0 0-.651.651l6.5 15.999a.501.501 0 0 0 .947-.062l1.569-6.083a2 2 0 0 1 1.448-1.479l6.124-1.579a.5.5 0 0 0 .063-.947z"/>',
	'pencil': '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
	'rocket': '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
	'bot': '<rect width="18" height="10" x="3" y="11" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" x2="8" y1="16" y2="16"/><line x1="16" x2="16" y1="16" y2="16"/>',
	'shield-check': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
	'plug': '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
} as const;

/** Docs pages that became part of another, by old slug, with where they went. */
const movedDocs: Readonly<Record<string, string>> = {
	'workspace-index': 'agents.html#workspace-index-and-docs',
};

function redirect(to: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${attr(to)}">
<meta http-equiv="refresh" content="0; url=${attr(to)}">
</head>
<body><p>This page moved to <a href="${attr(to)}">${attr(to)}</a>.</p></body>
</html>
`;
}

function sprite(): string {
	return `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(icons).map(([name, body]) => `<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`).join('')}</svg>`;
}

function icon(name: keyof typeof icons, cls = ''): string {
	return `<svg class="i${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

/**
 * The Aperture mark: a rounded-square frame, a ring and a four-point star,
 * monochrome. With the tile, the nav's inverse tile (ink on Paper, paper on
 * Charcoal, from the --logo tokens); without it, the glyph alone in
 * currentColor. Sizes of 32px and under take the thicker redraw.
 */
function logo(size: number, tile = true, cls = ''): string {
	const small = size <= 32;
	const glyph = small
		? '<rect class="ring" x="50" y="50" width="156" height="156" rx="36" stroke-width="20"/><circle class="ring" cx="128" cy="128" r="54" stroke-width="14"/><path class="star" d="M128 92Q128 128 164 128Q128 128 128 164Q128 128 92 128Q128 128 128 92Z"/>'
		: '<rect class="ring" x="52" y="52" width="152" height="152" rx="34" stroke-width="16"/><circle class="ring" cx="128" cy="128" r="54" stroke-width="12"/><path class="star" d="M128 94Q128 128 162 128Q128 128 128 162Q128 128 94 128Q128 128 128 94Z"/>';
	return `<svg class="logo${tile ? '' : ' bare'}${cls ? ` ${cls}` : ''}" width="${size}" height="${size}" viewBox="0 0 256 256" aria-hidden="true">${tile ? '<rect class="tile" x="16" y="16" width="224" height="224" rx="54"/>' : ''}${glyph}</svg>`;
}

/** The favicon: the mark as ink on a paper tile, with the thin rim the branding uses. */
function favicon(): string {
	return `<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg"><rect x="16" y="16" width="224" height="224" rx="54" fill="#F4F2EC" stroke="rgba(22,21,15,.18)" stroke-width="6"/><rect x="50" y="50" width="156" height="156" rx="36" fill="none" stroke="#16150F" stroke-width="20"/><circle cx="128" cy="128" r="54" fill="none" stroke="#16150F" stroke-width="14"/><path d="M128 92Q128 128 164 128Q128 128 128 164Q128 128 92 128Q128 128 128 92Z" fill="#16150F"/></svg>\n`;
}

type PageKind = 'home' | 'notes' | 'docs' | 'feature' | 'missing';

/** A schema.org entry, written into a page as JSON-LD. */
interface JsonLd { readonly [key: string]: string | number | boolean | JsonLd | readonly JsonLd[] }

/** What a page says about itself in its <head>: to search engines, link previews and AI tools. */
interface PageMeta {
	/** The page's path from the site's root, such as `docs/chat.html`; empty for the landing page. */
	readonly path: string;
	/** The path search engines should index instead, when another page has the same content. */
	readonly canonical?: string;
	/** When the page's content last changed, as YYYY-MM-DD, for sitemap.xml and the JSON-LD. */
	readonly modified?: string;
	/** For search results and link previews: at most 160 characters. */
	readonly description: string;
	/** The link preview image in `media/og/`; the landing page's when not named. */
	readonly image?: keyof typeof ogImages;
	readonly schema?: readonly JsonLd[];
	/** The page as Markdown, relative to the page. */
	readonly markdown?: string;
	/** A page that should never be a search result, such as the 404 page. */
	readonly noindex?: boolean;
}

/**
 * The link preview images in `media/og/`: 1200 x 630 JPEG cards (JPEG because not every link
 * preview shows WebP) with the page's headline over a product shot, which og.mts makes. Their
 * alt text is here.
 */
const ogImages = {
	'home.jpg': 'GeminiCode: Code with Gemini agents. Review every change. Over the app\'s Home page in Agents layout',
	'agents.jpg': 'GeminiCode Agents: Several agents, side by side. Over the Index page with the workspace indexed',
	'chat-and-review.jpg': 'GeminiCode Chat and review: Keep or undo every change. Over an agent\'s edits with Keep and Undo',
	'projects.jpg': 'GeminiCode Projects: Split larger work into threads. Over a project chat with its thread cards',
	'browser.jpg': 'GeminiCode Browser: A browser your agents can use. Over a cart page in the browser beside the chat',
	'team-tools.jpg': 'GeminiCode Connected tools: From the ticket to the merge. Over a merge request\'s diff with review comments',
	'notes.jpg': 'GeminiCode release notes: What\'s new in GeminiCode. Over the app\'s Home page in Agents layout',
} as const;

/** The pages layout() wrote that belong in sitemap.xml, by path, with when each last changed. */
const indexedPages = new Map<string, string | undefined>();

/**
 * When each clip was taken (MEDIA-TODO.md has the same dates), for its VideoObject's
 * uploadDate: the files carry no date. A clip missing here stops the build; add it when a clip
 * is added, and change its date when one is retaken. Google wants uploadDate as a date and time
 * with a time zone, so `videoObject` gives each day as midnight India time, where they are taken.
 */
const clipDates: Readonly<Record<string, string>> = {
	'showcase-console': '2026-11-06',
	'showcase-enhance': '2026-11-06',
	'showcase-mr-review': '2026-11-06',
	'showcase-notes': '2026-11-06',
	'showcase-plan': '2026-11-06',
	'showcase-plan-review': '2026-11-06',
	'showcase-projects': '2026-11-06',
	'showcase-review': '2026-11-06',
	'showcase-wait': '2026-11-06',
	'showcase-work': '2026-11-06',
};

/** A clip's length in whole seconds, from its MP4's movie header (the mvhd box). */
function clipSeconds(file: string): number | undefined {
	const data = fs.readFileSync(file);
	const at = data.indexOf('mvhd');
	if (at < 0) {
		return undefined;
	}
	const long = data[at + 4] === 1;
	const timescale = data.readUInt32BE(at + (long ? 24 : 16));
	const duration = long ? Number(data.readBigUInt64BE(at + 28)) : data.readUInt32BE(at + 20);
	return timescale ? Math.round(duration / timescale) : undefined;
}

/** A clip as a schema.org VideoObject, so it can show in video results. `name` is like `showcase-plan`. */
function videoObject(c: Context, name: string, alt: string): JsonLd {
	const date = clipDates[name];
	if (!date) {
		throw new Error(`${name} has no date in clipDates (build.mts): add the day it was taken.`);
	}
	const seconds = clipSeconds(path.join(siteDir, 'media', `${name}-light.mp4`));
	return {
		'@type': 'VideoObject',
		name: alt,
		description: alt,
		thumbnailUrl: `${c.siteUrl}media/${name}-light.webp`,
		contentUrl: `${c.siteUrl}media/${name}-light.mp4`,
		uploadDate: `${date}T00:00:00+05:30`,
		...seconds ? { duration: `PT${seconds}S` } : {},
	};
}

/** The site as a schema.org WebSite, for pages to say they are part of. */
function website(c: Context): JsonLd {
	return { '@type': 'WebSite', name: 'GeminiCode', url: c.siteUrl };
}

/** A schema.org breadcrumb trail from the landing page; each step is a name and a path. */
function breadcrumbs(c: Context, steps: readonly (readonly [string, string])[]): JsonLd {
	return {
		'@type': 'BreadcrumbList',
		itemListElement: [['GeminiCode', ''] as const, ...steps].map(([name, at], i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${c.siteUrl}${at}` })),
	};
}

/** The tags layout() puts in <head> for `meta`. */
function headTags(title: string, meta: PageMeta, c: Context): string {
	if (!meta.description || meta.description.length > 160) {
		throw new Error(`${meta.path || 'index.html'}: the description must be 1 to 160 characters, not ${meta.description.length}: ${meta.description}`);
	}
	const canonical = meta.canonical ?? meta.path;
	if (!meta.noindex && canonical === meta.path) {
		indexedPages.set(meta.path, meta.modified);
	}
	const url = `${c.siteUrl}${canonical}`;
	const image = meta.image ?? 'home.jpg';
	const schema = meta.schema?.length ? { '@context': 'https://schema.org', '@graph': meta.schema } : undefined;
	return [
		`<link rel="canonical" href="${attr(url)}">`,
		// Search results may show the product shots at full size.
		meta.noindex ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="max-image-preview:large">',
		...meta.markdown ? [`<link rel="alternate" type="text/markdown" href="${attr(meta.markdown)}" title="This page as Markdown">`] : [],
		'<meta property="og:type" content="website">',
		'<meta property="og:site_name" content="GeminiCode">',
		`<meta property="og:title" content="${attr(title)}">`,
		`<meta property="og:description" content="${attr(meta.description)}">`,
		`<meta property="og:url" content="${attr(url)}">`,
		`<meta property="og:image" content="${attr(`${c.siteUrl}media/og/${image}`)}">`,
		'<meta property="og:image:width" content="1200">',
		'<meta property="og:image:height" content="630">',
		`<meta property="og:image:alt" content="${attr(ogImages[image])}">`,
		'<meta name="twitter:card" content="summary_large_image">',
		'<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F4F2EC">',
		'<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141412">',
		// `<` is escaped so no text in the data can close the script element.
		...schema ? [`<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>`] : [],
	].join('\n\t');
}

function themeSwitch(): string {
	return `<div class="seg" role="group" aria-label="Site theme">
					<button type="button" data-theme-set="dark" aria-label="Dark theme" aria-pressed="false">${icon('moon')}</button>
					<button type="button" data-theme-set="light" aria-label="Light theme" aria-pressed="false">${icon('sun')}</button>
					<button type="button" data-theme-set="system" aria-label="Follow the system theme" aria-pressed="true">${icon('monitor')}</button>
				</div>`;
}

/**
 * The page around `body`. `root` leads from the page to the site's root,
 * `../` for the docs. The docs take a white reading ground in Paper and the
 * same Charcoal as the rest of the site when dark.
 */
function layout(title: string, body: string, c: Context, current: PageKind, root: string, meta: PageMeta): string {
	const home = current === 'home' ? '' : `${root}./`;
	const style = { home: 'landing.css', notes: 'docs.css', docs: 'docs.css', feature: 'features.css', missing: 'docs.css' }[current];
	const script = { home: 'landing.js', notes: 'page.js', docs: 'docs-page.js', feature: 'page.js', missing: 'page.js' }[current];
	// The stylesheets go inline, so the first paint waits for nothing but the HTML; their font
	// paths are relative to the site's root, so a page in docs/ gets them rewritten.
	const css = ['site.css', style].map(file => fs.readFileSync(path.join(siteDir, file), 'utf8').replace(/^\/\*[\s\S]*?\*\/\n\n/, '').replace(/url\(fonts\//g, `url(${root}fonts/`)).join('\n');
	// Once a session has the web fonts cached, they load with the page, before its first paint;
	// on a session's first page, page.mts loads them just after it (site.css says why).
	const fonts = `try{if(sessionStorage.getItem('fonts')){const l=document.createElement('link');l.rel='stylesheet';l.id='fonts';l.href='${root}fonts.css';l.setAttribute('blocking','render');document.head.append(l)}}catch{}`;
	const typing = current === 'home' ? 'try{if(!matchMedia(\'(prefers-reduced-motion: reduce)\').matches&&!sessionStorage.getItem(\'typed\')){document.documentElement.classList.add(\'typing\')}}catch{}' : '';
	const download = c.dmg
		? `<a class="btn primary small dl" href="${attr(c.dmg.url)}">${icon('download')}<span class="dl-label">Download<span class="long"> for Mac</span></span></a>`
		: `<a class="btn primary small" href="${attr(c.repoUrl)}/releases">Releases</a>`;
	const links = current === 'home'
		? [['docs/', 'Docs'], ['notes.html', 'Releases'], [c.repoUrl, 'GitHub']]
		: [[`${root}docs/`, 'Docs', current === 'docs'], [`${root}notes.html`, 'Releases', current === 'notes'], [c.repoUrl, 'GitHub']];
	const navLinks = links.map(([href, label, on]) => `<a href="${attr(String(href))}"${on ? ' aria-current="page"' : ''}>${text(String(label))}</a>`).join('\n\t\t\t\t');
	const features = (cls: string) => featurePages.map(page => `<a class="${cls}" href="${root}features/${page.slug}.html"${current === 'feature' && title.startsWith(page.name) ? ' aria-current="page"' : ''}>${text(page.name)}${cls === 'fm-item' ? `<small>${text(page.summary)}</small>` : ''}</a>`).join('');
	// The site's own drop-down, drawn in its theme: a disclosure button and a panel (page.mts opens it).
	const featureMenu = `<div class="fmenu"><button type="button" class="fm-btn" aria-expanded="false" aria-controls="fm-panel"${current === 'feature' ? ' data-current' : ''}>Features${icon('chevron-down')}</button><div class="fm-panel" id="fm-panel" hidden>${features('fm-item')}</div></div>`;
	const news = current === 'home' ? `
		<div class="news"><div class="wrap"><span class="k">New</span><a href="docs/chat.html#markdown-files-gemini-writes">Comment on the reports Gemini writes, and give any page beside the chat the whole window →</a></div></div>` : '';
	const search = current === 'docs' ? `
				<button type="button" class="search-btn" aria-label="Search the docs">${icon('search')}<span>Search docs</span><kbd>⌘K</kbd></button>` : '';
	const brandTail = current === 'docs' ? `<span class="sep">/</span><span class="sub">Docs</span>` : '';
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${text(title)}</title>
	<meta name="description" content="${attr(meta.description)}">
	${headTags(title, meta, c)}
	<meta name="color-scheme" content="light dark">${current === 'home' ? `
	<meta name="google-site-verification" content="${googleSiteVerification}">` : ''}
	<link rel="icon" href="${root}icon.svg" type="image/svg+xml">
	<style>
${css}
	</style>
	<script>document.documentElement.classList.add('js');try{const t=localStorage.getItem('theme');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t}}catch{}${fonts}${typing}</script>
	<noscript><link rel="stylesheet" href="${root}fonts.css"></noscript>${script === 'page.js' ? '' : `
	<link rel="modulepreload" href="${root}page.js">`}
	<script type="module" src="${root}${script}"></script>
</head>
<body class="${current === 'docs' || current === 'notes' || current === 'missing' ? 'docs-ground' : current === 'feature' ? 'home feature-page' : 'home'}">
	${sprite()}
	<div class="frame l" aria-hidden="true"></div>
	<div class="frame r" aria-hidden="true"></div>
	<header class="top">${news}
		<div class="wrap nav">
			<a class="brand" href="${root}./">${logo(26)}<span class="wm">GeminiCode</span>${brandTail}</a>
			<nav class="links" aria-label="Site">
				${featureMenu}
				${navLinks}
			</nav>
			<div class="right">${search}
				${themeSwitch()}
				${download}
				<button type="button" class="menu-btn" aria-label="Menu" aria-expanded="false" aria-controls="menu">${icon('menu', 'bars')}${icon('x', 'x')}</button>
			</div>
		</div>
		<nav class="menu" id="menu" aria-label="Site, on phones">
			<div class="wrap">
				${navLinks}
				${features('fm-phone')}
				${current === 'home' ? '' : `<a href="${home}">Home</a>`}
				${c.dmg ? `<a class="dl" href="${attr(c.dmg.url)}">Download for Mac</a>` : ''}${current === 'docs' ? `
				<button type="button" class="search-btn" aria-label="Search the docs">${icon('search')}<span>Search docs</span><kbd>/</kbd></button>` : ''}
			</div>
		</nav>${current === 'docs' ? `
		<div class="progress" aria-hidden="true"></div>` : ''}
	</header>
	<main id="main">
${body}
	</main>
${current === 'docs' ? docsFooter(c, root) : siteFooter(c, root)}
</body>
</html>
`;
}

function siteFooter(c: Context, root: string): string {
	const home = root ? `${root}./` : '';
	return `	<footer class="foot" id="releases">
		<div class="wrap cols">
			<div class="about">
				<a class="brand" href="${root}./">${logo(24)}<span class="wm">GeminiCode</span></a>
				<p>A fork of Code - OSS with the Gemini CLI built in as its coding agent.</p>
			</div>
			<div class="col"><span class="label">Product</span><a href="${home}#install">Download</a><a href="${root}notes.html">Release notes</a>${featurePages.map(page => `<a href="${root}features/${page.slug}.html">${text(page.name)}</a>`).join('')}<a href="${root}docs/#all-features">Every feature</a></div>
			<div class="col"><span class="label">Docs</span><a href="${root}docs/getting-started.html">Getting started</a><a href="${root}docs/agents.html">Agents</a><a href="${root}docs/review.html">Review and safety</a><a href="${root}docs/shortcuts.html">Keyboard shortcuts</a></div>
			<div class="col"><span class="label">Project</span><a href="${attr(c.repoUrl)}">GitHub</a><a href="${attr(c.repoUrl)}/issues">Issues</a><a href="${attr(c.repoUrl)}/security/advisories/new">Report a vulnerability</a><a href="${attr(c.repoUrl)}/blob/main/gemini/docs/ARCHITECTURE.md">Architecture</a></div>
		</div>
		<div class="wrap legal">
			<span>Copyright © 2026 Pulkit Jain. Released under the MIT License.</span>
			<span>Gemini is a trademark of Google LLC. GeminiCode is not affiliated with or endorsed by Google.</span>
		</div>
		<div class="wrap mark" data-reveal aria-hidden="true"><span>GeminiCode</span></div>
	</footer>`;
}

function docsFooter(c: Context, root: string): string {
	return `	<footer class="dfoot">
		<div class="wrap cols">
			<div class="about">
				<a class="brand" href="${root}./">${logo(24)}<span class="wm">GeminiCode</span></a>
				<p>Pages are plain Markdown in gemini/docs/guide/, so they read on GitHub too. Edit a page from its footer.</p>
			</div>
			<div class="col"><b>Guides</b><a href="getting-started.html">Getting started</a><a href="agents.html">Agents</a><a href="chat.html">Chat and prompting</a><a href="review.html">Review and safety</a><a href="projects.html">Projects</a></div>
			<div class="col"><b>Reference</b><a href="shortcuts.html">Keyboard shortcuts</a><a href="settings.html">Settings</a><a href="troubleshooting.html">Troubleshooting</a></div>
			<div class="col"><b>Project</b><a href="${attr(c.repoUrl)}">GitHub</a><a href="${attr(c.repoUrl)}/issues">Issues</a><a href="${attr(c.repoUrl)}/blob/main/gemini/docs/ARCHITECTURE.md">Architecture</a><a href="${root}./#install">Download</a></div>
		</div>
		<div class="wrap legal"><span>© 2026 Pulkit Jain · MIT License</span><span>Not affiliated with or endorsed by Google.</span></div>
	</footer>`;
}

/** The steps to open an unsigned build; `heading` keeps the page's heading levels in order. */
function unsignedNote(latest: LatestRelease, heading: 'h2' | 'h3'): string {
	return latest.version && latest.signed === false ? `
			<div class="note" role="note">
				<${heading}>This build is not signed by Apple yet</${heading}>
				<p>macOS blocks it the first time. After dragging GeminiCode to Applications, open it once and choose <b>Done</b>. Then open <b>System Settings → Privacy &amp; Security</b> and choose <b>Open Anyway</b> next to GeminiCode.</p>
				<p>Or run this in Terminal: <code>xattr -dr com.apple.quarantine /Applications/GeminiCode.app</code></p>
			</div>` : '';
}

/**
 * A product screenshot in both themes: the page's theme shows one, a frame's
 * Dark · Light pill can override it. The light copy loads eagerly when asked
 * (the showcase, the page's largest paint); the dark one lazily, since it is
 * hidden on a light page. A missing file leaves a labelled placeholder frame.
 */
function shot(media: Media, available: ReadonlySet<string>, alt: string, options: { eager?: boolean; cls?: string; sizes?: string } = {}): string {
	const { width, height } = mediaFiles[media];
	// A 1000px-wide copy beside a shot (`<name>-<theme>-1000.webp`, see MEDIA-TODO.md) serves phones.
	const srcset = (theme: 'light' | 'dark') => available.has(`${media}-${theme}-1000.webp`)
		? ` srcset="media/${media}-${theme}-1000.webp 1000w, media/${media}-${theme}.webp ${width}w" sizes="${options.sizes ?? '(max-width: 1248px) calc(100vw - 32px), 1152px'}"` : '';
	const image = (theme: 'light' | 'dark') => available.has(`${media}-${theme}.webp`)
		? `<img class="on-${theme}" src="media/${media}-${theme}.webp"${srcset(theme)} width="${width}" height="${height}" alt="${attr(alt)}"${options.eager && theme === 'light' ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`
		: `<span class="ph on-${theme}"><b>Screenshot still to come</b><span>media/${media}-${theme}.webp, ${width} × ${height}</span></span>`;
	return `<span class="shot${options.cls ? ` ${options.cls}` : ''}" data-media="${media}" style="--ar: ${width} / ${height}">${image('light')}${image('dark')}</span>`;
}

// ---- Landing page ----

/** A capability, as a tile with a caption on the orbit rings around the headline. */
interface Capability { href: string; title: string; cap: string; thumb: string }

/**
 * Two rings of tiles, each capability on one of them, that turn in opposite directions
 * around the headline (landing.mts moves them). The inner ring's tiles are a little smaller.
 */
function orbit(outer: readonly Capability[], inner: readonly Capability[]): string {
	const ring = (capabilities: readonly Capability[], sizes: readonly number[]) => capabilities.map(({ href, title, cap, thumb }, i) => `
				<a class="float" style="--tsz: ${sizes[i % sizes.length]}" href="${attr(href)}">
					${thumb}
					<span class="txt"><span class="ttl">${text(title)}</span><span class="cap">${text(cap)}</span></span>
				</a>`).join('');
	return `
		<div class="orbit" data-orbit>
			<div class="ring" data-ring="outer">${ring(outer, [138, 152, 164, 152])}
			</div>
			<div class="ring" data-ring="inner">${ring(inner, [124, 136, 144, 136])}
			</div>
		</div>`;
}

export function renderPage(latest: LatestRelease, repo: string, available: ReadonlySet<string> = new Set()): string {
	const c = context(latest, repo);
	const primary = (label: string, cls = '') => c.dmg
		? `<a class="btn primary dl${cls}" href="${attr(c.dmg.url)}">${icon('download')}<span class="dl-label">${text(label)}</span></a>`
		: `<a class="btn primary${cls}" href="${attr(c.repoUrl)}/releases">${text('See the releases')}</a>`;
	const heroMeta = c.version
		? `GeminiCode ${text(c.version)} · macOS 26 or later · Apple silicon · ${c.sizeMb} MB · MIT`
		: `No release yet · <a href="${attr(c.repoUrl)}/releases">Check GitHub Releases</a> · Mac with Apple silicon, macOS 26 or later`;
	const thumbShot = (media: Media) => `<span class="thumb">${shot(media, available, '')}</span>`;
	// Shots and drawn tiles take turns round each ring.
	const outer: Capability[] = [
		{ href: 'features/agents.html', title: 'Agents side by side', cap: 'Each in its own tab, with its own chat', thumb: thumbShot('agents-pane') },
		{ href: 'docs/agents.html#home', title: 'Home', cap: 'Describe a task. Choose where it runs', thumb: `<span class="thumb white" style="justify-content: space-between"><span style="color: var(--fg)">Make the upload client retry twice with backoff<span class="mini-caret"></span></span><span class="where xs" aria-hidden="true"><span>Here</span><span class="on">Branch</span><span>Project</span></span></span>` },
		{ href: 'docs/agents.html#files-beside-each-agent', title: 'Beside the chat', cap: 'Changes, Browser, Terminal, Files', thumb: thumbShot('agent-links') },
		{ href: '#flow', title: 'Preview in Workspace', cap: 'Run it in your checkout, then take it', thumb: `<span class="thumb white" style="justify-content: center; gap: 5px"><span class="row-xs mono"><span>retry.ts</span><span class="tbadge">P</span></span><span class="row-xs mono"><span>client.ts</span><span class="tbadge">P</span></span><span class="row-xs mono"><span>upload.test.ts</span><span class="tbadge">P</span></span><span class="row-xs" style="margin-top: 4px"><span class="mini-btn">Take</span><span class="mono" style="font-size: 10px; color: var(--muted)">Stop Preview</span></span></span>` },
		{ href: '#flow', title: 'Plan Review', cap: 'Edit and comment, section by section', thumb: thumbShot('plan-review') },
		{ href: 'docs/chat.html#enhance-prompt', title: 'Enhance prompt', cap: 'Plain words in, precise prompt out', thumb: `<span class="thumb white" style="justify-content: center; gap: 5px"><span class="draft">make uploads not fail so much</span><span class="mono" style="font-size: 10px; color: var(--accent); align-self: center">↓ ⌥⌘E</span><span class="better">Add backoff, 3 attempts, with a test</span></span>` },
		{ href: '#projects', title: 'Projects', cap: 'One chat, many threads', thumb: thumbShot('project-threads') },
		{ href: 'docs/agents.html#workspace-index-and-docs', title: 'Workspace index', cap: 'Finds the code in one step', thumb: `<span class="thumb white" style="justify-content: center; gap: 5px"><span class="mono" style="font-size: 10px; color: var(--accent)">code_search</span><span class="row-xs mono"><span>upload.ts:4</span><span style="color: var(--muted)">41 ms</span></span><span class="row-xs mono"><span>upload.test.ts:7</span></span><span class="mono" style="font-size: 10px; color: var(--accent); margin-top: 4px">find_symbol</span><span class="row-xs mono"><span>2 callers</span></span></span>` },
		{ href: 'features/browser.html', title: 'Agent browser', cap: 'Agents open and use your app', thumb: thumbShot('browser-page') },
		{ href: 'features/team-tools.html', title: 'Team tools', cap: 'Ticket to merge request', thumb: `<span class="thumb" style="justify-content: center; gap: 8px"><span style="display: flex; gap: 5px; flex-wrap: wrap"><span class="chip xs">Jira</span><span class="chip xs">GitLab</span><span class="chip xs">Sonar</span><span class="chip xs">Snyk</span><span class="chip xs">Figma</span></span><span class="mono" style="font-size: 10px; color: var(--accent)">ACME-412 → !412</span></span>` },
		{ href: 'docs/team-tools.html#review-a-merge-request', title: 'Merge request review', cap: 'An agent reviews, you post', thumb: thumbShot('mr-review-diff') },
		{ href: 'docs/chat.html#sending-while-the-agent-works', title: 'Steer or queue', cap: 'Talk to it while it works', thumb: `<span class="thumb white" style="justify-content: center; gap: 6px"><span class="row-xs"><span class="draft" style="flex: 1">use the shared money helper</span></span><span class="row-xs mono"><span><kbd>↩</kbd> after this step</span></span><span class="row-xs mono"><span><kbd>⌘↩</kbd> after the turn</span></span></span>` },
		{ href: 'docs/team-tools.html#draft-confluence-pages', title: 'Confluence drafts', cap: 'Keep or undo each change, then publish', thumb: thumbShot('confluence-review') },
		{ href: 'docs/helpers.html', title: 'Settings', cap: 'MCP, skills, trust rules, storage', thumb: `<span class="thumb white" style="justify-content: center; gap: 6px"><span class="row-xs"><span>MCP servers</span><span class="toggle"></span></span><span class="row-xs"><span>Skills</span><span class="toggle"></span></span><span class="row-xs"><span>Trust rules</span><span class="toggle"></span></span><span class="row-xs"><span>Storage</span><span class="mono" style="font-size: 9px; color: var(--muted)">2.1 GB</span></span></span>` },
	];
	const inner: Capability[] = [
		{ href: 'docs/agents.html#the-files-page', title: 'Files page', cap: 'Search, recent files and the tree', thumb: thumbShot('agent-files') },
		{ href: 'docs/chat.html#finding-your-way', title: 'Prompt outline', cap: 'Each prompt and its reply, a tick away', thumb: `<span class="thumb white" style="flex-direction: row; align-items: center; gap: 7px"><span class="ticks" aria-hidden="true"><span></span><span class="on"></span><span></span><span></span></span><span class="peek"><b>Round totals to whole cents</b><span>Done: line and cart totals now round…</span></span></span>` },
		{ href: 'docs/agents.html#fork-an-agent', title: 'Fork an agent', cap: 'Split the work, keep the context', thumb: thumbShot('fork-list') },
		{ href: 'docs/agents.html#follow-the-agent', title: 'Follow the agent', cap: 'Each file opens as it reads or edits', thumb: `<span class="thumb white" style="justify-content: center; gap: 5px"><span class="row-xs mono"><span>total.ts</span><span style="color: var(--muted)">reading</span></span><span class="row-xs mono" style="color: var(--accent)"><span>discount.ts:42</span><span>editing</span></span><span class="row-xs mono"><span>total.test.ts</span><span style="color: var(--muted)">next</span></span></span>` },
		{ href: 'docs/terminal.html#run-a-command-from-a-reply', title: 'Run a suggested command', cap: 'In the agent\'s own terminal', thumb: thumbShot('run-command') },
		{ href: 'docs/chat.html#usage-and-quota', title: 'Usage and quota', cap: 'Context, tokens and today\'s requests', thumb: `<span class="thumb white" style="justify-content: center; gap: 7px"><span class="row-xs"><span>Context</span><span class="mono" style="font-size: 9px; color: var(--muted)">18%</span></span><span class="meter"><span style="width: 18%"></span></span><span class="row-xs"><span>Today</span><span class="mono" style="font-size: 9px; color: var(--muted)">51%</span></span><span class="meter"><span style="width: 51%"></span></span></span>` },
		{ href: 'docs/chat.html#reacting-to-replies', title: 'React to a reply', cap: '👍 go ahead, ❓ explain more simply', thumb: thumbShot('reactions') },
		{ href: 'docs/agents.html#pick-up-a-gemini-cli-session', title: 'Pick up a CLI session', cap: 'Carry on what you began in the terminal', thumb: `<span class="thumb" style="justify-content: center; gap: 6px"><span class="mono" style="font-size: 10px; color: var(--accent)">$ gemini</span><span class="row-xs mono"><span>fix flaky upload test</span></span><span class="mono" style="font-size: 10px; color: var(--muted)">↓ resumed in chat</span></span>` },
		{ href: '#review', title: 'Review and safety', cap: 'Keep, Undo, Rewind. Ask first', thumb: thumbShot('showcase-review') },
		{ href: 'docs/team-tools.html#comment-on-a-ticket', title: 'Jira comments', cap: '@mentions, files and who can see it', thumb: `<span class="thumb white" style="justify-content: center; gap: 6px"><span class="mono" style="font-size: 10px; color: var(--accent)">ACME-421</span><span>Fixed in !421, <b style="color: var(--accent); font-weight: 500">@Priya Nair</b> can you check?</span><span class="row-xs"><span class="mono" style="font-size: 9px; color: var(--muted)">screenshot.png</span><span class="mini-btn">Comment</span></span></span>` },
	];
	const strip = [
		'<b>Plan mode</b> read first, then build',
		'<b>Review Plan</b> section by section',
		'<b>Comment</b> on what Gemini writes',
		'<b>@file</b> attach context',
		'<b>Enhance</b> <kbd>⌥⌘E</kbd>',
		'<b>Keep</b> · <b>Undo</b> in place',
		'<b>Rewind</b> to any message',
		'<kbd>↩</kbd> steer · <kbd>⌘↩</kbd> queue',
		'<b>Fork</b> an agent',
		'<b>/compress</b> long chats',
		'<b>👍 👎 ❓</b> react to a reply',
		'<b>Run</b> a suggested command',
		'<b>Preview in Workspace</b> before you take it',
		'<b>Add to Gemini</b> from the browser',
		'<b>Review My Changes</b>',
		'<b>Follow the agent</b>',
		'<b>Files</b> beside each agent',
		'<b>Expand</b> any page beside the chat',
		'<b>Prompt outline</b> to jump back',
		'<kbd>⌥⌘M</kbd> Agents ⇄ Editor',
		'<b>Ticket → MR</b> Jira · GitLab',
		'<b>Confluence</b> drafts you review',
	].map(tick => `<span class="tick">${tick}</span>`).join('');
	const steps = [
		['Install', 'Open the .dmg and drag GeminiCode to Applications. The Gemini CLI comes with it.'],
		['Sign in', 'Run <b>Gemini: Sign In with Google</b> and set your Google Cloud project ID. Home\'s Get started card has a button for each.'],
		['Connect your tools', 'Open <b>Connections</b> and sign in to Jira, GitLab, SonarQube, Snyk or Figma with your own account. Optional; a checked-in team defaults file fills in the addresses.'],
		['Start an agent', 'Describe a task on Home and press Return. The agent reads your code and asks before each edit and command.'],
	].map(([title, body], i) => `
				<div>
					<span class="num" aria-hidden="true"><span style="--d: ${i * 100}ms"><b>0${i + 1}</b><b>00</b></span></span>
					<h3>${title}</h3>
					<p>${body}</p>
				</div>`).join('');
	const flowSteps = [
		['Plan', 'In Plan mode the agent reads and writes a plan. <b>Review Plan</b> opens it a section at a time to edit and comment on.'],
		['Build', '<b>Approve Plan</b> starts the work, on a branch of its own if you like. Each edit and command asks first.'],
		['Review', 'Each change shows in its file with <b>Keep</b> and <b>Undo</b>, and every changed file is in Changes beside the chat.'],
		['Preview', '<b>Preview in Workspace</b> copies the changes into your checkout, uncommitted. Run the app and the tests with them.'],
		['Take', '<b>Take Changes</b> makes them your own change. <b>Stop Preview</b> removes them and leaves your own edits.'],
	].map(([title, body], i) => `
			<li class="reveal" data-reveal>
				<span class="n">0${i + 1}</span>
				<h3 class="serif">${title}</h3>
				<p>${body}</p>
			</li>`).join('');
	const halfSizes = '(max-width: 760px) calc(100vw - 32px), 564px';
	const installMeta = c.dmg
		? `${text(c.dmg.name)} · ${c.sizeMb} MB · macOS 26 or later${c.dmg.sha256 ? ` · <a class="sha-link" href="notes.html#sha">SHA-256</a>` : ''}`
		: `The first build is on its way. <a href="${attr(c.repoUrl)}/releases">Check GitHub Releases</a>.`;

	const body = `
	<section class="hero" aria-labelledby="headline">
		<canvas class="dots" aria-hidden="true"></canvas>${orbit(outer, inner)}
		<div class="in">
			<div class="centre">
				${logo(56, true, 'mark')}
				<h1 class="h1 serif" id="headline"><span class="sr">Code with Gemini agents. Review every change.</span><span class="tw" aria-hidden="true"><span data-t="Code with Gemini agents.">Code with Gemini agents.</span><br><em data-t="Review every change.">Review every change.</em></span><span class="caret" aria-hidden="true"></span></h1>
				<p class="lead">A VS Code fork with the official Gemini CLI built in. Run several agents side by side, give each its own branch, and approve every edit and command before it lands.</p>
				<div class="actions after">
					${primary('Download for Mac')}
					<a class="btn ghost" href="docs/">${icon('book')}Read the docs</a>
				</div>
				<p class="meta mono after">${heroMeta}</p>
			</div>
		</div>
	</section>

	<section class="show show-anchor" id="tour" aria-label="GeminiCode in Agents layout" data-reveal>
		<div class="block" aria-hidden="true"></div>
		<div class="card" data-frame>
			<div class="bar">
				<span class="o"></span><span class="o"></span><span class="o"></span>
				<span class="modes" aria-hidden="true"><span class="on">Agents</span><span>Editor</span></span>
				<div class="pill" role="group" aria-label="Screenshot theme"><button type="button" data-shot-theme="dark" aria-pressed="false">Dark</button><button type="button" data-shot-theme="light" aria-pressed="true">Light</button></div>
			</div>
			<div class="stage">
				${shot('showcase-work', available, 'Home in GeminiCode, with the composer, the merge requests that need you, your Jira tickets and the quality gate', { eager: true })}${available.has('showcase-work-light.mp4') && available.has('showcase-work-dark.mp4') ? `
				<button type="button" class="play" data-clip="work" aria-label="Play a short clip of an agent at work"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></button>` : ''}
			</div>
		</div>
	</section>

	<section class="strip" aria-label="Things you can do">
		<div class="rail"><div class="track"><span class="set">${strip}</span><span class="set dup" aria-hidden="true">${strip}</span></div></div>
	</section>

	<section class="wrap" aria-label="What GeminiCode is">
		<div class="three" data-stagger>
			<div class="reveal" data-reveal>
				<span class="label">01</span>
				<h2 class="serif">Agents that ask first.</h2>
				<p>An agent asks before it runs a command or edits a file, and shows you the diff. Loosen that when you trust the task; every change can still be undone.</p>
			</div>
			<div class="reveal" data-reveal>
				<span class="label">02</span>
				<h2 class="serif">Several at once, each in its own tab.</h2>
				<p>Every agent has its own chat, files and changes, and can work on a branch of its own. The agent list marks only the ones that need you, so you can leave the rest to it.</p>
			</div>
			<div class="reveal" data-reveal>
				<span class="label">03</span>
				<h2 class="serif">The editor you already know.</h2>
				<p>It is VS Code underneath, with the official Gemini CLI inside. Your terminal's <code>gemini</code> shares its sign-in, settings and saved sessions.</p>
			</div>
		</div>
	</section>

	<section class="sec" id="flow" aria-labelledby="flow-h">
		<div class="top-row">
			<div class="head">
				<span class="label reveal" data-reveal>From plan to your checkout</span>
				<h2 class="h2 serif reveal head" id="flow-h" data-reveal>Plan it, build it.<br><em class="m">Try it before you keep it.</em></h2>
			</div>
			<p class="reveal" data-reveal>Every change goes through you twice: once as a plan you can edit, and once as files in your own checkout, before anything is committed.</p>
		</div>
		<ol class="flow" data-stagger>${flowSteps}
		</ol>
		<div class="flow-pics" data-stagger>
			<figure class="reveal" data-reveal>
				${shot('plan-review', available, 'Plan Review with a plan\'s sections, a comment beside one and Send Comments to Gemini', { sizes: halfSizes })}
				<figcaption><b>Plan Review.</b> Click a section to edit it or comment on it, then send every comment at once.</figcaption>
			</figure>
			<figure class="reveal" data-reveal>
				${shot('try-scm', available, 'An agent\'s changes tried in the workspace: Source Control lists them unstaged with a T, and the status bar says Trying', { sizes: halfSizes })}
				<figcaption><b>Preview in Workspace.</b> The agent\'s changes, uncommitted in your checkout, each marked <b>P</b> in Source Control.</figcaption>
			</figure>
		</div>
		<a class="more reveal" data-reveal href="features/chat-and-review.html">How plans and reviews work ${icon('arrow-right')}</a>
	</section>

	<section class="sec" id="agents" aria-labelledby="agents-h">
		<div class="top-row">
			<div class="head">
				<span class="label reveal" data-reveal>Agents</span>
				<h2 class="h2 serif reveal head" id="agents-h" data-reveal>Run agents side by side.<br><em class="m">Watch the one that needs you.</em></h2>
			</div>
			<p class="reveal" data-reveal>Each agent is a tab with its own chat, files and changes. Start one from Home, and see the status of all of them at a glance.</p>
		</div>
		<div class="bento" data-stagger>
			<div class="tile s7 reveal" data-reveal style="gap: 24px; min-height: 420px">
				<div style="display: flex; flex-direction: column; gap: 8px">
					<h3 class="serif">Agents side by side</h3>
					<p style="max-width: 480px">A status dot per agent: a spinner while it works, amber when it waits for you, green when done. One short note says how long it has worked or the lines it added.</p>
				</div>
				<div class="agents-shot">
					${shot('agents-pane', available, 'The Agents pane with one agent working, the others done, and a fork under the agent it came from', { sizes: '(max-width: 1100px) 250vw, 1700px' })}
				</div>
			</div>
			<div class="tile s5 reveal" data-reveal style="gap: 20px">
				<div style="display: flex; flex-direction: column; gap: 8px">
					<h3 class="serif">Home</h3>
					<p>Describe a task, choose where it runs, and press Return. Home shows each agent's status, changes and next step as a card, and, once you connect them, your tickets and the merge requests waiting on you.</p>
				</div>
				<div class="mock home-mock" aria-hidden="true">
					<p class="task">Make the upload client retry twice with backoff, and cover it with a test<span class="mini-caret"></span></p>
					<div class="opts">
						<span class="where"><span>Here</span><span class="on">On a Branch</span></span>
						<span class="start">Start <kbd>↩</kbd></span>
					</div>
				</div>
			</div>
			<div class="tile s4 reveal" data-reveal style="gap: 18px">
				<svg class="branch-svg" viewBox="0 0 320 96" fill="none" aria-hidden="true">
					<path class="rail" d="M16 48 H304" stroke-width="2"/>
					<path class="lane" d="M96 48 C 130 48, 130 20, 164 20 H 230 C 264 20, 264 48, 298 48" stroke-width="2"/>
					<circle class="g" cx="96" cy="48" r="5" stroke="var(--muted)" stroke-width="2"/>
					<circle cx="200" cy="20" r="5" fill="var(--accent)"/>
					<circle class="g" cx="298" cy="48" r="5" stroke="var(--ok)" stroke-width="2"/>
					<text x="150" y="80">agent/upload-retries</text>
					<text x="16" y="80">main</text>
				</svg>
				<h3 class="serif s">Agents on their own branch</h3>
				<p>Each agent gets its own copy of the repository, on its own branch. <b>Preview in Workspace</b> when it is done, then take the changes or stop the preview.</p>
			</div>
			<div class="tile s4 reveal" data-reveal style="gap: 18px">
				<div class="mock code" aria-hidden="true">
					<div class="tabs"><span class="on">retry.ts</span><span>client.ts</span><span>upload.test.ts</span></div>
					<div class="lines"><span><span class="ln">41</span>for (let i = 0; i &lt; 3; i++) {</span><span class="hl"><span class="ln">42</span>  await sleep(200 * 2 ** i);</span><span><span class="ln">43</span>  if (await tryUpload()) return;</span></div>
				</div>
				<h3 class="serif s">Follow the agent</h3>
				<p>Every file the agent reads or edits opens at its line as it works.</p>
			</div>
			<div class="tile s4 reveal" data-reveal style="gap: 18px">
				<div class="enh" aria-hidden="true">
					<div class="draft">make uploads not fail so much</div>
					<div class="arrow">${icon('arrow-down')}Enhance · ⌥⌘E</div>
					<div class="better">In <code>src/upload</code>, add exponential backoff with up to 3 attempts, keep the public API unchanged, and add a test for the retry path.</div>
				</div>
				<h3 class="serif s">Enhance prompt</h3>
				<p>Plain words in, a precise prompt out. Review it, or Revert.</p>
			</div>
			<div class="tile s12 index-tile reveal" data-reveal>
				<div class="txt">
					<h3 class="serif">Finds the code in one step.</h3>
					<p>Each workspace keeps a local index of its code, kept current as files and branches change. Agents ask it for code, symbols, related files and a map of the repository, and search the docs you attach, instead of reading file by file. Nothing leaves your Mac.</p>
					<a class="more" href="features/agents.html">How agents find code ${icon('arrow-right')}</a>
				</div>
				<div class="mock list" aria-hidden="true">
					<div class="r on"><span class="n">code_search <span class="q">"retry upload backoff"</span></span><span class="t">3 results · 41 ms</span></div>
					<div class="r"><span class="n">src/upload.ts:4</span><span class="t">uploadInvoice</span></div>
					<div class="r"><span class="n">test/upload.test.ts:7</span><span class="t">retries a 503</span></div>
					<div class="r"><span class="n">find_symbol <span class="q">uploadInvoice</span></span><span class="t">2 callers</span></div>
				</div>
			</div>
		</div>
	</section>

	<section class="sec" id="review" aria-labelledby="review-h">
		<div class="split">
			<div class="sticky">
				<span class="label reveal" data-reveal>Review and safety</span>
				<h2 class="h2 serif reveal head" id="review-h" data-reveal>Nothing lands<br><em>without you.</em></h2>
				<p class="reveal" data-reveal>Default mode asks before every edit and command. Proposed changes open in a diff first. Keep or undo each one in place, or rewind the whole conversation to before any message, files included.</p>
				<a class="more reveal" data-reveal href="features/chat-and-review.html">How chat and review work ${icon('arrow-right')}</a>
			</div>
			<div class="stack" data-stagger>
				<div class="row reveal" data-reveal>
					<span class="n">01</span>
					<div><h3 class="serif">Approval modes</h3><p>Default asks every time. Auto Edit asks only before commands. Plan changes nothing. YOLO is off until you allow it.</p></div>
				</div>
				<div class="row reveal" data-reveal>
					<span class="n">02</span>
					<div><h3 class="serif">Keep, Undo, Rewind</h3><p>Review each change in the file or all at once from Changes. Each reply that changed files undoes in one click.</p></div>
				</div>
				<div class="row reveal" data-reveal>
					<span class="n">03</span>
					<div><h3 class="serif">Secrets stay out</h3><p>Agents cannot read .env files, private keys, cloud credentials or git-ignored files, even through a symbolic link.</p></div>
				</div>
				<div class="row reveal" data-reveal>
					<span class="n">04</span>
					<div><h3 class="serif">Trust, asked once</h3><p>The first time you pick a folder for agents, GeminiCode asks whether to trust it. A repository's setup script for an agent's copy runs only after you have seen it.</p></div>
				</div>
				<div class="row reveal" data-reveal>
					<span class="n">05</span>
					<div><h3 class="serif">Reviews in a sandbox</h3><p>A merge request's checkout is never trusted, so its settings, hooks and MCP servers never run, and the reviewer has read-only tools.</p></div>
				</div>
				<div class="pic reveal" data-reveal>
					${shot('showcase-review', available, 'An agent\'s edits shown in the file, with Keep and Undo above each change')}
				</div>
			</div>
		</div>
	</section>

	<section class="sec" id="projects" aria-labelledby="projects-h">
		<div class="proj reveal" data-reveal>
			<div class="split">
				<div class="copy">
					<span class="label">Projects</span>
					<h2 class="h2 serif" id="projects-h">One chat for the <em>whole feature.</em></h2>
					<p>Talk to a coordinator. It splits larger work into threads, each an agent on its own branch, and passes your follow-ups to the right one. Threads show as cards: open one to talk to it, or try its changes in your own checkout before you keep them. Up to four work at once, and the rest wait their turn.</p>
					<div class="threads" aria-hidden="true">
						<div class="thread" style="--i: 0"><span class="dot ok"></span><span class="n">Thread · API retries</span><span class="mb">Preview in Workspace</span></div>
						<div class="thread" style="--i: 1"><span class="dot warn"></span><span class="n">Thread · Settings UI</span><span class="m w">Approve plan</span></div>
						<div class="thread" style="--i: 2"><span class="dot spin"></span><span class="n">Thread · Docs</span><span class="m">2 repositories</span></div>
					</div>
					<a class="more" href="features/projects.html">How Projects work ${icon('arrow-right')}</a>
				</div>
				<div class="pic">
					${shot('project-threads', available, 'Thread cards in a project chat, with the side panel counting threads by state')}
				</div>
			</div>
		</div>
	</section>

	<section class="sec beyond" id="beyond" aria-labelledby="beyond-h">
		<div class="head">
			<span class="label reveal" data-reveal>Beyond the editor</span>
			<h2 class="h2 serif reveal head" id="beyond-h" data-reveal>The browser and <em>the team's tools.</em></h2>
		</div>
		<div class="bento" data-stagger>
			<div class="tile s6 pic0 reveal" data-reveal>
				<div class="txt">
					<h3 class="serif">A browser your agents can use.</h3>
					<p>Agents open your app, click, type and read the console. Point at an element and <b>Add to Gemini</b>, or pin notes on the page and send them as one list.</p>
					<a class="more" href="features/browser.html">The browser ${icon('arrow-right')}</a>
				</div>
				<div class="frame-b">
					<span class="add" aria-hidden="true">${icon('pointer')}Add to Gemini</span>
					${shot('browser-page', available, 'A cart page open in GeminiCode\'s browser beside the chat, with Add to Gemini in the toolbar')}
				</div>
			</div>
			<div class="tile s6 team reveal" data-reveal>
				<h3 class="serif">From ticket to merge request.</h3>
				<p>Sign in to your team's tools with your own account. Start an agent from a ticket, open the merge request and fix the pipeline and the comments. Review a teammate's merge request with Gemini's draft, your own comments and suggested changes, then post it in one go. Connect more than one Jira site, each named on Home.</p>
				<div class="chips"><span class="chip">Jira</span><span class="chip">Confluence</span><span class="chip">GitLab</span><span class="chip">SonarQube</span><span class="chip">Snyk</span><span class="chip">Figma</span></div>
				<div class="mock mr" aria-hidden="true">
					<div class="r"><span class="k">ACME-412</span><span class="n">Upload retries</span><span class="s">!412 · passed</span></div>
					<div class="r on"><span class="k">ACME-419</span><span class="n">Settings rename</span><span class="s w">2 comments</span></div>
					<div class="r"><span class="k">SONAR</span><span class="n">New code</span><span class="s">0 new issues</span></div>
				</div>
				<a class="more" href="features/team-tools.html">From ticket to merge ${icon('arrow-right')}</a>
			</div>
			<div class="tile s12 conf reveal" data-reveal>
				<div class="txt">
					<h3 class="serif">Confluence pages, drafted for review.</h3>
					<p>Agents read your team's pages and draft new ones or new versions. The <b>Review Page</b> shows a draft against the page: keep or undo each change, and <b>Publish</b> sends only what you kept, merged with edits other people made in the meantime.</p>
					<a class="more" href="docs/team-tools.html#draft-confluence-pages">Drafting Confluence pages ${icon('arrow-right')}</a>
				</div>
				${shot('confluence-review', available, 'A Confluence draft on the Review Page, with the agent\'s changes marked, the page\'s table kept as it is, and Publish Changes', { sizes: '(max-width: 1100px) calc(100vw - 32px), 640px' })}
			</div>
		</div>
	</section>

	<section class="sec" id="install" aria-labelledby="install-h">
		<div class="head">
			<span class="label reveal" data-reveal>Install</span>
			<h2 class="h2 serif reveal head" id="install-h" data-reveal>Four steps.<br><em class="m">Nothing else to install.</em></h2>
		</div>${unsignedNote(latest, 'h3')}
		<div class="four" data-reveal>${steps}
		</div>
		<div class="get-row reveal" data-reveal>
			${primary(c.version ? `Download GeminiCode ${c.version}` : 'Download for Mac', ' big')}
			<span class="meta">${installMeta}</span>
		</div>
	</section>`;
	const app: JsonLd = {
		'@type': 'SoftwareApplication',
		name: 'GeminiCode',
		description: siteDescription,
		url: c.siteUrl,
		applicationCategory: 'DeveloperApplication',
		operatingSystem: 'macOS 26 or later, on Apple silicon',
		isAccessibleForFree: true,
		offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
		license: 'https://opensource.org/licenses/MIT',
		image: `${c.siteUrl}media/og/home.jpg`,
		screenshot: `${c.siteUrl}media/showcase-work-light.webp`,
		softwareRequirements: 'A Google account with a Gemini Code Assist license, and a Google Cloud project',
		sameAs: c.repoUrl,
		author: { '@type': 'Organization', name: 'pulkitjain-org', url: 'https://github.com/pulkitjain-org' },
		...c.version && c.dmg ? {
			softwareVersion: c.version,
			downloadUrl: c.dmg.url,
			fileSize: `${c.sizeMb} MB`,
			releaseNotes: `${c.siteUrl}notes.html`,
			...latest.publishedAt ? { datePublished: latest.publishedAt.slice(0, 10) } : {},
		} : {},
	};
	return layout('GeminiCode: code with Gemini agents, review every change', body, c, 'home', '', {
		path: '',
		description: siteDescription,
		schema: [app, { ...website(c), description: siteDescription }, ...available.has('showcase-work-light.mp4') ? [videoObject(c, 'showcase-work', 'An agent at work in GeminiCode: a Jira ticket\'s task started from Home, the agent\'s chat, and its changes kept in the Changes panel')] : []],
	});
}

// ---- Release notes page ----

/**
 * Gives each h2/h3 in the notes an id, and returns them for the side navigation.
 * A paragraph that is only bold text, such as `**Agents layout**` on a line of
 * its own, reads as a heading, so it becomes an h4 and is listed too.
 *
 * The page's title is the h1, so the notes' headings are renumbered to start
 * at h2 and never skip a level (axe's heading-order rule): notes that open
 * with `### What's new` get an h2. Each keeps the look of the level it was
 * written at through `data-look`, which the page's styles go by.
 */
export function addHeadingIds(notesHtml: string): { html: string; headings: { level: number; id: string; label: string }[] } {
	const headings: { level: number; id: string; label: string }[] = [];
	const used = new Set<string>();
	const boldHeadings = notesHtml.replace(/<p>\s*<strong>([^<]+)<\/strong>\s*<\/p>/g, '<h4>$1</h4>');
	const headingPattern = /<h(?<level>[234])(?<attrs>[^>]*)>(?<inner>[\s\S]*?)<\/h\k<level>>/g;
	const shift = Math.min(4, ...Array.from(boldHeadings.matchAll(headingPattern), match => Number(match.groups!.level))) - 2;
	let previous = 1;
	const html = boldHeadings.replace(headingPattern, (match, written: string, attrs: string, inner: string) => {
		const label = inner.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, '\'').replace(/&quot;/g, '"').trim();
		if (!label) {
			return match;
		}
		const level = Math.min(Number(written) - shift, previous + 1);
		previous = level;
		const existing = /\sid="([^"]+)"/.exec(attrs)?.[1];
		let id = existing ?? (label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section');
		if (!existing) {
			for (let n = 2; used.has(id); n++) {
				id = `${id.replace(/-\d+$/, '')}-${n}`;
			}
		}
		used.add(id);
		headings.push({ level, id, label });
		return `<h${level}${attrs}${existing ? '' : ` id="${attr(id)}"`} data-look="${written}">${inner}</h${level}>`;
	});
	return { html, headings };
}

/** One release's notes: what latest.json would say about it, the notes as HTML and as written. */
interface ReleaseNotes {
	readonly info: LatestRelease;
	readonly html: string;
	readonly body?: string;
}

/**
 * A release notes page: notes.html for the latest release (`root` empty), or
 * notes/<version>.html for any release (`root` `../`), which is the address search engines get.
 */
export function renderNotesPage(latest: LatestRelease, notes: ReleaseNotes | undefined, all: readonly ReleaseNotes[], repo: string, root: string): string {
	const c = context(latest, repo);
	const r = notes && context(notes.info, repo);
	const version = notes?.info.version;
	if (!notes || !r || !version) {
		const empty = `
	<section class="release wrap">
		<div class="aside">
			<a class="back" href="./">← Back</a>
			<div><span class="label">Release notes</span><h1>No release yet</h1></div>
		</div>
		<div class="notes"><p>The first build is on its way. <a href="${attr(c.repoUrl)}/releases">Check GitHub Releases</a>.</p></div>
	</section>`;
		return layout('Release notes · GeminiCode', empty, c, 'notes', '', {
			path: 'notes.html',
			description: 'Release notes for GeminiCode, the Mac code editor with the Gemini CLI built in. The first build is on its way.',
		});
	}

	const own = `notes/${version}.html`;
	// Images copied from the notes sit in notes/ at the site's root.
	const { html, headings } = addHeadingIds(notes.html.replace(/(\s(?:src|href)=")notes\//g, `$1${root}notes/`));
	const top = Math.min(...headings.map(h => h.level));
	const toc = headings.length >= 2 ? `
			<nav class="toc" aria-label="Sections of the notes">
				${headings.map(h => `<a${h.level > top ? ' class="sub"' : ''} href="#${attr(h.id)}">${text(h.label)}</a>`).join('\n\t\t\t\t')}
			</nav>` : '';
	const releaseList = all.length > 1 ? `
			<nav class="toc releases" aria-label="All releases">
				${all.map(each => `<a href="${root}notes/${attr(each.info.version ?? '')}.html"${each === notes ? ' aria-current="page"' : ''}>GeminiCode ${text(each.info.version ?? '')}</a>`).join('\n\t\t\t\t')}
			</nav>` : '';
	const download = r.dmg ? `
			<div>
				<a class="btn primary dl" href="${attr(r.dmg.url)}">${icon('download')}<span class="dl-label">Download ${text(version)}</span></a>
				<small>Apple silicon · ${r.sizeMb} MB · macOS 26 or later</small>
			</div>` : '';
	const sha = r.dmg?.sha256 ? `
			<div class="sha" id="sha">SHA-256 of ${text(r.dmg.name)}<code>${text(r.dmg.sha256)}</code></div>` : '';
	const published = notes.info.publishedAt?.slice(0, 10);

	const body = `
	<section class="release wrap">
		<div class="aside">
			<a class="back" href="${root}./">← Back</a>
			<div>
				<span class="label">Release notes</span>
				<h1>GeminiCode ${text(version)}</h1>
				${r.releasedLong ? `<p class="date">${text(r.releasedLong)}</p>` : ''}
			</div>${download}
			<div>${copyButton(root ? `${version}.md` : 'notes.md')}</div>${toc}${sha}${releaseList}
		</div>
		<div>${unsignedNote(notes.info, 'h2')}
			<div class="notes">${html.trim() ? html : '<p>No notes for this release.</p>'}</div>
			<a class="more" href="${attr(notes.info.notesUrl ?? `${c.repoUrl}/releases`)}">See this release on GitHub ${icon('external')}</a>
		</div>
	</section>`;
	const title = root ? `GeminiCode ${version} release notes` : `Latest release notes · GeminiCode ${version}`;
	return layout(title, body, c, 'notes', root, {
		path: root ? own : 'notes.html',
		canonical: own,
		modified: published,
		description: `What's new in GeminiCode ${version}${r.releasedLong ? `, released ${r.releasedLong}` : ''}: new features, what changes for you, new commands and shortcuts${r.dmg ? ', and the download' : ''}.`,
		image: 'notes.jpg',
		markdown: root ? `${version}.md` : 'notes.md',
		schema: [
			{ '@type': 'WebPage', name: `GeminiCode ${version} release notes`, url: `${c.siteUrl}${own}`, isPartOf: website(c), ...published ? { datePublished: published } : {} },
			breadcrumbs(c, [['Release notes', 'notes.html'], [`GeminiCode ${version}`, own]]),
		],
	});
}

/** 404.html, which GitHub Pages serves at any address on the site that has no page; its links are absolute. */
function renderNotFound(latest: LatestRelease, repo: string): string {
	const c = context(latest, repo);
	const root = new URL(c.siteUrl).pathname;
	const body = `
	<section class="release wrap not-found">
		<div>
			<span class="label">404</span>
			<h1 class="serif">This page isn't here.</h1>
			<p>The address may be mistyped, or the page may have moved. These are good places to look instead:</p>
			<ul>
				<li><a href="${root}">GeminiCode home</a>, with the download</li>
				<li><a href="${root}docs/">The docs</a>, which you can search with <kbd>/</kbd></li>
				<li><a href="${root}notes.html">The latest release notes</a></li>
			</ul>
		</div>
	</section>`;
	return layout('Page not found · GeminiCode', body, c, 'missing', root, {
		path: '404.html',
		description: 'This page of the GeminiCode site does not exist. Try the home page, the docs or the release notes.',
		noindex: true,
	});
}

// ---- Docs ----

/** Every file under `dir`, as paths relative to it with `/` between folders. */
function filesUnder(dir: string): Set<string> {
	if (!fs.existsSync(dir)) {
		return new Set();
	}
	return new Set(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter(entry => entry.isFile())
		.map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')));
}

function copyButton(file: string, label = 'Copy as Markdown', cls = 'copy-md'): string {
	return `<button type="button" class="${cls}" data-copy-md="${attr(file)}" title="Copy this page as Markdown, to paste into a chat or a document">${icon('copy', 'cp')}${icon('check', 'ok')}<span class="copy-label">${text(label)}</span></button>`;
}

function searchDialog(): string {
	return `
	<dialog class="search" aria-label="Search the docs" data-docs-root="">
		<form role="search">
			${icon('search')}
			<input type="search" placeholder="Search features, settings and shortcuts" aria-label="Search the docs" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list">
			<kbd>esc</kbd>
		</form>
		<div class="results" id="search-results" role="listbox" aria-label="Results"></div>
	</dialog>`;
}

/** The list of pages: every group, with the current page's sections under it. */
function docsSidebar(c: Context, current: DocPage | undefined, rendered?: RenderedDoc): string {
	const subs = rendered?.headings.filter(h => h.level === 2) ?? [];
	const groups = docGroups.map(group => `
				<div>
					<h2>${text(group.name)}</h2>
					<ul>${group.pages.map(page => `
						<li><a href="${page.slug}.html"${page === current ? ' aria-current="page"' : ''}>${text(page.title)}</a>${page === current && subs.length ? `
							<div class="subs">${subs.map(h => `<a href="#${attr(h.id)}">${text(h.text)}</a>`).join('')}</div>` : ''}</li>`).join('')}
					</ul>
				</div>`).join('');
	return `
		<aside class="side" aria-label="Documentation pages">
			<button type="button" class="picker" aria-expanded="false"><span><small>Docs</small>${text(current?.title ?? 'Overview')}</span>${icon('chevrons-up-down')}</button>
			<div class="group-list">
				<div><ul><li><a href="./"${current ? '' : ' aria-current="page"'}>Overview</a></li></ul></div>${groups}
				<div>
					<h2>Releases</h2>
					<ul><li><a href="../notes.html">Release notes</a></li></ul>
				</div>
			</div>
			<div class="maint">
				<b>For maintainers</b>
				<a href="${attr(c.repoUrl)}/blob/main/gemini/docs/ARCHITECTURE.md">Architecture</a>
				<a href="${attr(c.repoUrl)}/blob/main/gemini/docs/PROJECTS.md">How Projects work</a>
				<a href="${attr(c.repoUrl)}/blob/main/gemini/docs/RELEASING.md">Releasing</a>
				<a href="${attr(c.repoUrl)}/blob/main/gemini/docs/ROADMAP.md">Roadmap</a>
			</div>
		</aside>`;
}

const numberWords = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/**
 * Writes `docs/`: a page per guide file with its Markdown beside it, the docs
 * home, `all.md` (every page in one file) and `search.json`.
 */
// ---- Feature pages ----

/** features/<slug>.html, one per large part of GeminiCode (features.mts holds what they say). */
function writeFeatures(outDir: string, latest: LatestRelease, repo: string, mediaDir: string): void {
	const c = context(latest, repo);
	const dir = path.join(outDir, 'features');
	fs.mkdirSync(dir, { recursive: true });
	const media = filesUnder(mediaDir);
	for (const page of featurePages) {
		const at = `features/${page.slug}.html`;
		fs.writeFileSync(path.join(dir, `${page.slug}.html`), layout(`${page.name} · GeminiCode`, renderFeature(page, '../', media, icon('arrow-right')), c, 'feature', '../', {
			path: at,
			description: page.description,
			image: `${page.slug}.jpg`,
			schema: [
				{ '@type': 'WebPage', name: `${page.name} · GeminiCode`, description: page.description, url: `${c.siteUrl}${at}`, isPartOf: website(c) },
				breadcrumbs(c, [[page.name, at]]),
				...[page.hero, ...page.sections.flatMap(section => section.media ? [section.media] : [])]
					.filter(item => item.clip && media.has(`${item.name}-light.mp4`))
					.map(item => videoObject(c, item.name, item.alt)),
			],
		}));
	}
	const missing = featureMedia().filter(m => !media.has(`${m.name}-dark.webp`) || !media.has(`${m.name}-light.webp`)).map(m => m.name);
	if (missing.length) {
		console.log(`Feature pages still to get media: ${[...new Set(missing)].join(', ')}.`);
	}
}

/**
 * When each guide page last changed, as YYYY-MM-DD by slug, from its Markdown's last commit.
 * A checkout with history answers from git. The Pages workflow checks out one commit, where git
 * would date every page to it, so there GitHub's API answers. A page it can't date shows none.
 */
async function guideDates(repo: string): Promise<Map<string, string>> {
	const dates = new Map<string, string>();
	const git = (...args: string[]) => execFileSync('git', args, { cwd: guideDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	let shallow = true;
	try {
		shallow = git('rev-parse', '--is-shallow-repository') !== 'false';
	} catch {
		// Not a git checkout: ask GitHub.
	}
	const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
	if (process.env.GITHUB_TOKEN) {
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	}
	for (const page of docPages) {
		const file = `gemini/docs/guide/${page.slug}.md`;
		try {
			if (!shallow) {
				dates.set(page.slug, git('log', '-1', '--format=%cs', '--', `${page.slug}.md`));
				continue;
			}
			const response = await fetch(`https://api.github.com/repos/${repo}/commits?path=${encodeURIComponent(file)}&per_page=1`, { headers });
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			const [last] = await response.json() as { commit: { committer: { date: string } } }[];
			if (last) {
				dates.set(page.slug, last.commit.committer.date.slice(0, 10));
			}
		} catch (err) {
			console.warn(`Could not date ${file} (${err}); its page shows no date.`);
		}
	}
	return new Map([...dates].filter(([, date]) => /^\d{4}-\d{2}-\d{2}$/.test(date)));
}

function writeDocs(outDir: string, latest: LatestRelease, repo: string, pageUrl: string, mediaDir: string, dates: ReadonlyMap<string, string>): void {
	const c = context(latest, repo);
	const docsDir = path.join(outDir, 'docs');
	fs.mkdirSync(docsDir, { recursive: true });
	const media = filesUnder(mediaDir);
	const sources = new Map(docPages.map(page => [page, fs.readFileSync(path.join(guideDir, `${page.slug}.md`), 'utf8')]));
	const search: { page: string; heading: string; text: string; url: string }[] = [];
	const copies: string[] = [];

	docPages.forEach((page, index) => {
		const source = sources.get(page)!;
		const doc = renderMarkdown(source, { root: '../', media });
		const group = docGroups.find(g => g.pages.includes(page))!;
		const previous = docPages[index - 1];
		const next = docPages[index + 1];
		const onPage = doc.headings.filter(h => h.level === 2);
		const updated = dates.get(page.slug);
		const body = `
	<div class="layout">${docsSidebar(c, page, doc)}
		<article class="doc">
			<div class="doc-top">
				<nav class="crumbs" aria-label="Breadcrumb"><a href="./">Docs</a><span class="sep">/</span><span>${text(group.name)}</span><span class="sep">/</span><span class="here">${text(page.title)}</span></nav>
				<div class="acts">
					${copyButton(`${page.slug}.md`, 'Copy as Markdown', 'act')}
					<a class="act" href="${attr(c.repoUrl)}/blob/main/gemini/docs/guide/${page.slug}.md" aria-label="Open the Markdown source on GitHub">${icon('external')}Open .md</a>
				</div>
			</div>
			<h1 class="serif">${text(doc.title)}</h1>
			${doc.lead ? `<p class="lead">${doc.lead}</p>` : ''}
${doc.html}
			<div class="edit-row">
				<span>${updated ? `Updated <time datetime="${updated}">${text(new Date(`${updated}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }))}</time>${c.version ? ` · GeminiCode ${text(c.version)}` : ''}` : c.version ? `Up to date with GeminiCode ${text(c.version)}.` : ''}</span>
				<a href="${attr(c.repoUrl)}/edit/main/gemini/docs/guide/${page.slug}.md">${icon('pencil')}Edit this page on GitHub</a>
			</div>
			<nav class="pager" aria-label="Previous and next page">${previous ? `<a href="${previous.slug}.html"><small>Previous</small><b>${text(previous.title)}</b></a>` : `<a href="./"><small>Previous</small><b>Docs home</b></a>`}${next ? `<a class="next" href="${next.slug}.html"><small>Next</small><b>${text(next.title)} ${icon('arrow-right')}</b></a>` : ''}</nav>
		</article>${onPage.length >= 2 ? `
		<aside class="toc" aria-label="On this page">
			<h2>On this page</h2>
			<nav aria-label="Sections of this page"><span class="rule" aria-hidden="true"></span>${onPage.map(h => `<a href="#${attr(h.id)}">${text(h.text)}</a>`).join('')}</nav>
			<div class="extra"><a href="${attr(c.repoUrl)}/issues">Report a problem</a><a href="shortcuts.html">Keyboard shortcuts</a></div>
		</aside>` : ''}
	</div>${searchDialog()}`;
		const at = `docs/${page.slug}.html`;
		fs.writeFileSync(path.join(docsDir, `${page.slug}.html`), layout(`${doc.title} · GeminiCode docs`, body, c, 'docs', '../', {
			path: at,
			modified: updated,
			description: page.description,
			markdown: `${page.slug}.md`,
			schema: [
				{ '@type': 'TechArticle', headline: doc.title, description: page.description, url: `${c.siteUrl}${at}`, inLanguage: 'en', isPartOf: website(c), about: { '@type': 'SoftwareApplication', name: 'GeminiCode' }, ...updated ? { dateModified: updated } : {} },
				breadcrumbs(c, [['Docs', 'docs/'], [doc.title, at]]),
				...[...source.matchAll(/!\[([^\]]*)\]\(\.\.\/\.\.\/site\/media\/(showcase-[\w-]+)-dark\.webp "clip"\)/g)]
					.filter(([, , name]) => media.has(`${name}-light.mp4`))
					.map(([, alt, name]) => videoObject(c, name, alt)),
			],
		}));
		const markdown = markdownForCopy(source, pageUrl);
		fs.writeFileSync(path.join(docsDir, `${page.slug}.md`), markdown);
		copies.push(markdown);
		search.push({ page: page.title, heading: '', text: page.summary, url: `${page.slug}.html` });
		for (const section of doc.sections) {
			search.push({ page: page.title, heading: section.heading, text: section.text, url: `${page.slug}.html#${section.id}` });
		}
	});

	let number = 0;
	const groups = docGroups.map(group => `
		<div class="group">
			<div class="gh"><h2 class="serif">${text(group.name)}</h2><span>${group.pages.length} ${group.pages.length === 1 ? 'guide' : 'guides'}</span></div>
			<div class="grid3">${group.pages.map(page => `
				<a class="gcard" href="${page.slug}.html">
					<span class="n">${String(++number).padStart(2, '0')}</span>
					<b>${text(page.title)}</b>
					<span>${text(page.summary)}</span>${page.topics.length ? `
					<span class="topics">${page.topics.map(topic => `<span>${text(topic)}</span>`).join('')}</span>` : ''}
					${icon('arrow-right', 'go')}
				</a>`).join('')}
			</div>
		</div>`).join('');
	const features = featureIndex.map(group => `
			<div class="fg">
				<h3>${text(group.name)}</h3>${group.items.map(item => `
				<a class="feat" href="${attr(item.href)}"><div><b>${text(item.title)}</b><span>${text(item.body)}</span></div></a>`).join('')}
			</div>`).join('');
	for (const group of featureIndex) {
		for (const item of group.items.filter(item => !search.some(entry => entry.url === item.href))) {
			search.push({ page: group.name, heading: item.title, text: item.body, url: item.href });
		}
	}
	const count = numberWords[docPages.length] ?? String(docPages.length);
	const home = `
	<section class="dhero" aria-labelledby="docs-h">
		<div class="wrap">
			<span class="label">Documentation</span>
			<h1 class="serif" id="docs-h">Everything GeminiCode does, <em>and how to use it.</em></h1>
			<p>${count[0].toUpperCase()}${count.slice(1)} short guides, written to be read in the order below, or searched when something comes up. Each page ends with where to go next.</p>
			<div class="row">
				<a class="btn primary" href="getting-started.html">Open Getting started ${icon('arrow-right')}</a>
				<a class="btn ghost" href="#all-features">Browse all features</a>
			</div>
		</div>
	</section>
	<section class="home-sec" aria-labelledby="want-h">
		<h2 id="want-h">I want to…</h2>
		<div class="grid4">
			<a class="quick" href="getting-started.html">${icon('rocket')}<b>Install and sign in</b><span>The .dmg, Google sign-in and the project ID.</span></a>
			<a class="quick" href="agents.html">${icon('bot')}<b>Run my first agent</b><span>Home, the Agents pane and what the status dots mean.</span></a>
			<a class="quick" href="review.html">${icon('shield-check')}<b>Understand approvals</b><span>Default, Auto Edit, Plan and YOLO, and what agents can't reach.</span></a>
			<a class="quick" href="team-tools.html">${icon('plug')}<b>Connect my team's tools</b><span>Jira, GitLab, SonarQube, Snyk and Figma, with your own account.</span></a>
		</div>
	</section>
	<section class="groups" aria-label="Guides">${groups}
	</section>
	<section class="allf" aria-labelledby="all-features">
		<div class="ah">
			<h2 class="serif" id="all-features">All features</h2>
			<p>Every feature, one line each, linking to the section that explains it. Scan this when you know what you are looking for.</p>
		</div>
		<div class="grid3">${features}
		</div>
	</section>${searchDialog()}`;
	// Pages folded into others keep their old address: a small page sends the visitor on.
	for (const [slug, to] of Object.entries(movedDocs)) {
		fs.writeFileSync(path.join(docsDir, `${slug}.html`), redirect(to));
	}
	const docsDescription = 'How to use GeminiCode: agents, chat, review, the terminal, projects, the browser, team tools, settings and troubleshooting.';
	fs.writeFileSync(path.join(docsDir, 'index.html'), layout('GeminiCode docs', home, c, 'docs', '../', {
		path: 'docs/',
		description: docsDescription,
		markdown: 'all.md',
		schema: [
			{ '@type': 'CollectionPage', name: 'GeminiCode docs', description: docsDescription, url: `${c.siteUrl}docs/`, isPartOf: website(c) },
			breadcrumbs(c, [['Docs', 'docs/']]),
		],
	}));
	fs.writeFileSync(path.join(docsDir, 'all.md'), `# GeminiCode docs\n\nFrom ${pageUrl}docs/\n\n` + copies.map(copy => copy.replace(/^(#+) /gm, '#$1 ')).join('\n'));
	fs.writeFileSync(path.join(docsDir, 'search.json'), JSON.stringify(search));
}

/** The release notes as Markdown, for Copy as Markdown on the notes page. */
function notesMarkdown(latest: LatestRelease, body: string | undefined): string {
	if (!latest.version) {
		return '# GeminiCode release notes\n\nNo release yet.\n';
	}
	const download = latest.downloads['darwin-arm64'];
	const lines = [`# GeminiCode ${latest.version} release notes`, ''];
	if (latest.publishedAt) {
		lines.push(`Released ${latest.publishedAt.slice(0, 10)}.${download ? ` Download: ${download.url}` : ''}`, '');
	}
	lines.push((body ?? '').replace(/\r\n/g, '\n').trim() || 'No notes for this release.');
	return lines.join('\n') + '\n';
}

/**
 * Browser code is written in TypeScript for the linter; the page gets it with
 * the types stripped, as ES modules that import each other by their .js names.
 */
function toJavaScript(source: string): string {
	return stripTypeScriptTypes(source).replace(/[ \t]+$/gm, '').replace(/(from\s+|import\s+)'\.\/([\w-]+)\.mts'/g, '$1\'./$2.js\'');
}

function text(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function attr(value: string): string {
	return text(value).replace(/"/g, '&quot;');
}

/**
 * The made-up releases a --sample build shows, so the checks see each kind of notes page: 1.0.0,
 * signed; 0.9.0, unsigned, with the steps to open it; and 0.8.0, without a .dmg.
 */
function sampleReleases(repo: string): GitHubRelease[] {
	const older = (version: string, day: string, assets: GitHubAsset[]): GitHubRelease => ({
		tag_name: `v${version}`,
		name: `GeminiCode ${version}`,
		html_url: `https://github.com/${repo}/releases/tag/v${version}`,
		published_at: `2026-10-${day}T12:00:00Z`,
		body: '## What\'s Changed\n\n- Agents mode and Editor mode',
		body_html: '<h2>What\'s Changed</h2><ul><li>Agents mode and Editor mode</li></ul>',
		assets,
	});
	return [
		sampleRelease(repo),
		older('0.9.0', '09', [{ name: 'GeminiCode-0.9.0-arm64-unsigned.dmg', browser_download_url: `https://github.com/${repo}/releases/download/v0.9.0/GeminiCode-0.9.0-arm64-unsigned.dmg`, size: 205_000_000 }]),
		older('0.8.0', '05', []),
	];
}

function sampleRelease(repo: string): GitHubRelease {
	return {
		tag_name: 'v1.0.0',
		name: 'GeminiCode 1.0.0',
		html_url: `https://github.com/${repo}/releases/tag/v1.0.0`,
		published_at: '2026-10-16T12:00:00Z',
		body: 'GeminiCode 1.0.0 for Mac with Apple silicon, built on Code - OSS 1.142.0 with Gemini CLI 0.64.0.\n\n## What\'s Changed\n\n- Projects (preview): a coordinator that splits bigger work into threads\n- Add to Gemini and notes in the browser\n- Safer session approvals\n\n### Known limitations\n\n- No autocomplete.',
		body_html: '<p>GeminiCode 1.0.0 for Mac with Apple silicon, built on Code - OSS 1.142.0 with Gemini CLI 0.64.0.</p><h2>What\'s Changed</h2><ul><li>Projects (preview): a coordinator that splits bigger work into threads</li><li>Add to Gemini and notes in the browser</li><li>Safer session approvals</li></ul><h3>Shortcuts</h3><table><thead><tr><th>Keys</th><th>What it does</th></tr></thead><tbody><tr><td><kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>Up</kbd></td><td>Jump to your previous prompt</td></tr><tr><td><kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd></td><td>Switch between Agents and Editor modes</td></tr></tbody></table><h3>Known limitations</h3><ul><li>No autocomplete.</li></ul>',
		assets: [
			{ name: 'GeminiCode-1.0.0-arm64.dmg', browser_download_url: `https://github.com/${repo}/releases/download/v1.0.0/GeminiCode-1.0.0-arm64.dmg`, size: 212_000_000 },
			{ name: 'GeminiCode-1.0.0-arm64.dmg.sha256', browser_download_url: `sample:${'0123456789abcdef'.repeat(4)}`, size: 100 },
		],
	};
}

if (import.meta.main) {
	main(process.argv[2], process.argv[3]).catch(err => {
		console.error(err);
		process.exit(1);
	});
}
