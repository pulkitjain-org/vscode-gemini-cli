# GeminiCode

GeminiCode is a fork of VS Code (Code - OSS) with the [Gemini CLI](https://github.com/google-gemini/gemini-cli) built in as its coding agent. It runs the official `gemini` CLI over the [Agent Client Protocol](https://agentclientprotocol.com), so you get the CLI's agent, sign-in and Gemini Code Assist licence inside a full editor.

The fork's product code lives in [`../extensions/gemini/`](../extensions/gemini/). This folder holds everything else it adds: the documentation, the site, the patch series over upstream, and the scripts that check and release it. Start here if you want to build GeminiCode, change it, or understand how it works. If you only want to use it, read the [user docs](https://pulkitjain-org.github.io/vscode-gemini-cli/docs/) instead.

> [!IMPORTANT]
> The agent is not sandboxed. Its shell and search tools run with your permissions. **Default** mode asks before every change and command; use **Auto Edit** and **YOLO** only in folders you trust.

## What GeminiCode does

Each area in a few lines, with the guide page that covers it:

- **Agents.** Several agents side by side, each in its own tab and folder. An agent can work on a branch of its own, whose work you try in your workspace before keeping it, and you can fork one when the work splits. A column beside each chat opens the agent's changes, browser, terminal and files, and **Expand** gives any of them the whole window. [Agents](docs/guide/agents.md)
- **Chat.** A composer with context, slash commands, Enhance prompt and Plan mode. You can edit and comment on plans, and on the Markdown files an agent writes, before Gemini revises them. Steer or queue messages while an agent works, ask side questions, react to replies with an emoji, and compress long chats. [Chat and prompting](docs/guide/chat.md)
- **Review.** Approval modes, permission cards, Keep and Undo in the file, Rewind, inline edit, and **Review** for your uncommitted changes, an agent's changes or a merge request. [Review and safety](docs/guide/review.md)
- **Terminal.** Each agent has a terminal. A reply's shell commands run there with one click, and terminal output goes back to Gemini. [Terminal](docs/guide/terminal.md)
- **Projects.** A coordinator that splits larger work into threads, each an agent on its own branch, whose work you try in your workspace and keep, or take back. [Projects](docs/guide/projects.md)
- **Browser.** A browser agents can use, with Add to Gemini and notes on the page. [Browser](docs/guide/browser.md)
- **Workspace index.** A local index of each workspace, and of attached docs, that agents search in one step, with the editor's language servers behind it and a `research` tool for broad questions. [Workspace index and docs](docs/guide/agents.md#workspace-index-and-docs)
- **Team tools.** Jira (one site or several), Confluence, GitLab, SonarQube, Snyk and Figma with your own account: from ticket to merged merge request, merge request reviews, and Confluence pages agents draft for you to review and publish. [Team tools](docs/guide/team-tools.md)
- **Setup.** A bundled Gemini CLI that offers its own updates, folder trust asked once per repository, and the **Settings** page, which holds every setting and what agents load: MCP servers, skills, rules and trusted folders. [Getting started](docs/guide/getting-started.md), [The Settings page](docs/guide/helpers.md), [Settings](docs/guide/settings.md)

## What is in this folder

Documentation:

- [docs/guide/](docs/guide/): the user docs, one page per area, published as the [GeminiCode docs](https://pulkitjain-org.github.io/vscode-gemini-cli/docs/). They describe what is on `main`; update them in the same pull request as the feature.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how GeminiCode works and why, including the security model and the [design rules](docs/ARCHITECTURE.md#design-rules).
- [docs/PROJECTS.md](docs/PROJECTS.md): how Projects work inside: the coordinator and its threads, how prompts move between them, and what drives the coordinator's decisions.
- [docs/DEBUG_MODE.md](docs/DEBUG_MODE.md): the design of Debug mode, where an agent debugs from evidence of the running program, with the debugger, marked log lines and their cleanup. It is built behind the `gemini.debugMode.enabled` setting, which is off by default.
- [docs/AGENTIC_WORKFLOWS.md](docs/AGENTIC_WORKFLOWS.md): the proposal for checking and verifying an agent's work, which Verify came from.
- [docs/FINDINGS.md](docs/FINDINGS.md): Gemini CLI behaviour and measurements the design relies on.
- [docs/RELEASING.md](docs/RELEASING.md): versions, cutting a release, the download page, and Apple signing.
- [docs/ROADMAP.md](docs/ROADMAP.md): open work and risks.
- [docs/adr/](docs/adr/): the decisions that shape the fork, one record each.

Tools and assets:

- [site/](site/): the generator for the download page, the feature pages and the docs site (`build.mts`), which the Pages workflow runs.
- [bench/](bench/README.md): the benchmark's tasks and results.
- [branding/](branding/README.md): icon sources.
- [patches/](patches/) and [upstream.json](upstream.json): the fork's edits to upstream files, as a patch series over the pinned upstream tag.
- [scripts/](scripts/):
  - `ci-checks.sh` runs Gemini CI's checks locally for what a branch changes ([Developing](#developing)). `ci-files.sh` holds the file lists and path patterns it and `gemini-ci.yml` both read.
  - `upstream-series.sh` lists, regenerates, applies and checks the patch series.
  - `bump-cli.sh` pins the bundled Gemini CLI to a release, with its checksum from npm, for the upstream workflow.
  - `commit-policy.sh` holds the commit and branch rules, which the git hooks and Gemini CI's Policy job both run.
  - `third-party-notices.mts` writes the Gemini extension's licence notices, for the release build.
  - `list-fork-touches.sh` lists every `GEMINI-FORK` marker in upstream files and, given an upstream ref, every upstream file that differs from it.
  - `notarize.sh` sends a signed build to Apple's notary service, for the release workflow.
  - `make-icons.sh` builds the app icon from `branding/`: the layered macOS 26 icon catalog, the classic `.icns`, the `.dmg` background and the workbench's `code-icon.svg`. `render-svg.swift` is its renderer.
  - `git-hooks/` holds the commit and push hooks. Install them once per clone with `git-hooks/install.sh`, which keeps any hook it replaces as `<hook>.backup-<time>`. What it installs are shims that run these files from the checkout in use.

The repository's top-level README and AGENTS files point here, and its SECURITY.md is the fork's own. CONTRIBUTING.md and the `.github` agent instructions are upstream's and stay unchanged, so upstream merges stay clean.

## Issues and security

To report a bug, run **Gemini: Report a Problem**. It opens a report with the GeminiCode and Gemini CLI versions, the last failed turn and the recent log lines. Email addresses, account names, project IDs, your home folder and anything that looks like a key are taken out. Read it over, then paste it into a [GitHub issue](https://github.com/pulkitjain-org/vscode-gemini-cli/issues) or a message to the maintainers.

Report vulnerabilities privately through [GitHub's vulnerability reporting](https://github.com/pulkitjain-org/vscode-gemini-cli/security/advisories/new), never in a public issue.

## Contributing

Put new code in `extensions/gemini/` and follow the [design rules](docs/ARCHITECTURE.md#design-rules). Keep `src/acp` free of `vscode` imports, so its logic can be unit tested. If you change the messages between the chat view and its webview (`src/host/chatProtocol.ts`), bump `chatProtocolVersion` and set `chatProtocolHash` to the value `test/acp/chatProtocolHash.test.ts` names; the test fails until both are done.

Commits are authored as the repository owner, branches start with `task/`, `feature/` or `bugfix/`, and nothing names an AI tool; [AGENTS.md](../AGENTS.md#commits-branches-and-pull-requests) has the full rules. `scripts/commit-policy.sh` checks them: the hooks in `scripts/git-hooks/` run it on commit and push, and Gemini CI's Policy job on every pull request.

## Developing

### Building and running

```sh
nvm use                  # Node from .nvmrc
pnpm install             # the pnpm version package.json pins; another pnpm downloads it
pnpm run watch            # keep running; rebuilds the workbench, extensions and the chat webview
./scripts/code.sh        # launches the branded dev build
```

The repository installs with pnpm, as upstream does. `extensions/gemini` is an install root of its own (`separateRoots` in `build/npm/dirs.ts`), with its own `pnpm-workspace.yaml` and `pnpm-lock.yaml`, so an upstream release never rewrites the fork's lockfile. The root `pnpm install` installs it in its postinstall. `pnpm install` in `extensions/gemini` installs it alone, which is all the extension's own checks need besides the built-in extensions' shared esbuild. Both lockfiles hold back a release until it is seven days old (`minimumReleaseAge`).

The dev build uses a Gemini CLI you installed from GeminiCode, or the `gemini` on your `PATH`. To run it on the bundled CLI, as a release does, run `pnpm -C extensions/gemini run bundle-cli` once.

### Working on the extension

One command keeps what the app loads built, and one starts a test instance of the installed app on it:

```sh
cd extensions/gemini
pnpm run dev          # keep running: rebuilds out/ (what a development host loads) and media/ (the webviews) as files change
pnpm run dev:app      # a second, throwaway instance of /Applications/GeminiCode.app running this checkout; reload its window after a rebuild
```

`dev:app` takes the folder to open as its argument and uses a profile of its own, removed when the instance quits. Agents in it run for real, so give it a throwaway folder. The `geminicode-real-app` skill in `.agents/skills/` has the rest.

A development host loads `out/`, one file per module. The app ships `dist/`, the bundles, with their chunks loaded on first use. A change to what is in which chunk, or to how a chunk is loaded, shows only in `dist/`. To see it, run both commands with `--dist` (`pnpm run dev -- --dist`, `pnpm run dev:app -- --dist`), which runs the bundles `pnpm run check` builds.

If the chat view warns that its script is out of date, the webview bundle in `media/` is older than the extension. Keep `pnpm run dev` running in `extensions/gemini` (or the root's `pnpm run watch`), or run `pnpm run gulp compile-extension-media`, then reload the window.

### The extension's checks

In `extensions/gemini`:

```sh
pnpm run check:quick   # while editing: the four type checks, and the tests of the files changed against origin/main
pnpm run check         # before a push: both bundles, the unit tests (budgets included) and the four type checks
```

`pnpm run check` (`scripts/check.mts`) builds with `node esbuild.mts` and `node esbuild.webview.mts`, then runs `vitest run`. Beside them, from the start, it runs `tsc --noEmit` on `tsconfig.json`, `webview-src/tsconfig.json`, `tsconfig.test.json` and `tsconfig.scripts.json` (the bundlers, `scripts/`, the site's scripts and `gemini/scripts/*.mts`). The first failure ends the run, so a type error shows in seconds.

The two builds rebuild `dist/` and `media/`, and the size budgets in `test/perf/budgets.test.ts` read those files. That is why `check` builds before it tests, and why you rebuild before trusting the budgets when you run the tests by hand. `check:quick` builds nothing and leaves the budgets out, so it is not a stand-in for `check`.

The tests are two projects that run one after the other: `unit`, and `perf` (`test/perf/`), whose time budgets run a file at a time once the unit tests have finished.

Most tests run against a scripted fake ACP agent. The real-CLI tests (`test/acp/real*.test.ts`) cover the `initialize` handshake, the tool policy, sessions, Rewind and the contract in `src/acp/cli/`. They run against the CLI that `GEMINI_CLI_PATH` names: its `gemini` executable, its `bundle/gemini.js`, or `bundled` for the copy `pnpm run bundle-cli` puts in `cli/<version>/`. Locally they are skipped without it. In CI they run against the bundled copy, and fail when it is missing.

Then, from the repository root, lint the files you changed with `pnpm run oxlint <files>`.

### Before a pull request

Run Gemini CI's checks for what your branch changes. The quick set takes under a minute; CI runs the full set on every push.

```sh
gemini/scripts/ci-checks.sh                        # quick: workflow files, lint of the changed files, hygiene, patch series, knip.json's entries, type checks
GEMINI_FULL_CHECKS=1 gemini/scripts/ci-checks.sh   # full: adds both bundles, the unit tests, the site's build and SEO check when gemini/site changed, and the compile when an upstream file changed
```

Both check the files your branch's commits change against `origin/main` (pass another base as the first argument), as those files are in the working tree, so commit or stash other edits first. The files it lints and hygiene-checks, and the paths that decide whether the site is built or the full compile is needed, are the lists CI uses: both read `gemini/scripts/ci-files.sh`.

Install the git hooks once per clone with `gemini/scripts/git-hooks/install.sh`, and the pre-push hook runs the quick set on every push. `GEMINI_SKIP_CHECKS=1` skips it there, for a push that only needs CI's result. The installed hooks are shims that run `gemini/scripts/git-hooks/` of the checkout in use, so a change to a hook needs no second install. A clone whose hooks are whole copies of the scripts, rather than shims, needs `install.sh` run once more.

The hook checks the commit being pushed. When that is not the commit checked out (`git push origin other-branch`), the script checks it in a scratch worktree with this checkout's installed packages linked in, which takes a full checkout longer. By hand, pass the commit as the second argument.

The patch series check compares the working tree with the pinned upstream tag, which is how it sees an upstream file edited without a patch. A clone without the tag gets a note and the rest of the check; CI fetches the tag and fails without it. To have the tag locally:

```sh
git fetch --no-tags --depth 1 https://github.com/microsoft/vscode.git refs/tags/<tag>:refs/tags/<tag>
```

### When you change an upstream file

Run `gemini/scripts/upstream-series.sh regenerate` and commit `gemini/patches/` with the change ([Touching upstream files](#touching-upstream-files)). Then run `pnpm run compile` from the root, and the fork's tests in upstream code with upstream's runner:

```sh
gemini/scripts/upstream-series.sh tests    # the tests the fork adds or edits under src/, which CI runs
./scripts/test.sh --run src/vs/platform/browserView/test/electron-main/geminiAgentFiles.test.ts
```

CI's list is the first command's output, read from `gemini/patches/`. A new test of the fork's in upstream code therefore runs in CI once the series is regenerated, with no list to add it to.

## CI

[`gemini-ci.yml`](../.github/workflows/gemini-ci.yml) runs on pull requests and pushes to `main`, and can be run by hand. It holds only jobs that can say something about a pull request's own change:

- **Policy**, on pull requests: the branch starts with `task/`, `feature/` or `bugfix/`, and every commit from the base branch to the pull request's head is authored and committed as the repository owner and names no AI tool (`scripts/commit-policy.sh`, as the git hooks run it). A pull request that moves the upstream tag leaves out upstream's own history up to that tag. A merge commit made with GitHub's **Update branch** button is GitHub's, so merge `main` into a branch locally instead.
- **Checks**:
  - The Gemini workflow files parse, and the fork's files pass lint and hygiene, including its own files beside upstream's (listed in `gemini/patches/ADDED`).
  - The patch series matches `HEAD`, with every edited upstream code file marked. The job fetches the pinned upstream tag for this, since only the tag shows an upstream file edited with no patch. The fork's test of its build script edit runs.
  - The extension, its tests, the webview and the build and release scripts type-check, and both bundles build.
  - The bundled CLI is downloaded and checked as a release build does it (checksum, patch, ripgrep and the contract in `src/acp/cli/`), and the third-party notices are written.
  - The unit tests run, the real-CLI tests among them against the bundled CLI.
  - `knip.json` must match the bundlers' entries (`scripts/knip-config.mts`). The job then prints knip's list of unused exports and files, as a report that never fails.
- **Download page**, when the site or what it is built from changed: the page builds from a sample release and passes its SEO, axe and Lighthouse checks, with the check tools installed from `gemini/site/checks/package-lock.json`. It is a job of its own because it needs only Node. A skipped job counts as passing.
- **Compile & hygiene**: the whole fork compiles, upstream's hygiene check passes, and the fork's tests in upstream code (every test it adds or edits under `src/`, as `upstream-series.sh tests` lists them) run in Electron under `xvfb-run`. A pull request that only changes `extensions/gemini/`, `gemini/`, the Gemini workflows or top-level Markdown files skips this job, because Checks covers those files; a skipped job counts as passing.

Two workflows hold what a pull request's change cannot break, or what costs too much to run on each one:

- [`gemini-ci-macos.yml`](../.github/workflows/gemini-ci-macos.yml), **Unit tests (macOS)**, on pushes to `main` and by hand: both bundles and the unit tests on a macOS runner, the one platform the app ships for, without the real-CLI tests (`GEMINI_NO_REAL_CLI=1`). Not on pull requests: a macOS runner costs ten times a Linux one.
- [`gemini-cli-releases.yml`](../.github/workflows/gemini-cli-releases.yml), **Real CLI (latest)** and **Real CLI (preview)**: only the real-CLI, contract and patch tests, against npm's `latest` and `preview`. Every day, since a new CLI release is what breaks them, and on a pull request that changes `src/acp/`, those tests or the extension's packages. A failure on `preview` shows on the run without failing it. The bundled CLI is not among them: Checks runs every test against it.

No job scans with Snyk. The one there was passed without scanning, since the repository has no `SNYK_TOKEN` secret; add a job with the secret to gate on it.

Every job installs with pnpm, from a store cached on the lockfiles, so an install downloads only what changed. A newer push to a pull request cancels its older run. Every push to `main` keeps its run, because a release is cut only from a commit Gemini CI passed on: each commit there is a concurrency group of its own, so a waiting run is never dropped for a newer one.

The intended protection for `main`, which the owner turns on in the repository's ruleset: pull requests only, with **Policy**, **Checks** and **Compile & hygiene** required to pass, and no bypass outside pull requests. Until it is on, nothing stops a red build from merging, so check the run before merging.

Packaged builds come from [`gemini-release.yml`](../.github/workflows/gemini-release.yml), which a version tag starts, and the download page from [`gemini-pages.yml`](../.github/workflows/gemini-pages.yml); see [RELEASING.md](docs/RELEASING.md).

Gemini CI, Gemini Release and Gemini Pages, with [`gemini-upstream.yml`](../.github/workflows/gemini-upstream.yml) below, are the only workflows the repository runs. The repository never sends anything back to upstream, so upstream's workflows (its pull request tests, CodeQL, the component fixtures and the rest) and its Dependabot config are not in it. Turning them off in the repository's settings would not last, since a workflow a later upstream release adds would start out on. Upstream's `.github/actions/` stay: the Gemini workflows use `setup-pnpm` and `setup-electron`.

## Touching upstream files

Keep fork code in `extensions/gemini/`. Edit an upstream file only to register the extension, rebrand, or do something the extension API cannot, and mark the edit with a `GEMINI-FORK` comment. JSON files and icons cannot carry a marker, so the fork also keeps every edit to an upstream file as a patch:

```sh
gemini/scripts/upstream-series.sh files        # the upstream files the fork modifies, and the files it adds beside them
gemini/scripts/upstream-series.sh regenerate   # rewrite gemini/patches/ from the working tree against the pinned tag
gemini/scripts/upstream-series.sh check        # what CI runs: every patch still matches HEAD, no upstream file is edited without a patch (needs the pinned tag), every upstream code file the series edits has a GEMINI-FORK marker, and none of upstream's workflows is back
gemini/scripts/upstream-series.sh tests        # the fork's tests in upstream code, for upstream's runner
gemini/scripts/upstream-series.sh prune        # remove upstream's workflows and Dependabot config, after merging an upstream tag by hand
gemini/scripts/upstream-series.sh rehearse     # the weekly move's own steps, tried on the pinned tag in a scratch worktree: the result must be HEAD
```

After editing an upstream file, run `regenerate` and commit `gemini/patches/` with the change; Gemini CI fails otherwise. `gemini/scripts/list-fork-touches.sh` prints the markers.

## Upstream releases

The fork is built on one upstream release tag, pinned in `gemini/upstream.json`. Its edits to upstream files are the patch series in `gemini/patches/`, one patch per file, binaries included. Everything else the fork owns lives in `extensions/gemini/`, `gemini/`, the `gemini-*.yml` workflows and the files listed in `gemini/patches/ADDED`, which apply to any base.

### The weekly move

[`gemini-upstream.yml`](../.github/workflows/gemini-upstream.yml) runs once a week and by hand. It fetches upstream's tags and takes the newest release above the pin, then:

1. checks that tag out and applies the series with a three-way merge;
2. copies the fork's own files over from `main`;
3. moves the pin and regenerates the series against the new tag;
4. bumps the bundled Gemini CLI to the newest release, with its checksum from npm;
5. commits as the repository's git user and opens one pull request from `task/upstream-<tag>`, or `task/gemini-cli-<version>` for a CLI-only bump.

Gemini CI builds and tests that pull request like any other. Merge it once Gemini CI is green; main's ruleset enforces that once its required checks are on ([CI](#ci)).

A patch that does not apply leaves conflict markers in the branch, and the pull request names it: finish it on that branch, run `regenerate`, and push. While that branch exists, later runs leave it alone. They fail once it has had no commit for two weeks, so a move nobody finished does not pass for a quiet week.

A new Gemini CLI does not wait for a move that is held up. When the move's branch is waiting, a patch did not apply or the move's job failed, a second job pins the CLI on `task/gemini-cli-<version>` from `main` (`gemini/scripts/bump-cli.sh`).

Pushing an upstream move needs the `GEMINI_UPSTREAM_TOKEN` repository secret: a fine-grained token for this repository with contents, pull requests and workflows write access. GitHub refuses a push that changes `.github/workflows` from a workflow's own token, and upstream's commits do. A pull request opened with that token starts Gemini CI by itself. Without the secret, a CLI-only bump still goes through, and the job starts Gemini CI on its branch, since a pull request opened with a workflow's own token starts no workflows.

### Moving by hand

With `<tag>` the upstream release to move to:

```sh
git remote add upstream https://github.com/microsoft/vscode.git
git fetch upstream tag <tag>
git checkout -b task/upstream-<tag> <tag>
# a bare upstream tag has no gemini/ folder, so bring it over before running its script
git checkout main -- gemini
FROM=main gemini/scripts/upstream-series.sh apply <tag>
# resolve anything it names, and set "tag" in gemini/upstream.json to <tag>, then:
gemini/scripts/upstream-series.sh regenerate
```

`apply` copies `gemini/upstream.json` from `main` unchanged, and `regenerate` writes the series against the tag it pins, so move the pin before regenerating. `apply` also removes upstream's workflows. Merging a tag into the branch instead (`git merge <tag>`) brings back any workflow upstream added or changed, and a changed one shows as a conflict: run `gemini/scripts/upstream-series.sh prune` before committing the merge.

`gemini/scripts/ci-checks.sh` runs `rehearse` with the full checks whenever the script, the workflow, the series or the pin changed, so a step that only fails on a bare tag is found before the week a release comes out.

### After each move

1. Re-check the items in [FINDINGS.md](docs/FINDINGS.md) that name a CLI version, and the fixtures in `extensions/gemini/test/fixtures/`.
2. Check whether upstream's Agents window (`src/vs/sessions`) gained an extension API for agent providers ([ROADMAP.md](docs/ROADMAP.md)).
3. Let Gemini CI run the extension tests and the full compile on the pull request.
