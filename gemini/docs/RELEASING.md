# Releasing GeminiCode

GeminiCode ships as a Mac app for Apple silicon on macOS 26 or later. Windows, Linux and Intel Macs are not built. Builds are published to this repository's [GitHub Releases](https://github.com/pulkitjain-org/vscode-gemini-cli/releases), and the download page at <https://pulkitjain-org.github.io/vscode-gemini-cli/> always points at the newest one. Share the page, not the release.

A release is a tag on `main`. Pushing the tag starts a workflow that builds, signs, notarizes and publishes the app, then rebuilds the download page. The app does not update itself: it reads the page's `latest.json` and shows a notice when a newer release is out.

## Versions

GeminiCode has its own version, separate from upstream's numbering. The release tag carries it (`v2.0.0`), and the build stamps it into `product.json` as `geminiCodeVersion`, with the bundled CLI's version as `geminiCliVersion`. **About** shows GeminiCode's version with upstream's, as `2.0.0 (Code - OSS 1.151.1)`, and the Gemini CLI's on a line of its own. A build without a stamp, such as a dev build, shows only upstream's version.

There is one stable channel. A tag with a suffix, such as `v2.1.0-rc.1`, publishes a prerelease, which the download page and the update notice ignore.

## Cutting a release

1. Pick a commit of `main` that Gemini CI passed on. The workflow checks this before it builds anything: it fails for a tag whose commit is not on `main`, or on which Gemini CI's **Checks** or **Compile & hygiene**, or **Unit tests (macOS)** of Gemini CI (macOS), did not pass.
2. Tag it and push the tag:

   ```sh
   git tag v2.0.0
   git push origin v2.0.0
   ```

3. [`gemini-release.yml`](../../.github/workflows/gemini-release.yml) runs on a GitHub-hosted Apple silicon runner (`macos-15`). It takes about 40 to 60 minutes, and is free on a public repository.
4. When it finishes, the release holds `GeminiCode-<version>-arm64.dmg` and its SHA-256 checksum.
5. Edit the release's notes down to what changed in the app before you share it. The workflow writes one line naming the versions and then GitHub's generated list of every merged pull request, the site's and the docs' among them, and those notes are what the site's `notes/<version>.html` shows. Or write the release by hand first: the workflow keeps the title and notes of a release that already exists ([Running the workflow by hand](#running-the-workflow-by-hand)).

### Running the workflow by hand

Run **Gemini Release** from the Actions tab:

- With no tag, it builds `GeminiCode-0.0.0-dev.<run>-arm64.dmg` and publishes nothing. Use this to try the pipeline.
- With an existing tag, such as `v2.0.0`, it builds and publishes that tag as a tag push would, for example to retry a failed release.

Every run keeps the `.dmg` and its `.sha256` as workflow artifacts for 14 days. They are uploaded unzipped, so the `.dmg` downloads as is: Chrome can block a `.dmg` inside a `.zip` as a dangerous download.

If the release already exists, for example because it was made in GitHub's UI, the workflow uploads the `.dmg` and checksum to it, replacing any files with the same names, and keeps its title and notes.

## What the workflow does

The workflow has three jobs, split so that the one which installs packages and builds holds neither the Apple secrets nor a token that can write:

- **Version and checks** does step 1 and checks the Apple secrets. It installs nothing.
- **Build** does steps 2 to 6 with a read-only token and no secrets. Every package's lifecycle scripts and the whole build run here. It hands the app on as a workflow artifact (a tar, kept for a day), with its SHA-256.
- **Sign and publish** checks that checksum, then does steps 7 to 12 with the Apple secrets and the write token. Its only install is the signing tools in `build/`, from the lockfile and without lifecycle scripts.

A package that turned hostile could still change the app the build produces. What the split keeps from it is the Developer ID certificate, the notary key and the right to publish.

The steps:

1. For a tag, checks that its commit is on `main` and that Gemini CI passed on it (the GitHub API's comparison with `main`, and the commit's check runs).
2. Stamps the version and the bundled CLI's version into `product.json`.
3. Installs dependencies, leaves out upstream's Copilot extension, bundles the pinned Gemini CLI (`pnpm run bundle-cli` in `extensions/gemini`), writes the Gemini extension's `ThirdPartyNotices.txt`, and builds the app with `pnpm run gulp vscode-darwin-arm64-min`. The notices come from `gemini/scripts/third-party-notices.mts`: the bundled CLI's Apache-2.0 licence, the packages bundled into the extension, the emoji data and ripgrep. The build leaves out the Copilot SDK's runtime, about 140 MB that GeminiCode never runs (`build/gulpfile.vscode.ts`).
4. Checks what the app holds: the bundled CLI with its ripgrep (`bundle/vendor/ripgrep/`) and GeminiCode's output cap, the extension's notices and the stamped version. It also checks what the app must not hold: the Copilot extension, the Copilot SDK's runtime, and a second copy of mermaid. Mermaid's webviews are one build that shares its copy (`webview-out/`, upstream's own build).
5. Sets the app's `LSMinimumSystemVersion` to macOS 26 (`GEMINI_MIN_MACOS`) and checks that its executable is arm64 only. Electron declares an older minimum, and its packager has no option for it. With this set, macOS refuses to open the app on an older release or an Intel Mac, and says why.
6. Copies the layered app icon, `resources/darwin/Assets.car` (compiled by `gemini/scripts/make-icons.sh`, see [branding/README.md](../branding/README.md)), into the app and names it in `Info.plist`, so the Dock and Finder use it.
7. Signs the app with the Developer ID, using upstream's `build/darwin/sign.ts`: hardened runtime and upstream's entitlements for the app and each helper.
8. Notarizes the app with `notarytool` and staples the ticket.
9. Packs a `.dmg` with upstream's `build/darwin/create-dmg.ts` (drag to Applications), then signs, notarizes and staples the `.dmg` too.
10. Publishes the GitHub Release with the `.dmg`, its checksum and release notes that name the upstream and bundled CLI versions, followed by GitHub's generated notes. A version with a suffix is marked as a prerelease.
11. Starts the download page build. A release made with the workflow's own token fires no release event, so the workflow starts the page build itself.
12. For a release that is not a prerelease, opens a `Benchmark <version>` issue as the reminder to run the benchmark ([bench/README.md](../bench/README.md)). If issues are off for the repository, it prints a warning instead.

Without the Apple secrets, a prerelease (`v2.1.0-rc.1`) or a dev build gets an ad hoc signature in place of steps 7 to 9. The file is then named `GeminiCode-<version>-arm64-unsigned.dmg`, the release title ends in "(unsigned)", and the notes explain how to open it. A stable tag without the secrets fails before it builds, and so does any run with only some of the six secrets set, so a missing or mistyped secret cannot quietly publish an unsigned release.

## The download page

[`gemini-pages.yml`](../../.github/workflows/gemini-pages.yml) builds the site with [`gemini/site/build.mts`](../site/build.mts) and deploys it to GitHub Pages. The build reads the latest release (drafts and prereleases are skipped) and writes the pages below.

Every page comes in two palettes from one set of tokens in `site.css`: Mist, a cool light one and the default, and Charcoal, a warm dark one. The **Dark**, **Light** and **System** switch in the nav picks between them, and without a choice the system decides.

### `index.html`, the landing page

The landing page has, in order:

- The hero: a **New** pill linking to the release's headline feature (change it with each release that has one), the headline, **Download for Mac**, and a line with the version, macOS 26 or later, Apple silicon, the download size and the licence (MIT). Sixteen small cards circle the headline on two rings: parts of the app (`orbitTools`) and four agents (`orbitAgents`), one of which at a time waits for the visitor, who can click it to approve it. The cards are decoration, drawn only with JavaScript and hidden from screen readers.
- A strip of things you can do.
- The feature map, **See what GeminiCode can do**: six areas around the app, each with its parts (`mapHubs`). Pointing at a part opens a card about it, and **Trace a task** lights the parts a whole task goes through, step by step (`mapTraces`). In a narrow window and without JavaScript the same areas are a list of cards.
- The five steps from a plan to kept changes, each with its part of a drawn stage. The Review step holds the review card, described below.
- Sections on agents, review and safety (with what each approval mode does), Projects, and the browser and team tools, which link to the feature pages.
- The install steps, with the steps to open an unsigned build when the release is unsigned.

The review card shows three changes an agent proposes to an upload client, each with **Keep** and **Undo**, which a visitor can press, take back and start over. It is a drawn simulation, not a screenshot, and says so on the card; no model runs and nothing is sent. Its changes are `reviewChanges` and its markup `reviewCard()` in `build.mts`, and its behaviour is in `landing.mts`. Without JavaScript every step shows and the card stays a plain diff. Keep its words true to what the app's review does.

All of the page's text is written out in `build.mts`: in `renderPage()` the strip (`strip`), the five steps (`flowSteps`) and the install steps (`installSteps`), and above it the review card (`reviewChanges`), the hero's cards and the feature map. Update it when a release changes the headline features, and keep every sentence true to the README and the guide.

The landing page draws the app in HTML and shows no screenshot. Its sections alternate between the page's ground and a band. Which sections take the band differs between the light and the dark palette (the `--band` tokens in `site.css`), so that the dark page ends on a lighter section above its near-black footer.

### `features/`

One page for each large part of GeminiCode: Agents, Chat and review, Projects, Browser, and Connected tools. They sit between the landing page and the docs, and are linked from the **Features** menu at the top of every page and from the footer. Each has a clip or screenshot, how it works in four steps, a few sections with a shot each, good-to-know notes, and links into the docs.

What they say is in [`gemini/site/features.mts`](../site/features.mts) (`featurePages`), and their media are named there. The build prints any that are missing.

### `docs/`

The user docs: a page per Markdown file in [`gemini/docs/guide/`](guide/), rendered by [`gemini/site/docs.mts`](../site/docs.mts).

- The page list and its groups are in `docs.mts` (`docGroups`), and so is the docs home's **All features** list (`featureIndex`). Add a page there when you add a guide file, and a feature there when a release adds one.
- Each page is also written as `<page>.md` for **Copy as Markdown**, and `all.md` holds every page. `search.json` feeds the search box.
- The guide's images point at `gemini/site/media/` (docs-only ones are in `media/docs/`), so they show on GitHub too. An image whose title is `"clip"` plays that showcase clip on the site, and a `-dark.webp` image switches to its `-light.webp` copy on light pages when there is one.

Update the guide in the same pull request as the feature. The site always describes what is on `main`, and the Pages workflow publishes it as soon as it merges.

### `notes.html` and `notes/`

Every published release (drafts and prereleases left out) has a page of its own, `notes/<version>.html`, so old notes keep their address. `notes.html` shows the latest, and names its version page as the canonical address for search engines.

Each page has the download button and checksum when the release has a `.dmg`, **Copy as Markdown** (`notes.md`, or `notes/<version>.md`), and a list of every release. Its `##` and `###` headings, and lines that are only bold text, become the side navigation. Images pasted into the notes are copied onto the site, because GitHub's links to them expire.

### `latest.json`

The version, download and release links. The app's update notice reads it, so keep its `version`, `url` and `notesUrl` fields stable.

### Search engines, link previews and AI tools

Every page's `<head>` has a canonical address, Open Graph and Twitter tags, and schema.org JSON-LD: a `SoftwareApplication` on the landing page, built from the latest release, and breadcrumbs on the other pages. `layout()` in `build.mts` writes them from each page's `PageMeta`. Descriptions are at most 160 characters: the feature pages' are in `featurePages` (`description`), the docs pages' in `docGroups`.

The build also writes:

- `sitemap.xml`, listing every page that may be indexed. Submit it once in Google Search Console.
- `llms.txt`, which says in a few lines what GeminiCode is and links each docs page's Markdown copy, for AI tools.
- `404.html`, which GitHub Pages serves for any address on the site that has no page.

Every product screenshot can be opened full size, and every clip is described as a `VideoObject`, with its duration read from the MP4 and its date from `clipDates` in `build.mts`. The build stops when a clip has no date there, so add one with each new clip, and change it when a clip is retaken. Docs pages show when their Markdown last changed and list it in `sitemap.xml`, from git, or from GitHub's API in the Pages workflow's one-commit checkout. Pages that may be indexed allow large image previews (`max-image-preview:large`).

Link previews use the 1200 × 630 JPEG cards in `media/og/`, one for the landing page, one per feature page and one for the release notes. A card is the page's headline in the site's fonts over its light screenshot, kept to the middle square because some apps crop previews that way. `node gemini/site/og.mts [name ...]` remakes them (all when no name is given) with Google Chrome and ffmpeg; the words and the screenshot of each are in its `cards`. Remake a card when its screenshot is retaken.

The same script makes `gemini/branding/social-preview.jpg` (its `github` card, 1280 × 640: the mark, the name and the headline on Charcoal, with no screenshot). GitHub shows it for links to the repository. Upload it by hand in the repository's Settings → General → Social preview, and again whenever it is remade.

### Screenshots and clips

The site's media are in `gemini/site/media/`, each in a `-dark` and a `-light` copy taken from the app at 1440 × 900 points in GeminiCode Dark and Light:

- Screenshots are `<name>-<theme>.webp`, 2000 × 1250, each with a `<name>-<theme>-1000.webp` copy that phones get through `srcset`. Make it with `cwebp -q 80 -m 6 -resize 1000 0 <name>-<theme>.webp -o <name>-<theme>-1000.webp` whenever a screenshot is added or retaken.
- Clips are `showcase-<id>-<theme>.mp4` (2000 × 1250, H.264), each with its last frame as `showcase-<id>-<theme>.webp`, used as the poster.

A missing screenshot or clip leaves a labelled placeholder frame. Take every screenshot and clip from the real app, never a mockup, and retake them when a release changes what they show. [MEDIA-TODO.md](../site/MEDIA-TODO.md) records when each was taken and what is missing.

### Fonts

The Geist, Geist Mono, Bricolage Grotesque and Newsreader fonts in `gemini/site/fonts/` are served with the site, so it loads nothing from other sites. Each is cut to the weights the site uses (fontTools' instancer), and `fonts.css` declares them.

The fonts never hold up the first paint. On a session's first page, `page.mts` loads `fonts.css` once the browser reports the first paint, and the text shows until then in local fallback faces that `site.css` scales to the web fonts' measurements, so the swap moves nothing. Later pages in the session load `fonts.css` before their first paint, from the cache. Change a font file and the fallback numbers in `site.css` need measuring again.

### Checks before deploying

Three checks run before the upload, and any failure stops the deploy:

- `gemini/site/check-seo.mts` checks every page's title, description, canonical address, Open Graph tags and JSON-LD, and that `sitemap.xml`, `llms.txt` and `404.html` match the pages.
- `gemini/site/check-a11y.mts` runs axe-core on every page, with the screenshot viewer open on pages that have one. Any violation fails it.
- `gemini/site/check-lighthouse.mts` runs Lighthouse on the landing page, the docs home, the Chat and review feature page and the Chat docs page. A score under its floor fails it: accessibility 100, the rest 90. All four pages score 100 for performance locally.

Gemini CI runs the same checks on the sample build, so a pull request sees them first.

### When the page is rebuilt

The Pages workflow runs:

- when a release is published, edited, unpublished or deleted;
- when `gemini/site/`, `gemini/docs/guide/`, `gemini/branding/icon.svg` or the workflow itself changes on `main`;
- when the release workflow starts it;
- by hand.

It always deploys from `main`, because the `github-pages` environment accepts only the default branch. Turn Pages on once: **Settings → Pages → Source: GitHub Actions**.

A release published by hand has no `.dmg` until the release workflow uploads it. Until then the page keeps offering the newest release that has one, and the upload rebuilds the page.

### Previewing

Run `node gemini/site/build.mts /tmp/site --sample` (or `--none`, for the page before the first release) and open `/tmp/site/index.html`. A real build needs network access to the GitHub API.

## Opening an unsigned build

An unsigned build is one made without the Apple secrets. macOS blocks it on first launch. After dragging it to Applications:

1. Open GeminiCode once. macOS says it cannot verify it; choose **Done**.
2. Open **System Settings → Privacy & Security**, scroll to Security and choose **Open Anyway** next to GeminiCode.

Or, in Terminal: `xattr -dr com.apple.quarantine /Applications/GeminiCode.app`.

## Apple setup

Signing needs a paid Apple Developer Program membership. Do these steps once, as the account holder.

### Developer ID Application certificate

1. On a Mac, open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email, choose **Saved to disk**, and save the `.certSigningRequest`.
2. At [developer.apple.com → Certificates](https://developer.apple.com/account/resources/certificates/list), choose **+**, then **Developer ID Application** (the G2 Sub-CA), and upload the request.
3. Download the certificate and double-click it to add it to your login keychain.
4. In Keychain Access, under **My Certificates**, right-click **Developer ID Application: <name> (<team ID>)** and choose **Export**. Save it as a `.p12` with a strong password.
5. Encode it: `base64 -i DeveloperID.p12 | pbcopy`.

### App Store Connect API key

1. At [App Store Connect → Users and Access → Integrations → Team Keys](https://appstoreconnect.apple.com/access/integrations/api), create a key with the **Developer** role.
2. Download the `AuthKey_<key ID>.p8` file. Apple lets you download it only once.
3. Note the **Key ID** and the **Issuer ID** shown on that page.

Your **Team ID** is under [Membership details](https://developer.apple.com/account#MembershipDetailsCard).

### Repository secrets

In **Settings → Secrets and variables → Actions**, add:

| Secret | Value |
| --- | --- |
| `MACOS_CERTIFICATE` | The base64 of the `.p12`. |
| `MACOS_CERTIFICATE_PASSWORD` | The `.p12` password. |
| `APPLE_API_KEY` | The contents of the `.p8` file, as is or base64-encoded. |
| `APPLE_API_KEY_ID` | The key ID. |
| `APPLE_API_ISSUER_ID` | The issuer ID. |
| `APPLE_TEAM_ID` | The team ID; the workflow uses it to pick the right certificate. |

With the six secrets set, every tag publishes a signed and notarized build. To check the setup, tag a prerelease such as `v2.1.0-rc.1` on a commit of `main` that Gemini CI passed on, and open its `.dmg` on a Mac: it should open without a warning. A run started by hand with no tag is a dev build of whatever branch it was started on, and is never signed with the Developer ID.

## When notarization fails

The workflow prints Apple's log, which names each file Apple rejected. Upstream's signing script signs every binary in the app. The bundled Gemini CLI is JavaScript apart from the ripgrep GeminiCode adds to it (`bundle/vendor/ripgrep/rg-darwin-arm64`), which the script signs with the rest. When something with a native binary is added to the app, make sure `build/darwin/sign.ts` reaches it.
