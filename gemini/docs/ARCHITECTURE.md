# Architecture

GeminiCode is a hard fork of VS Code that ships the Gemini CLI as its built-in coding agent. It is made of three parts:

- the VS Code workbench, with a small set of marked edits and one fork-only contribution;
- a built-in extension, `extensions/gemini/`, which holds almost all of the fork's code: the chat, the agents, Home, the Changes view and the settings pages;
- the Gemini CLI, unmodified, run as a child process and spoken to over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP).

This page explains how those parts fit and why. Read the first three sections in order: [Decisions](#decisions) gives the reasons for that shape, [Where the code lives](#where-the-code-lives) maps the folders and lists every upstream file the fork edits, and [How a prompt flows](#how-a-prompt-flows) follows one prompt from the chat to the CLI and back. The sections after those each cover one area (the agent workspace, CLI management, the security model, restarts, direct requests, testing) and can be read as needed. Before changing code, read the [design rules](#design-rules) and the subsection of [Lessons from past work](#lessons-from-past-work) for the area you are about to touch.

Measurements and protocol behaviour that the design relies on are in [FINDINGS.md](FINDINGS.md). Open work is in [ROADMAP.md](ROADMAP.md).

## Decisions

- **Fork VS Code, don't extend it.** The product is a standalone, branded application. A fork owns the shell, branding, first-run experience and the Agents layout.
- **Don't reimplement the agent.** GeminiCode runs the official `gemini --acp` as a child process ("sidecar") and implements only the client side of ACP. Sign-in, licensing and model calls stay in the CLI. The Gemini API SDK was ruled out because it cannot use a Gemini Code Assist license.
- **Build it as a built-in extension.** Almost all fork code lives in `extensions/gemini/`. It ships inside the app, adds very little to upstream merges, and builds without recompiling the workbench. Code moves into the workbench only for things the extension API cannot do.

## Where the code lives

```
extensions/gemini/
  src/extension.ts  Activation. Beside it are the entries of the bundles loaded on first use
                    (pages.ts, onDemand.ts, agentWork.ts, review.ts, connection.ts, confluence.ts,
                    debug.ts, lessonsData.ts) and of the indexer process (indexer.ts).
  src/acp/          The agent side. Never imports `vscode` (an ESLint rule), so it can move into the
                    workbench later: the sidecar and the shared agent runtime, sessions, permissions and
                    session approvals, the file access policy, error classification, CLI install and
                    resolution, the transcript model and storage, the local MCP servers (the browser's,
                    the team tools', a project's, the index's and Debug mode's, on one base in
                    localMcpServer.ts), the workspace index and its docs store (index/, docs/), the team
                    connectors and the team's servers as children (mcpStdio.ts, teamContainers.ts), the
                    audit log, the benchmark and the editor-free part of Debug mode (debug/).
  src/host/         The VS Code side: the chat view and agent tabs, the Agents pane, Agent Home, the
                    Changes view, the status bar, the settings and team pages, commands, git actions,
                    update notices and the setup state.
                    ChatController owns a chat's webview, transcript and turns; each of its features
                    (git, follow, usage, attachments, permissions, Undo and Rewind, saved sessions,
                    projects) keeps its messages and state in a module of its own in chat/.
                    AgentsView owns the agents running in the window (sessions, chats, tabs) and their
                    saved state; its list, the title bar and tab indicators, the spare session,
                    worktrees, Merge into Your Branch, Preview in Workspace, Projects and the ways of
                    starting an agent are modules in agents/.
                    Debug mode's editor side is in debug/ (see DEBUG_MODE.md).
  webview-src/      The webviews' code, bundled to media/*.js.
  media/            Webview stylesheets and icons.
  themes/           The GeminiCode Dark and Light colour themes.
  icons/            The GeminiCode file icon theme.
  scripts/          bundle-cli.mts (fetches the pinned CLI into cli/ for release builds),
                    build-file-icons.py, build-emoji-data.mts (the emoji picker's data), bench-run.mts
                    (the benchmark outside the app), and the measurements FINDINGS.md quotes:
                    perf-real.mts (a real account), perf-first-reply.mts, perf-threads.mts,
                    probe-enhance.mts, probe-sandbox.mts (the CLI's sandboxes on macOS),
                    bench-review.mts (what a reviewer costs on the benchmark's tasks, and the second
                    reader's review cases), and startup-log.mts, which reads the app's own startup
                    lines across launches.
  test/             Vitest unit tests, a scripted fake ACP agent and MCP server, real-CLI tests,
                    performance budgets, and theme and webview tests.
src/vs/workbench/contrib/gemini/
                    Fork-only workbench code for what the extension API cannot do (below).
gemini/             Fork material that is not shipped: docs, the patch series and its pin (patches/,
                    upstream.json), icon sources, the download page and docs generator (site/), the
                    benchmark's tasks (bench/), maintainer scripts.
.github/workflows/gemini-ci.yml, gemini-ci-macos.yml, gemini-cli-releases.yml, gemini-release.yml,
                    gemini-pages.yml, gemini-upstream.yml
```

### Upstream files GeminiCode edits

Upstream files are touched only where the fork must register itself, rebrand, or do what the extension API cannot. Each edit carries a `GEMINI-FORK` comment, and the patch series in `gemini/patches/` keeps every one, JSON and icons included (see [../README.md](../README.md#touching-upstream-files)).

- **`product.json`**: names, icons, links, the Open VSX gallery, the download page URL, and onboarding themes (the GeminiCode themes are listed in `onboardingThemes`). It carries no Copilot auto-update, auth trust or voice endpoint, and no `enableTelemetry`, so telemetry is off.
- **Top-level docs**: `README.md`, `SECURITY.md` and `AGENTS.md`, which point at the fork's docs.
- **Build lists** that register the extension: `build/npm/dirs.ts`, `build/gulpfile.extensions.ts`, `build/lib/extensions.ts`, `build/filters.ts`, `build/hygiene.ts`, `.eslint-ignore`, `eslint.config.js`.
- **The compile cache check** (`build/lib/nodeCompileCache.ts`), which accepts the cache tag Node writes on macOS and Linux (it ends with the user's id) and drops the temporary file a quit leaves mid-write.
- **Branding**:
  - packaging metadata in `build/lib/electron.ts`, `build/win32/code.iss`, and the macOS, Linux, Windows and server files and icons under `resources/` (the Debian scripts never add Microsoft's apt repository);
  - a rebuild of the dev app when its name or icons change (`build/lib/preLaunch.ts`);
  - the `.dmg` volume name and background (`build/darwin/create-dmg.ts`, which reads `resources/darwin/dmg-background.tiff`);
  - packaging without upstream's Copilot extension or the Copilot SDK's runtime (`build/gulpfile.vscode.ts`);
  - GeminiCode's version and the Gemini CLI in use in the About dialog, asked of the extension through `_gemini.cliVersion` (the text is the fork's own `platform/dialogs/electron-browser/geminiAbout.ts`, called from a marked line in `workbench/electron-browser/parts/dialogs/dialog.contribution.ts`; upstream's `dialog.ts` is untouched);
  - the workbench icons (`code-icon.svg`, `letterpress-*.svg`).
- **The fork's workbench contribution**, `contrib/gemini/electron-browser/gemini.contribution.ts`, imported from `workbench.desktop.main.ts` (described next).
- **The native frame**:
  - Gemini first in the activity bar (its order in `api/browser/viewsExtensionPoint.ts`);
  - **New Agent** in the macOS Dock menu (`platform/menubar/electron-main/menubar.ts`, run in the window last used);
  - a description on agent tabs for their line counts (`WebviewInput` in `webviewPanel/browser/webviewEditorInput.ts`, set through `_gemini.setAgentTabs`, matched by tab title). Agent tab icons show the agent's state as SVGs in `media/tabs/`, because tab labels draw a ThemeIcon without its colour or spin.
- **Slimming upstream down**:
  - with `chat.disableAIFeatures` on (GeminiCode's default), Copilot setup does not start (`chatSetupContributions.ts`), so there are no entitlement requests to GitHub at startup;
  - the `tunnel-forwarding` extension, which needs the `code` CLI GeminiCode does not ship, is left out of the build (`build/lib/extensions.ts`);
  - the layout tolerates the activity bar being hidden before its grid exists (`browser/layout.ts`), which Agents layout does at startup.
- **Workbench edits**:
  - Chat commands are hidden from the Command Palette while upstream AI is off (`commandsQuickAccess.ts`);
  - the Gemini extension cannot be disabled (`extensionEnablementService.ts`, with its test);
  - the product name in the welcome walkthrough, set from `gemini.contribution.ts` under the fork's own string keys (upstream's `gettingStartedContent.ts` is untouched);
  - dialogs drawn by the workbench rather than the system (`window.dialogStyle` defaults to `custom` in `electron-browser/desktop.contribution.ts`);
  - closing the modal editor overlay can be handed to the fork, so an agent's expanded page goes back beside its agent (`geminiOnClose` in `browser/parts/editor/modalEditorPart.ts`, under [Each agent's side group](#each-agents-side-group));
  - the default colour themes (`ThemeSettingDefaults` in `services/themes/common/workbenchThemeService.ts`, with a fallback in `services/themes/browser/workbenchThemeService.ts` to upstream's Dark/Light 2026 if the GeminiCode themes are ever missing).

Edits for specific features (tab rows, agent groups, spell check, menus, the browser) are described with those features under [The agent workspace](#the-agent-workspace).

### The workbench contribution

`gemini.contribution.ts` is a fork-only file. It does what the extension API has no equivalent for.

- **System notifications and the Dock badge.** It registers the internal commands `_gemini.showToast`, `_gemini.hideToast` and `_gemini.setApplicationBadge`.
- **Window defaults.** When the workbench loads, it registers the defaults that must hold from the first frame, before any extension runs. An extension's `configurationDefaults` arrive after the startup page has decided what to open. These defaults are: upstream's AI off; no onboarding, startup editor or empty-editor hint; the view icons at the top of the side bar; the secondary side bar hidden; pill tabs; and the browser button in the title bar.
- **Code fonts.** It loads the bundled JetBrains Mono and Geist Mono (TTF files in `contrib/gemini/electron-browser/media/`, declared in `geminiFonts.css`), because extensions cannot add fonts to the editor.
- **`geminiSoft.css`.** This is the half of GeminiCode Dark and Light that a colour theme cannot express:
  - a static graphite tint at the top of the window (no accent hue) behind the Modern UI layout's floating cards;
  - 8px card corners whose top edge catches the light;
  - the title bar's Home button, Agents | Editor switch and tabs as glass (a translucent fill and a rim);
  - upstream's frosted pop-ups made opaque (no blur) with a sheen and the rim.

  All of it is keyed to `gemini-soft`, a class the contribution puts on each workbench window while one of the two themes is on (stylelint rejects matching on the theme's own class name). Its CSS variables are listed in `build/lib/stylelint/vscode-known-variables.json`, which hygiene checks against.

The stylesheet is static apart from one transform, which slides the mode switch's lens, so it costs nothing at runtime. It was profiled with an agent streaming a long reply while the chat scrolls, a menu open over it and a mode switch, three runs with the stylesheet and three without. No measure (paint, raster, composite, layout, dropped frames) moved beyond the spread between runs, which was under 0.01 ms per frame.

Its siblings in the same folder are `geminiModes.ts` (the window modes), `geminiTitleTabs.ts` (Agents layout's title bar tabs), `geminiAgentGroups.ts` (each agent's side group), `geminiMarkdownComments.ts` (comments on an agent's Markdown files), `geminiContextMenu.ts` (themed menus), `geminiNewAgentDialog.ts` and `geminiBrowser.ts` (the agents' browser), and `geminiSearch.ts` (the [search popup](#agents-pane)), all described below. The i18n list in `build/lib/i18n.resources.json` names the folder.

## How a prompt flows

```
Chat webview ──postMessage──▶ ChatController ──▶ AgentClient ──▶ AgentRuntime ──stdio JSON-RPC──▶ gemini --acp
     ▲                              │                                  │
     └──── batched item updates ◀───┴── ChatTranscript ◀── session/update notifications
```

A prompt typed in the chat webview goes to the chat's `ChatController`, which hands it to an `AgentClient`, the chat's ACP session. All sessions share one CLI process, owned by `AgentRuntime`. The CLI answers with `session/update` notifications, which `ChatTranscript` folds into items that the controller streams back to the webview. Along the way the CLI asks the client for permission to act and for the files it reads and writes. The subsections below take these in turn.

### The agent process

`AgentSidecar` spawns the CLI with the application's own Node (`ELECTRON_RUN_AS_NODE=1`), so users need no Node install. The process starts when a chat first opens, or right after activation when it can start without asking anything (`AgentWarmup`, below).

The command is worked out without blocking the extension host: the CLI's resolution, the CLI's settings and the tool policy file are read asynchronously and in parallel. A stop that arrives meanwhile wins, so a stopped agent never starts late.

The process inherits the editor's environment with these changes ([FINDINGS.md](FINDINGS.md#starting-the-agent)):

- variables whose names look like credentials taken out, and the editor's proxy and the system's certificates added where the environment names none (see [Security model](#security-model) and [Networks and certificates](#networks-and-certificates));
- `GOOGLE_CLOUD_PROJECT` set to the resolved project, and `GOOGLE_CLOUD_PROJECT_ID` cleared;
- `GEMINI_CLI_NO_RELAUNCH=true` and an explicit heap size.

Two arguments are added to the command:

- `--admin-policy` (see [Security model](#security-model));
- `--include-directories` for each folder (`includeDirectoryArgs`), only in a multi-root window with `gemini.agents.allWorkspaceFolders` on.

ACP sessions build their config from the process's arguments, so with `--include-directories` every session's workspace covers all the window's folders. The setting is off by default, and an agent keeps to the folder it works in. With it on, a change to the window's folders restarts the process once no prompt runs. The chat's `@` picker follows the same scope: the window's file list (`workspaceFiles.ts`) is filtered on each search to the agent's folder and the folders it is launched with (`includedFolderPaths`), so a change to the setting applies at once.

Restarts:

- **A crash.** A crashed process restarts after 1 s, 4 s and 15 s. The count resets once the process has served a prompt (`markHealthy`), not after some uptime, so a CLI that dies on every first prompt after a long setup is not started again without end. A fatal exit, such as a failed sign-in (exit code 41), is never restarted.
- **A relaunch request.** Exit code 199, the CLI asking to be relaunched, restarts it at once.
- **A dead connection.** A connection that closes while the process keeps running (the SDK ends it on a message over its limit, which GeminiCode sets to 128 MB) gets the process ended and restarted like a crash, since every later request would fail. So does an agent that stopped reading its input while its process lives on, which the host's side of the pipe reports.
- **A process that never started.** When the command could not be worked out, or did not spawn, the start fails as `not-started` and offers Install and the CLI path setting.
- **A folder's own process** ([One process, many agents](#one-process-many-agents)). It is not restarted on its own. When it stops, the runtime ends it and tells the user, and its chats open their sessions again on a fresh process with their next prompt.
- **A call that gets no answer.** `initialize`, `session/new` and `session/load` fail after 120 s and `authenticate` after 330 s (the CLI's own sign-in waits 5 minutes), with an error that offers Restart Agent ([FINDINGS.md](FINDINGS.md#sessions)). `session/set_mode`, `session/set_model` and `session/close`, which the CLI answers at once, fail after 15 s like any failed call: the mode or model stays as it was, and a session that could not be closed stays in the process.
- **A changed setting.** Changing a setting that affects the process (CLI path or version, project, approval or shell settings) restarts it. The restart is immediate when the change takes a permission away or changes which MCP servers may load (`takesAway`). Otherwise it waits until no prompt runs, so turning on YOLO doesn't cut off a running turn.

### One process, many agents

`AgentRuntime` runs `initialize` once and serves every chat from that process. Each chat is its own ACP session with its own `cwd`. With a Google sign-in a new session takes about 0.8 s, against about 3 s for a new process ([FINDINGS.md](FINDINGS.md#sessions)).

The one exception is a session whose folder's project settings differ from those of the process's own folder. It is reopened on a process of that folder's own (`folderProcess`), for the reason in [Lessons](#the-gemini-cli-in-acp-mode).

The agent's status (status bar, Home) comes from the process and from how opening sessions went for every chat (`describeRuntimeStatus`): a sign-in, project, network or timeout error from any chat's session shows once as a notification. The service's own session (`AgentService.client`) opens only when something asks for it, such as Sign In, so a process start opens no session of its own.

#### Starting early

`AgentWarmup` starts the process while the extension activates, before the agent list is read and with no delay. On real machines the process takes 6 to 21 s from spawn to ready ([FINDINGS.md](FINDINGS.md#startup-on-a-real-machine)), so a delay only pushes the first chat's wait later. It starts early only when it can start without asking anything: setup finished before, a saved sign-in or API key, and no project problem, since a CLI with no saved sign-in opens the sign-in flow as it starts. `gemini.agents.startEarly` turns this off.

What the process reads once as it starts is prepared together, each before the spawn (`AgentService.agentCommand`): the trust file, the CLI with its patch and ripgrep, the policy files and the debug log. A CLI file found patched is remembered with its time and size (`patchCliBundle`), so a start does not read megabytes to find the patch's mark again.

Activation (`extension.ts`) awaits nothing before Home's page is open and the agent may start. Each await there hands the starting extension host to every other extension, which cost up to a second per await on real machines. Three things follow from that:

- Home's page is opened at once (`openHomeEarly`) and taken over by `AgentHome` when the agent list is read.
- `product.json` and the agent list are read together behind the one await, with the agent's start waiting only for the first.
- Home's first view is built from memory and the last known sign-in, with the reads it left out in a second view.

While the user types on Agent Home, `AgentRuntime.prepareSession` opens a spare session for that folder and the agent's browser servers (the agent id is chosen ahead for that). The next `newSession` with the same key takes it, so starting the agent waits for no `session/new`. A project's coordinator and threads never take a spare, because their sessions need the project's MCP server, which a spare opens without.

#### Sessions an older CLI cannot close

A gemini-cli before 0.73.0 cannot close a session ([Sessions, modes and models](#sessions-modes-and-models)), so every session a process opened stays in it. Such a process holding eight or more sessions that has served no prompt for half an hour is restarted to free them (`recycleIfIdle` in `agentService.ts`). Its chats reopen their sessions by id on the next prompt, as after a crash. A CLI that closes sessions is never restarted for this: it holds only the sessions its chats use.

### Sessions, modes and models

`AgentClient` opens a session (`session/new`, or `session/load` to resume), signs in when the CLI asks, sends prompts, and exposes the modes and models the agent reports, minus any mode the approval settings turn off.

#### Modes

Nothing in the UI hardcodes a mode or model ID. The ids GeminiCode's own rules must name (the YOLO policy, the protected writes, Plan Review) are `knownModes` in `sessionSettings.ts`. The modes a new agent may start in (`startModeList`, for Home's chooser and the New Agent dialog) are those a session offered, with the CLI's own names and descriptions; until a session has opened, they are the CLI's list as `buildAvailableModes` writes it in 0.66.

A new agent starts in `gemini.agents.defaultMode` when set, else in the CLI's own Default Approval Mode (`general.defaultApprovalMode` in `~/.gemini/settings.json`, read through `cliPreferences.ts` and set in Agent Setup), so a terminal and GeminiCode start the same way (`effectiveStartMode`).

In the composer, Shift+Tab cycles Default, Auto Edit and Plan as the CLI's own key does (never YOLO, and not Plan while a turn runs), and so does ⌘.; ⌘Y toggles YOLO where the approval settings allow it. The CLI drops from YOLO to Auto Edit by itself after an edit is allowed for the session (`isAutoEditTransition`, as of 0.66). When it does, the client puts YOLO back and the chat says so once.

#### Models

The model picker rebuilds the list the terminal's `/model` dialog shows from the one the CLI sends apps, which can name a model twice and lacks Gemma (`modelList.ts`). The model the user picked last (kept in global state) is applied to each new or reopened session when the agent offers it. With no pick yet, or one the agent does not offer, it is the first Flash model the agent lists (`defaultModel`, never Flash-Lite). That also spares the CLI its Auto routing call ([FINDINGS.md](FINDINGS.md#a-prompts-first-reply)).

#### Opening and closing sessions

A chat restored at launch (`openLater`) waits to `session/load` until its tab is shown or used, or 2 s after its webview is ready, so restoring many tabs does not replay every history at once.

A session that fails to open while the process stays ready (a passing network or MCP error) is opened again the next time the chat needs it (`retryOpen`): at once, then 2, 5 and 15 s after the last failure, so a passing failure needs no Restart Agent. `newSession` and `loadSession` reject when no session opened. Waiting for a session (`whenReady`) can be stopped: Stop while a turn waits for its session ends the turn without sending.

The client closes the sessions it leaves when the CLI advertises `sessionCapabilities.close`: the one a new session replaces, once the new one has opened; its own when disposed; and one an outdated open created. gemini-cli advertises it from 0.73.0, and the bundled 0.74.1 frees the sessions (`test/acp/realSessionClose.test.ts`). An older CLI advertises no `sessionCapabilities`, so with it they stay until the process exits or is recycled ([One process, many agents](#one-process-many-agents)). Closing a session ends the prompt running in it as cancelled, so a session is closed only once its chat has left it. A session a chat moved away from (a new chat, a full context) is never reopened after a restart.

#### Turns that stall or fail

A turn with no update for 45 s, and no tool running or question waiting, counts as stalled (`AgentClient.stall`), with the CLI's latest retry from its debug log when there is one. The next update clears it. A stopped turn the CLI has not ended after 10 s is ended in the chat.

A failed turn's notice says what failed in plain words, without the API's JSON (`classifyTurnError` in `errors.ts`, `turnErrorNotice` in `chatStatus.ts`): a used-up quota with its model and reset time when the error gives them, no connection to Google, an expired sign-in, a server error, or an agent restart. Each notice also lists its ways out (Retry, Switch Model, Sign In, Show Log) for its buttons.

#### Resume at Reset

**Resume at Reset** (`acp/quotaResume.ts`, `host/chat/chatResume.ts`, [guide](guide/chat.md#resume-at-the-quotas-reset)) is the one timed continuation. A quota notice whose reset time is known and ahead (`resumeTime`) offers it first.

- **Loading.** `ChatResume` loads from `dist/onDemand.js` with a chat's first quota failure (`extensionChunk`), so a chat that never has one carries only the notice's two actions.
- **The time.** It is the error's own when its message names one. Otherwise `ChatResume.turnFailed` reads the usage meter and takes the failed model's `resetTime` when that model's quota is used up (`resetFromQuota`), then rewords the notice (`ChatTranscript.updateNotice`). A model with quota left failed on another limit, so the day's reset is not offered for it.
- **The wait.** Pressing it starts a `ResumeWait`, which looks at the clock every minute rather than setting one long timer, so a machine that slept catches up. The notice's `resumeAtReset` becomes `cancelResume` and its `note` says until when (`setNoticeWaiting`).
- **Sending.** When the time comes the failed prompt is sent as Retry sends it (`retryLastPrompt`), only if the notice still offers Cancel Resume and the chat is not busy: any turn started since took the notice's buttons (`clearNoticeActions`), and the wait with them.
- **Nothing is persisted.** A saved chat's notice loses both actions and the note when it is read back (`settle` in `transcriptStore.ts`), since the timer and the last prompt lived in the window that is gone.
- **Where it shows.** `ChatActivity.resumesAt` carries the wait to the Agents pane (a clock, state `idle`, so it neither asks for the user nor counts as working) and, through `AgentSummary.resumesAt`, to Home's Agents card.

A project's chat offers no notice actions, so not this one either.

### Rendering

`sessionUpdates.ts` turns `session/update` notifications into a few UI events, and `ChatTranscript` folds them into plain, serialisable items. The controller streams item changes to the webview about 30 times a second, sending only appended text for streaming messages.

- **Long transcripts.** Only the newest items are drawn; older ones stand in as slots until they scroll near ([Long chats](#long-chats)). Of the drawn elements, all but the last 30 are marked settled, so they skip layout while out of view.
- **Hidden chats.** An agent's chat whose tab or pane is hidden keeps the updates it receives and renders them, coalesced, when it shows again. The host sends `visibility`, since `document.hidden` doesn't see a hidden tab.
- **Streaming replies.** A streaming reply re-renders only its unfinished tail. The gap between two draws of the tail follows what the last draw cost (four times it, a second at most), so drawing takes about a fifth of the time however long a table or list with no blank line grows; a tail over 4,000 characters waits 150 ms at least (`renderGap` in `webview-src/streaming.ts`). Code in an unclosed fence isn't highlighted until it closes.
- **Markdown.** The webview renders agent Markdown with raw HTML disabled, then adds GitHub-style callouts (`> [!NOTE]`), scrolling tables and links on file names in `code` (`markdownExtras.ts`; the extension finds the file from the agent's folder, else by name).
- **Math.** `$...$`, `$$...$$`, `\(...\)` and `\[...\]` are left as placeholders (`mathRule.ts`) and typeset by KaTeX, a bundle of its own that loads with the first reply that has math (`math.ts`, `katex.ts`). Prices and shell variables stay text.

### Code blocks

Finished code blocks are highlighted by highlight.js (about 30 languages, `webview-src/highlight.ts`), a bundle of its own that loads with the first code block and runs when the view is idle. Results are cached, so a re-render is coloured at once. A block that is streaming stays plain.

The colours are the colour theme's own. `themeTokens.ts` reads the active theme's file (and those it includes) and matches its TextMate rules to about 20 categories (`tokenColors.ts`), so code in chat looks as it does in the editor. Themes that can't be read fall back to Dark Modern and Light Modern colours.

Shell blocks also get Run (see [Terminals](#terminals)).

### Permissions

`PermissionBroker` holds each `session/request_permission` until the user picks one of the options the agent sent. A request that proposes an edit opens a real diff editor. Stopping a turn answers any open request as cancelled.

#### Allowing a command for the session

The CLI accepts "Allow for this session" on a shell command that reuses earlier tool output but doesn't keep it ([FINDINGS.md](FINDINGS.md#approval-modes-and-the-clis-own-changes)). GeminiCode therefore keeps those approvals itself, per session and in memory (`sessionApprovals.ts`), and answers repeats of the command prefixes allowed. Each rule's source is `session`. **Commands Allowed for This Session...** lists and forgets them.

A prefix is the program and, for programs with subcommands, the subcommand and where it matters the word after it (`git status`, `npm run lint`, `go mod tidy`). With options before the subcommand it runs to the first word after a plain word, so it is only ever longer. Redirect targets are approved one by one. The command is read from the call's `rawInput`, not its title.

These always ask again:

- commands that reach the network (including `gh`, `glab`, `gcloud`, `aws`, `az`), install a package by name, or run code they build;
- a redirect outside the agent's folders (`PermissionBroker.roots`) or after `cd`, and one whose target is a variable or a pattern;
- programs that run another program (`env`, `xargs`, `sudo`, `timeout`, shells, interpreters such as `python` or `node`, `npx`) and container tools (`docker`, `podman`);
- a program by a path outside the installed-program folders (`/bin`, `/usr`, `/opt/homebrew` and the like), relative or absolute;
- an environment prefix other than locale and colour variables;
- arguments and subcommands that run code: `find -exec` or `-delete`; `awk` with `-f`, `system(` or a pipe; `sed -f` or `e`/`w`; `make -f`, `-E`, `--eval` or a variable naming a program; `npm`/`pnpm`/`yarn` `exec`, `x`, `dlx`, `create` or npm settings; `go -exec`, `-toolexec` and `go env -w`; `kubectl exec`; and in git `-c`, `--git-dir`, `--upload-pack`, `--receive-pack`, `--exec`, `grep -O`, `clone -u`, `--template`, `--output`, `credential`.

`builtinPrefixes` names the test and read-only prefixes one approval may cover although their program otherwise always asks (`npx vitest`, `npx tsc --noEmit`, `npx eslint`, `python -m pytest`, `./gradlew test`, and read-only git and listing).

#### Approvals that lapse

Approvals of task runners (`npm`, `make`, `gradle`, `cargo`, `go`, `npx` and the like) and of git commands that run hooks lapse when the agent writes a build file through the editor (`package.json`, a `Makefile`, `build.gradle`, `Cargo.toml`, a tool's config such as `vitest.config.ts`, anything in `node_modules` and so on), since the next run would run what the agent wrote. Every git approval lapses when it writes a git hook (any file named as one, wherever `core.hooksPath` points), a hook manager's settings, a `.git` file or a bare repository's `config` or `HEAD`. A lapsed permanent rule asks again for the rest of the session.

#### The CLI's own allowances

A session allowance on anything but a shell command is the CLI's, and ends with its session. The broker remembers which were given (`sessionKey`: every edit, or the one tool or skill by the request's title) and answers the same request from a later session of the agent with Allow once, only where the request itself offers a session allowance, so a Run's steps do not ask again.

The CLI's own permanent allow (`proceed_always_and_save`, offered when `security.enablePermanentToolApproval` is on) writes the CLI's policy file, not a list here. The card shows it with its scope, the mode the session is in and the ones that approve more (`withPermanentScope`). The CLI's `tools.allowed` is no place for one: gemini-cli 0.64 adds a deny rule for every other shell command once it lists a narrowed `run_shell_command(...)`, and calls the setting deprecated.

#### Auto Edit and YOLO

In Auto Edit gemini-cli 0.66 applies edits without consulting its policy engine (`shouldConfirmExecute` returns before the policy check), so no policy rule can make one ask. GeminiCode serves the writes, and `AgentClient` shows a card before writing a file that decides what runs next (`decidesWhatRuns` in `sessionApprovals.ts`), refusing the write when the user rejects it. Those files are:

- a git hook or a hook manager's settings;
- a build file;
- a protected setting: `.gemini/*.sh`, `.gemini/settings.json`, the CLI's workspace policies under `.gemini/policies/`, and `.vscode/settings.json`, `.vscode/tasks.json` and `.vscode/launch.json`;
- the ignore files `.gitignore`, `.geminiignore` and `.git/info/exclude`, since what git ignores is what the agent may not read.

A write to an ignore file also drops the cached ignore answers and the `git check-ignore` processes that gave them.

The commits GeminiCode itself makes on an agent's behalf (`commitAll`: Preview in Workspace, the team flows) run with `--no-verify` and `core.hooksPath` pointed at nothing, so a hook in the checkout, which may be the agent's own work, never runs with the user's privileges.

In YOLO the chat allows requests itself, except the team tools that write ([Team tools](#team-tools)), which always ask: a comment, a reply or an assignment as much as the confirm class, since nothing undoes a write to a team's tools (`isTeamWriteToolCall`).

### Files

The agent's `fs/read_text_file` and `fs/write_text_file` requests go through the editor. Reads see unsaved changes. Writes are applied as a `WorkspaceEdit`, so they can be undone, and then saved, because the CLI's own shell and search tools read the disk.

Requests are limited to the agent's folder, skip git-ignored files for reads, and refuse secret files:

- `.env`, private keys and credential files;
- cloud credentials (`application_default_credentials.json`, service account keys, the `gcloud` folder);
- cluster and registry configs (`.kube`, `kubeconfig`, `.docker`, `.dockercfg`, `.vault-token`).

A symbolic link is followed: its real target must be inside the folder too, and is checked for secrets again, so a link to `~/.aws/credentials` or to `.env` is refused.

Git-ignore checks go to one long-lived `git check-ignore --stdin` per folder (`gitIgnore.ts`) rather than a process per read, with answers cached for 30 seconds.

## The agent workspace

GeminiCode builds its agent views on public extension APIs rather than on upstream's Agents window (`src/vs/sessions`). That window only takes agents registered in core code, and it is the fastest-moving part of upstream. The domain names (workspace, agent session) follow upstream's, so the views can move onto it if it gains an extension API.

### Agents and Editor layouts

A window has two layouts. Agents layout puts the agents in the middle, with the Gemini side bar on the left and the extension's **Changes** panel in the secondary side bar. Editor layout is the classic VS Code layout. A switch in the title bar or ⌥⌘M moves between them, and `contrib/gemini/electron-browser/geminiModes.ts` (fork-only) does the switching.

A window opens in the layout its workspace was left in. A folder opened for the first time opens in the layout the user last switched to in any window (kept per profile), and in Agents layout before any switch. These two decisions need no workbench, so they are in `contrib/gemini/common/geminiModeState.ts`, with their tests.

Each layout stores which parts were open, per workspace (Editor layout also which side bar and secondary side bar), and switching only shows and hides parts. Switches run one after another, so each saves a layout that is whole. The mode is the context key `gemini.mode`, which the extension's views use in their `when` clauses. The workbench tells the extension about a change through `_gemini.modeChanged`, and `_gemini.getMode` answers at start.

Agents layout does three things to the window:

- It hides the activity bar by setting `workbench.activityBar.location` to `hidden` in memory only, so the user's own setting returns in Editor layout.
- It shows the Gemini side bar on the left and the Changes panel in the secondary side bar.
- It keeps its views fixed. When the user opens any other view container in the side bar, the window switches to Editor layout with that container open and says so once.

An open counts as the user's when it follows a key press or click in the window within a second, or takes the keyboard as the View menu's commands do. A view that opens by itself (Run and Debug on a breakpoint, Testing on a failure) does neither: the side bar goes back to Gemini and the window stays in Agents layout.

The Changes panel is contributed by the extension, so it can register after the layout is applied, or not at all on a first open in Restricted Mode, where the extension does not run. Agents layout records in workspace storage that it owes the panel and opens it as soon as it registers. At startup it also fills an open but empty secondary side bar with Changes; a view the user put there is left alone.

In Editor layout, `geminiModes.ts` draws a pill in the title bar for each agent that is working, waiting, or done and unread, from what the extension sends with `_gemini.setAgentStatus`. Clicking a pill opens that agent. Agents layout has no pills, because the title bar tabs and the agent list already show each agent's state.

#### Tabs in Agents layout

In Agents layout the group that holds the agents has no tab row of its own; its tabs are drawn in the title bar instead. `browser/parts/editor/geminiTabRows.ts` (fork-only) takes a policy from `geminiModes.ts`, and a marked edit in `editorTitleControl.ts` gives that one group no tab row while every other group keeps the normal one. Agents layout also sets `workbench.editor.showTabs` to `multiple` in memory only, so a file an agent opens has its name, × and editor actions.

The agents' tabs are drawn by `geminiTitleTabs.ts`, a fork-only tab strip in the title bar: one capsule of tabs mirroring the agents' group. Each tab has its icon and agent state, a truncated title, a close button and a dirty dot. A click activates a tab, a middle-click closes it, and the strip has a context menu and scrolls when it overflows. One tab takes the Tab key; Left, Right, Home and End move between the tabs, Enter or Space opens the one in focus and Delete closes it. In the contrast themes the active tab takes the theme's contrast outline and a hovered one a dashed outline, as upstream's tabs do.

The strip stays on the agents when a file beside them is clicked, and redraws only on that group's own model events. Which group it mirrors is picked again when groups come and go, when the active group changes and when an agent's tab opens or closes in any group. With no agents' group in the window the strip is empty, since every other group shows its own tab row.

#### Each agent's side group

The files, diffs and pages an agent opens go in a side group of its own beside the chat, managed by `geminiAgentGroups.ts` (fork-only). Only the group of the agent in front is visible, so each agent's files come back as they were left when the user switches to it.

**Making and hiding groups.** Before it opens a file, a diff or the Changes view, the extension asks for the agent's column with `_gemini.agentGroupColumn`. The group is made beside the agents' group the first time. The other agents' groups are hidden with the grid's own view visibility, through `geminiSetGroupVisible`, a marked addition to `editorPart.ts`, so switching agents reloads nothing. Each agent's chat and tree widths are kept while its side group is hidden. Activating a hidden group (from Open Editors, say) brings its agent to the front. The agent-to-group map is kept in workspace storage, since group ids survive a reload.

**The agents' group.** A group that comes to hold an agent or Agent Home is the agents' group from then on and is never hidden: a hidden group's webviews lose their CSS anchor and draw as a small box in the corner. The pages that open beside their agent (a team flow's, Plan Review, Confluence's Review Page, an agent's Files and Debug mode's Evidence) do not make a group the agents' group (`isAgentsTab`). New agents and Agent Home open in the agents' group (`_gemini.agentsColumn`), not the active group.

**Closing.** Closing an agent's tab or removing the agent sends `_gemini.closeAgentGroup`, which closes its files except those with unsaved changes. The group goes when its last file closes.

**The Files tree.** When a file is opened from an agent's Files page (see [The Files page](#the-files-page)), the page moves beside the file into a narrow group of its own that shows only its tree (`_gemini.agentFilesBeside`). The tree's width comes out of the side group's, so the chat keeps its own. The tree hides and comes back with the side group, keeps its width across switches, and takes the side group's place, at their joint width, when the side group's last file closes.

**Expand.** The side group's title bar has **Expand** (`geminiAgentSideGroup`, a key bound in each group's own context), which moves the page in front into upstream's modal editor overlay, maximised. Closing the overlay by any means (Escape, its buttons or a click outside) puts the page back in its agent's side group rather than closing it. A marked hook in `modalEditorPart.ts` (`geminiOnClose`) hands the close to `GeminiAgentGroups.collapse`, which makes the side group again if the page was its last tab, or uses the active group if the agent's tab closed meanwhile. A webview moves rather than reloads, so a half-written Plan Review comment survives in both directions.

**After a reload.** Agents' tabs and their pages are not restored with the window, so a side group or a Files tree that comes back empty is removed. With no group holding agents, Home and new agents open in an empty group that no agent claims (`_gemini.agentsColumn`), which is the agents' old one, rather than in the active group; this keeps Home from landing beside an empty group. The workbench checks which agent is in front again when an agent tab's icon arrives, so the agent in front shows its side group without a click.

#### Title bar

In Agents layout the title bar carries a search button, which opens Search (see [Agents pane](#agents-pane)) in place of the Command Center that `geminiModes.css` hides there. It also carries the integrated browser button, which the window defaults turn on (`workbench.browser.showInTitleBar`).

### Agent Home

Agent Home (`agentHome.ts`, `webview-src/home.ts`) is the page an empty window shows. In Agents layout it opens whenever the editor area is empty, except right after the user closes Agent Home itself, and from the house at the start of the title bar (`geminiModes.ts`, which runs `gemini.home`). The page loads only when first shown, and keeps its state while an agent's tab is in front (`retainContextWhenHidden`), so coming back is a tab switch.

Home is a greeting, one composer and a set of cards. It holds nothing that the cards, the status bar, the Settings page or the composer's + menu already show.

**The composer** starts an agent in a chosen workspace and sends the prompt in one step. The agent starts Here, or On a Branch (a branch named after the prompt). Once Projects are on, On a Branch has a chevron that offers a branch of its own or a project: the projects of the folder's repository first, then the others', then a new one. Picking a project sends the prompt to that project's coordinator. The folder picker shows each folder's trust (`FolderTrust.label`), and Open Folder... adds a folder for agents without adding it to the window. The + menu holds Files and an Actions section (Review, Run checks).

**The cards** are drawn by `homeDashboard.ts`, with their order and defaults in `src/acp/dashboard.ts`: Pending on you, Your tickets, Agents and Gemini. Unfinished appears when a quit cut a flow or a write short. With `gemini.developer.showTools` on, a card lists what came back, for three minutes after a start. The Quality card is off until the gear's menu turns it on. A card's query is its title's tooltip, not text on the page.

The Agents card shows the agents that are working, waiting, done or have changes, with Stop, Review, the Try button with its chevron, and Open. Earlier agents can be resumed. Projects are listed apart from agents.

The Pending on you card lists merge requests. It ranks the reviews asked of the user (`rankReviews` in `src/acp/dashboard.ts`): the ones the user started, then the ones where they are the only reviewer, then the longest waiting, with the ones the author must fix first after them. The user's drafts and the reviews already given follow.

**Refresh and the gear** sit together. Refresh spins while the tools' data is read again (`TeamData.busy`) and takes no second click meanwhile. Its tooltip says when the cards' data came, and it hides while nothing is connected. The gear's menu holds Settings and the card switches.

### Agents pane

The pane is one list grouped by folder. Each workspace (the open folder plus any the user adds) is a row with its agents under it, built by `src/acp/agentList.ts` (pure). Workspace rows show only the folder's name, with its path as the tooltip. A project is an expandable row under its folder with its threads and its Archived row, and forks sit under their parent.

A project in several repositories belongs to no one folder. It is left out of its workspace and listed in a Projects section at the top (`sharedProjects`), which `agentTree.ts` fills from each project's saved repository count (`savedRepoCount`). The count is read again only when a project comes or goes or a project's repositories are saved.

**Rows.** Each agent row shows its status as a coloured dot, or a spinner while it works: working, waiting for permission, done but unread, needs attention, idle, or not started in this window. After the title is one short note (`src/acp/agentRow.ts`):

- the turn's clock while it works, ticked once a second for the working rows only, and only while the pane is visible;
- "waiting" when it needs permission;
- the lines it added when it is done;
- otherwise how long ago it was active.

The `+N −M` count and the git branch (read from `.git/HEAD`) are in the tooltip. An agent takes its name from its first prompt unless the user renames it.

**Removing.** Removing an agent deletes its saved conversation. Removing a workspace drops it from the list after its agents' copies are removed, each as Remove Agent would: an agent with no work goes with its branch, and one with work has it committed to its branch, which stays.

**Menus.** The view's title bar holds New agent, New project and an overflow with Add workspace, Home, Review my changes, Settings and Connections. An agent row's right-click menu is Open, Rename, Fork, Stop, More and Remove. The More submenu holds the rest: Open changes, Merge back, Try or Take back, Open terminal, Open chat as Markdown, Keep in own tab, Move to its own branch, and a project's New thread and Project settings. A workspace row's index commands are under Index. `test/perf/surface.test.ts` caps the size of each menu.

**Search** ([guide](guide/agents.md#search)) is one popup over the agents' titles, what their chats say and the window's files. The title bar's search button opens it in Agents layout (`gemini.search`, which is not in the palette).

It is built in two halves. The workbench draws it (`geminiSearch.ts`, with its rows and keys in the pure `common/geminiSearchModel.ts`) in the middle of the window, as the New Agent popup is drawn. A webview cannot float over the window, and a quick pick is the editor's menu, with one list and no kinds to choose between. The extension finds the rows (`_gemini.search`) and opens the one chosen (`_gemini.searchOpen`) in `host/universalSearch.ts`, which loads from `dist/onDemand.js` with the first search. A row carries what it opens, and the workbench hands that back untouched. The workbench asks 120 ms after the last key and drops an answer that a later key has overtaken. A query that starts with `>` is not searched: Return hands the rest to the Command Palette.

Three sources are searched:

- Agents, matched on their title (`matchAgents` in `acp/searchEverything.ts`).
- Files, through the `WorkspaceFileIndex` behind the chat's `@` menu.
- Chats, by `ChatSearch` (`acp/chatSearch.ts`): one search over every agent's saved conversation, the files `TranscriptStore` writes.

`ChatSearch` reads each chat's file as it is, never through `TranscriptStore`, because a search must not move a damaged file aside. It keeps a file's prompts and answers until the file's time or size changes, and builds no index: a chat keeps its last 300 items, so every file is small. An agent open in this window is searched from its conversation in memory, which may be ahead of its file. The exception is an empty one: a session started before its chat was shown has not read the saved chat in yet, so its file is searched.

A message matches when it has the whole phrase, ignoring case and runs of spaces, or failing that every word of it (letters, digits and `_`, as the workspace index splits a query). The chats' matches are one list (`chatMessageHits`), the whole phrase first and then the newest. A fork starts with its parent's conversation, so a message both have (the same speaker, turn time and start) is listed once, under the agent made first. A row shows the snippet without its Markdown marks (`plainSnippet`).

Choosing a match opens the agent (`AgentTabs.open`) and calls `ChatController.revealItem`, which posts `reveal` once the view has had its reset. The view (`revealItem` in `transcript.ts`) finds the item by its id, or by the start of its text when the ids have changed since the chat was saved (`itemToReveal`). It draws the item's block if it stands as a slot (`VirtualBlocks.drawSlot`), opens its turn's fold if it is among the folded steps, scrolls it to the middle and marks it with an outline, and with the phrase or its words through the CSS Custom Highlight API (`termRanges`), so the message's markup is not touched. A click or Escape clears the mark. Other keys do not, since a modifier held to switch windows reaches the view.

### Agent tabs

Each agent opens as an editor tab that holds the chat webview. The tab is the main editor; there is no sidebar chat.

A click on a row shows the agent in one shared tab (`agentTabs.ts`, with `src/acp/sharedTab.ts` keeping which agent it shows and which agents have tabs of their own). The controller of the agent shown before detaches from the webview and the next one attaches. Switching agents is therefore a state swap in one view, not a new panel, and the chat's HTML with its 470 strings is built once per kind of chat (`chatHtml.ts`). A busy agent keeps running when the shared tab moves on.

An agent gets a panel of its own from **Keep in own tab**, in the tab's title bar and the row's More menu, or when the user sends a message in the shared tab. A controller whose agent has had no tab for ten minutes and is not busy is released. Its record and session id are kept, and it is restored from its snapshot on the next open.

Files, proposed edits and diffs that the agent's chat or its Changes open go in the agent's own side group (see [Each agent's side group](#each-agents-side-group)). Outside GeminiCode's workbench they go in the group after the agent's tab, which is added once if there is none (`editorPlacement.ts`). Either way the chat stays in view.

Add to Chat and the chat commands act on the agent tab in front, else the running agent used last, else a new agent (`AgentsView.chatFor`).

Switching to an agent's or thread's tab sends its chat `focus`, and showing Agent Home sends Home `focus`. The message box takes the cursor, unless a popup such as Project settings is open.

### First open and persistence

A first launch opens on Agent Home, whose Get started card is the setup flow. There is no walkthrough: the window defaults leave out upstream's onboarding and startup editor, and `SetupState` keeps how far setup has come, for the early start. The first time a workspace opens, `layoutDefaults.ts` reveals the Gemini side bar, since the workbench would otherwise open on the Explorer. After that the workbench restores whatever the user arranged.

The list of workspaces and agents is kept in a record store shared by every window (see [Storage](#storage)). Each agent's visible conversation (the last 300 items, long text cut to 20,000 characters) and its changed files are saved as one JSON file per agent in the extension's global storage.

On reopen, or after the process restarts, GeminiCode resumes the session with `session/load` when the CLI supports it. Otherwise it starts a fresh session and says so in the chat. See [Restarts](#restarts) for everything else that survives a quit.

### The chat

#### Folded turns

A finished turn shows its answer, with the work that led to it folded into one line. `webview-src/workFold.ts` (no DOM, unit-tested) splits a turn's items into two parts:

- the fold: thoughts, tool calls, what the agent said between steps, answered questions;
- what shows after it: the answer, the plan, notices, a waiting question, the turn's end.

It also groups runs of tool calls of one kind and counts what the turn did. `work.ts` draws the fold's line, the pinned changed files and failures, and the run lines.

`transcript.ts` lays a turn out again when a new item or a step's change arrives, moving items' elements rather than rebuilding them. A closed fold holds no elements for its steps, and an unchanged fold or run line is kept, so a long turn streams no slower than the flat view. `gemini.chat.foldFinishedWork` turns folding off live.

#### Subagents

The CLI's `invoke_agent` tool reaches ACP as one `think` tool call titled `Delegating to agent '<name>'`, followed by the subagent's final report. The chat draws it as a Subagent row (`subagentName` in `webview-src/chatLogic.ts`); any other title falls back to a plain tool row. The subagent's own steps are not sent over ACP, so the row cannot show them.

#### Long chats

The transcript is virtualized (`webview-src/virtualBlocks.ts`), so the DOM stays bounded however long the chat grows. On open the view draws the newest 60 items (whole turns when work folds) and stands each older block in as a slot of its height, an estimate until the block has been drawn once. A slot is drawn when it scrolls within 1200px of the view and turned back into a slot once it is 3000px away. Once the drawn part reaches 120 items, its oldest turns go back to slots. A 300-turn chat therefore opens with about 60 items' DOM.

A block holding focus or a selection is kept drawn. An update to a slotted item changes the model only. The outline's jumps and a reaction's "show reply" scroll to the slot, which then draws. `test/perf/budgets.test.ts` times the open of a 300-turn chat and counts the DOM.

From two prompts on, the chat draws a tick per prompt down its left edge, centred on the view's height (`webview-src/promptNav.ts`), and ⌥⌘↑ and ⌥⌘↓ jump between prompts. Hovering a tick shows the prompt and the start of its reply (`replyPreview` in `chatLogic.ts`) in a card in the top layer, not a native tooltip. Prompt positions are read only on a jump, or once a frame while scrolling, to light the current tick.

#### The side column

An agent's or thread's chat has a column in its right margin (`webview-src/sideLinks.ts`, fed by `chat/chatSideLinks.ts`). It shows where the agent works, then links: **Changes** with the lines added and removed, **Browser**, **Terminal**, **Files** and **Side Chat**. The column sits outside the centred transcript, so it never moves the chat. `chat.css` turns it into icons below 1128px and hides it below 856px. A project's coordinator has no column, since its folder is empty.

The host's `sideLinks` option gives the view its links and opens each one in the agent's side group:

- Browser shows the agent's page, or opens a blank page of the user's there (`_gemini.browser.openBlank`).
- Terminal is the agent's terminal.
- Files is the Files page.
- Side Chat is the agent's Side Chat page. Its link is marked while that page is open (`ViewSideLinks.sideChat`).

#### The Side Chat page

A side question is one the user asks about the conversation without adding to it. It has two surfaces. `/btw` and <kbd>⌥⌘;</kbd> open a small panel above the message box (`webview-src/sideChat.ts`, `chat/chatSide.ts`) for one question at a time, forgotten when the chat closes. The **Side Chat** link opens a page in the agent's side group (`sideChatPage.ts` in `dist/pages.js`, `webview-src/sideChatPage.ts`) that keeps the questions as threads.

- **One way to answer.** Both surfaces ask through `ChatSide.answer`, which calls `sideAnswer` (`chat/sideAnswer.ts`, in `dist/onDemand.js`, loaded with the first side question). The answer comes from the quick request with the conversation as the chat shows it, or from the read-only workers of Read the code too. The page reaches it as `controller.side` of the agent's live chat, and says to open the chat when the agent isn't running in this window.
- **Threads.** `src/acp/sideChats.ts` is the pure model: one current thread, a new one only once the current has a question, and at most 20 threads of 50 exchanges. The page's host keeps them in the workspace's state under `gemini.sideChats.<agent id>`. `AgentFeatures.forgetSideChats` removes them with the agent, whether or not the page's bundle ever loaded.
- **From the panel to the page.** The panel's Open in Side Chat posts `openSideLink` with the exchange, which the page adds to its current thread once.
- **The answer's Markdown** is drawn by `draftMarkdown.js` with the `composer-preview` styles, as Agent Home's Preview is, so the page carries no parser.

`sideAnswer` tells a cancelled request by the error's name, not `instanceof`: its bundle has no copy of the enhancer's error class.

#### Markdown files the agent writes

A Markdown file the agent created opens in upstream's rich Markdown editor (`vscode.markdown.editor`) beside the chat. There the user reads it, edits it in place (the pencil unlocks it) and comments on it for the agent.

**Opening.** `ChatFileLinks` routes every way in to `AgentFeatures.openMarkdown`: the file's chip, a reply's link to it and the Changes panel's open button. Once a turn has written a new Markdown file, the file also opens by itself (`openWritten`), in a preview tab where its proposed diff was, with focus left in the chat. That does not happen in Plan mode, whose plan has Review Plan.

A file counts as created when the chat saw it written from nothing, or when its agent's changes say so after a reload (`created`). Follow the agent leaves such a file alone (`opensItself`), because it would replace the rich editor with the text. An edit to an existing Markdown file opens its diff, and Plan mode's plan opens in Plan Review.

**Comments.** The rich editor shows its comment box only for files accepted by a provider registered with upstream's `IAgentEditorCommentsBridge`, and upstream registers one only in its own agent sessions. `geminiMarkdownComments.ts` (fork-only, in `contrib/gemini`) is GeminiCode's provider. It accepts the files the extension marks with `_gemini.markdownComments.allow`, which `openMarkdown` does when it opens one, and keeps their comments in workspace storage (`common/geminiMarkdownCommentStore.ts`, tested with upstream's runner) until they are sent.

**Send Comments to Gemini** shows in the title bar of a file with comments, beside the chat and in Expand's overlay (`resource in geminiMarkdownCommentedFiles`, on `EditorTitle` and `ModalEditorEditorTitle`). It takes the comments out of the store and hands them to `_gemini.sendFileComments`. The extension saves the user's unsaved edits, writes one message quoting each comment's text and line (`fileCommentsMessage` in `src/acp/fileComments.ts`) and queues it as Plan Review does, resolving once that turn is over. If the message never reaches the agent, the comments are put back and the extension says why.

The editor takes comments while locked (reading) and typing while unlocked (editing). It keeps Escape for itself, so in Expand's overlay Escape doesn't close the overlay while the editor has focus; Back Beside the Chat and a click outside do.

#### The Files page

An agent's Files page (`agentFilesPage.ts`, in `dist/pages.js` and loaded on first use) opens in its side group. It has a search over the agent's folder (the same file list as the chat's `@` picker), New File, the files recently opened from it (kept per agent in workspace state) and the folder as a tree, with git-ignored entries dimmed. `src/acp/agentFiles.ts` sorts the entries and picks their icons; a folder of more than 400 entries is listed without asking git. The page's messages are in `agentFilesProtocol.ts` and its view in `webview-src/agentFiles.ts`. Opening a file moves the page beside it as a tree (see [Each agent's side group](#each-agents-side-group)).

**Files in an agent's copy.** A file in an agent's copy of the repository is marked wherever it shows (`src/acp/agentCopies.ts`):

- `AgentIndicators.markCopies` is a file decoration with the badge AC and a tooltip naming the agent and its branch. The title bar tabs draw it too (`geminiTitleTabs.ts` asks for badges).
- The agent's terminal is named after its branch.
- The Files page puts "agent's copy" and the branch beside its folder's name.

The decoration looks up no agent for a path outside `.geminicode`, and is drawn again only when a copy is added, renamed or moves branch (`copiesKey`).

The first time the user types in a file of an agent's copy, a notice says whose copy it is and that the edit becomes part of that agent's changes. It shows once for each agent in a window (`firstHandEdit`). GeminiCode's own edits to open documents (an agent's write or an undo) are not typing: `workspaceFileSystem.ts` names the files it is editing in `ownWrites` while it does.

**Two agents in one folder.** When an agent is started in a folder where another is at work in that same folder, not in a copy (`workingIn`), the user is first offered a copy for it (`AgentStarts.offerCopy`): **Give It Its Own Copy**, **Start in the Same Folder**, or Cancel. New Agent and Home's start ask; a start from a ticket, a merge request or the agents' browser does not. Nothing is asked when no agent is working there, outside a Git repository, or when the agent was to get its own branch anyway.

**Trust.** An agent on its own branch needs its folder trusted, on every way of starting one, not only on Home's page. Where the first question was declined it is asked once more, as a Trust... button asks, and the agent is not started without it (`AgentStarts.trustedForCopy`). A project is not opened, and a thread not started, in a repository that is not trusted (`ensureProjectTrust`).

**Open Chat as Markdown** turns the transcript items into one untitled Markdown document (`src/acp/chatMarkdown.ts`): prompts and replies under headings, thoughts folded, tool calls as a list. An agent that is not running in the window is read from its saved conversation.

#### Follow the agent

With the composer's eye on, the chat opens the files the agent touches as it works (`src/acp/follow.ts`). The file of a read tool call opens as soon as the call names it, and the file of an edit or move once the call completes, at the call's line. Each opens as a preview in the agent's editor group, with focus left in the chat.

Each call opens at most once, and at most one file opens every 250 ms. The latest wins, so a burst of reads does not flicker.

Folders, missing files, files outside the agent's folder and files that `secretPathReason` (`fileAccess.ts`) flags, such as `.env` or anything under `.ssh`, are skipped. Searches, commands and fetches open nothing.

#### Sending while the agent works

Files: `src/acp/promptQueue.ts`, `webview-src/queueStrip.ts`.

The composer stays open during a turn. Return sends the message now. Tab, as the CLI's own Tab does, and ⌘Return queue it (`isQueueShortcut`). The view sends the prompt with `when`, and `ChatController.send` keeps it in the chat's `PromptQueue`. From there a message is in one of three states:

- **Queued.** A queued message waits for the turn to end. All queued messages go together as the next prompt, as the CLI's terminal UI sends its queue.
- **Sent now (steering).** The turn is cancelled at the next safe point and the message goes as the next turn. See below.
- **Held.** After Stop, a failed turn or a full context window, the messages are held. They wait in the strip above the input for the user to send, edit or remove.

Messages sent during Compact, Undo or a new session go once that work is done.

**Steering.** gemini-cli's ACP mode has no way to add a message to a running turn ([FINDINGS.md](FINDINGS.md#steering-a-running-turn)), so GeminiCode cancels the turn and starts the next one with the message. This is the closest it gets without patching the CLI. `trySteer` runs on every tool-call update and permission change, and cancels the turn once it is at a safe point (`atSafePoint`): no tool call of the turn is running, and the model has answered since the last one finished. A call waiting for permission has not started, so it does not count as running. The wait for the model's answer matters: until then the CLI holds the tool's result back from the history, and a cancel would replace it with "Response was lost or interrupted".

After `steerWaitMs` (15 s) without a safe point, the strip offers Stop Now, which cancels at once. When the turn comes back `cancelled`, it ends without a "Stopped." notice and the messages go at once as the next turn, with `steeringNote()` ahead of them. The note is the CLI's own steering instruction, in a `<steering_note>` tag that a replayed session leaves out (`withoutSteeringNote`).

A project's chat queues only: what the user writes while the coordinator works goes to the hub when the turn ends (see [Projects](#projects)).

#### Reactions

The user can react with an emoji to any of the agent's replies in an agent's or thread's chat. The project chat has no reactions. `gemini.chat.reactions.enabled` (on by default) shows the reaction button, picker and chips.

**The UI.** A reply's reactions are pills as tall as the row's buttons (`--gc-control-sm`), with the emoji at `--gc-text-emoji`. That is 16 px and no smaller: colour emoji blur below about 16 px, and at 12 px 👍 and 👎 look alike. The pills lead the reply's row and stay in view when the rest of the row hides, so a lone pill sits at the row's start. The reaction button stays at the row's end.

The agent's reaction to a prompt is a pill on the bubble's lower edge. It is outlined in the editor's background so it stands apart from the bubble in every theme, and has Gemini's sparkle before the emoji so it never reads as the user's own. It is 24 px with the emoji at the prompt's text size, so it marks the message without outweighing it. The model may pick any emoji and gives no reason, so the pill's tooltip names the emoji ("Gemini reacted 🎉 · party popper") from the picker's data, which the first hover loads (`emojiName`, `emojiNameIn` in `emojiSearch.ts`).

Hovering or focusing the reaction button at the end of a reply's row shows a quick bar shared by every reply (`webview-src/reactionBar.ts`): thumbs up, thumbs down, question mark, heart, and a smiley that opens the picker. The picker (`webview-src/emojiPicker.ts`, with search in `emojiSearch.ts`) has search, categories and a Recent row of 16, kept in global state by `src/host/chatReactions.ts` so every chat and window shares it. It is its own chunk, `media/emojiPicker.js`, loaded the first time a reaction button is hovered or focused.

The picker's data comes from emojibase-data 18.0.0. `pnpm run emoji-data` (`scripts/build-emoji-data.mts`) fetches it with a pinned checksum, and it is checked in as `webview-src/emojiData.json`, which avoids a 52 MB dependency. Webview bundles are written as UTF-8 rather than escaping non-ASCII text, which keeps `chat.js` about 21 KB smaller.

The chat reports what it spent drawing a turn (`turnRendered`, for the Gemini log) once per turn end, and `ChatTranscript.updateTurnEnd` ignores a patch that changes nothing. Both rules guard the quick bar. The stats written onto the turn end come back to the chat as an update; if that update were reported in turn, the reply's last row would be redrawn about 30 times a second after every turn, restarting the quick bar's fade-in under the pointer.

**What a reaction says.** A reaction goes to the agent as a prompt carrying a hidden `<reaction_note>`. The decisions are pure functions in `src/acp/reactions.ts`. Four emoji have fixed meanings:

| Emoji | Meaning sent |
| --- | --- |
| Thumbs up | Approve what you proposed and go ahead. |
| Thumbs down | Stop, say in one line what you understood, and ask what to change; don't undo work. |
| Question mark | Explain the last reply more simply, with an example. |
| Heart | Nothing: a chip on the reply only. |

`gemini.chat.reactions.meanings` lays the user's entries over these. An entry (one emoji, a meaning of up to 500 characters) changes or adds a meaning, but never removes a built-in. The setting is read from the user's settings only: a meaning is sent to the agent as an instruction, and a cloned repository must not supply one.

For any other emoji the note asks the model to decide what it means, with rules: approval means do the proposed next step, a negative means ask what to change, appreciation gets a one-line reply, and when unsure it asks. In every case the model first says in one short line how it read the reaction, before any tool call, so a misread shows before a tool runs. The note quotes the first 300 characters of the reply when it is not the latest one, and says when that reply's turn did not finish.

**When it is sent** (`routeReaction`):

- the heart, unless its meaning is edited, is only a chip;
- a thumbs up on a reply that offers Approve Plan approves it, in the mode the chat was in before Plan;
- when the agent is idle, the reaction starts a turn;
- while a turn runs, a thumbs down steers it at the next safe point (the note then warns that the last step may not have finished), and any other reaction waits in the queue. A second reaction to the same reply replaces one that is waiting (`PromptQueue.addReaction`).

**The agent's reactions.** With `gemini.chat.reactions.enabled` on, a `<reaction_rule>` sent once per session lets the agent begin a reply with `<react>X</react>`. `ChatTranscript` holds the start of a turn's first reply (up to 32 characters) while it could be that tag, and lifts the emoji onto the prompt as a badge before the reply is stored or shown. Anything else is left as text.

**Persistence.** Reactions are optional fields on transcript items, so they survive reloads, Fork and Rewind. A replayed CLI session turns its notes back into reactions (`withoutReactionNotes`). When a thread's turn came from the user's reactions, its turn-end report tells the coordinator "The user reacted ... to its reply." (`reactionReport`).

#### Spell check in the composers

The chat and Agent Home composers are spell checked by the system. `windows.ts` leaves Electron's spell checker on (a marked one-line edit). `geminiSpellCheck.ts` (fork-only, registered with a marked line in `windowImpl.ts`) shows the system's suggestions, Add to Dictionary, and Cut, Copy and Paste when a right-click in an editable field reaches the window, or a floating window it opened (the window's workbench draws the menu there).

Upstream's inputs and editors set `spellcheck="false"` on themselves, so they are unaffected. The Gemini pages set it off on their body and on for the two composers, which let their right-click through instead of showing the webview host's menu. Languages follow the OS.

#### Themed menus

Every menu in the window is drawn in the theme's colours rather than as a system menu. Three kinds of menu need separate handling.

**Workbench menus.** Upstream defaults `window.menuStyle` to `native` on a stable Mac build, which opens every workbench menu (the browser's Add to Gemini chevron, right-clicks in the editor, the explorer and tabs, select boxes) as the system's menu. `contrib/gemini/electron-browser/geminiContextMenu.ts` (fork-only) registers `custom` as the default, so they are drawn in the theme's `menu.*` colours. A user's own setting wins, and the macOS menu bar stays the system's.

**Menus built in the main process.** There are two: a right-click in a page of the built-in browser (`browserViewMainService.ts`, a marked edit) and the composers' spelling menu (`geminiSpellCheck.ts`). Both go through `platform/windows/electron-main/geminiContextMenu.ts` (fork-only), which sends the items to the window over `vscode:geminiShowContextMenu`. The workbench shows them with its context menu service and answers with the item picked, which main then runs. With `window.menuStyle` set to `native` the workbench answers at once and main opens the system's menu. A page in a window of its own (not a workbench window) keeps the system's menu.

**Select boxes.** An HTML `<select>` opens the system's menu whatever `window.menuStyle` says, so none is shown:

- In a webview each is wrapped by `webview-src/selectMenu.ts`, which keeps it hidden as the value and draws a button and one of GeminiCode's menus (`menu.ts`) in its place.
- The New Agent popup (`geminiNewAgentDialog.ts`) uses the workbench's `SelectBox`, custom-drawn unless `window.menuStyle` is `native`. Its model list comes from a running agent or, with none, the last list any session sent (`knownModelList`, kept in global state).

`test/webview/themedMenus.test.ts` fails on a new bare `<select>` in either place.

### Session snapshots, Compact and Fork

#### Session snapshots

Compress and Fork both need a second session that starts from part of an existing one, and the Gemini CLI offers no such thing over ACP. It has no fork: its ACP library routes `session/fork`, but its agent leaves it out. Its `/restore` over ACP puts files back from a checkpoint but only reports the checkpoint's history, never loading it, and `/compress` is terminal-only. What the CLI does have is `session/load`, which rebuilds a session from the messages in its file.

So a snapshot (`sessionSnapshot.ts`) is a copy of the session's file:

- its messages as they stand, after rewinds and patches (`readSessionMessages`), cut before a prompt or compacted;
- written under a new id where the CLI keeps a folder's sessions (`writeSessionCopy`). The folder must be registered in `projects.json`, which the CLI does when it first opens a session there.

On load the CLI skips the saved `<session_context>` and puts a fresh one first, for the folder it opens in, and its file tools refuse paths outside that folder.

A compacted copy is a summary, the model's acknowledgement, then the latest prompts that fit in 30% of the session (at most four, `compactSplit`). It leaves out the token counts the CLI saved, which describe the whole session. `realSessionSnapshot.test.ts` checks whole, compacted and cut copies against the real CLI.

#### Compress

Compress shortens a session to a summary plus its latest prompts. It runs from `/compress` (the CLI's name for it), from the usage popover's button, or from the card the chat shows once a session passes 40% of the window (`shouldSuggestCompact`). The code is in `chat/chatCompact.ts`, where it is called "compact".

1. A summary turn runs whose updates stay out of the transcript (`ChatController.quietly`).
2. That turn is rewound out of the session.
3. The compacted copy is written and the chat moves to it with `session/load`.

The `compact` item keeps both session ids, so Undo moves back to the full session, also after a restart. If the agent can't open the copy, the chat goes back to its session.

GeminiCode writes a copy session because the CLI's own `/compress`, and its automatic compression at half the window (keeping 30%), live only in memory and are lost when a session is reopened.

#### Fork Agent

Files: `chat/chatFork.ts`, `agents/agentForks.ts`.

A fork is a new agent that starts from another agent's conversation. The chat decides what the fork starts with, and the Agents pane decides where it works.

**What it starts with.** The chat works out the Fork dialog's token estimates and the three choices:

- **Whole**: the session's messages;
- **Compacted**: a compacted copy whose summary comes from a quiet turn rewound out of the parent's session, which the parent then reopens;
- **Conversation only**: the prompts and replies, carried with the first prompt.

Fork from Here sits at the end of a reply and stops before the next prompt (`forkPointAfter`). While a turn runs, the fork stops before that turn's prompt (`messagesBefore`, `forkedItems`).

**Where it works.** The Agents pane gives the fork a folder in one of two ways:

- Its own branch, made with `createWorktreeFrom` from the parent's folder and branch. The parent's uncommitted changes come along from a `git stash create` commit and its untracked files are copied, with the parent untouched. This is refused mid-merge or mid-rebase.
- The parent's folder, shared without owning it (`forkedFrom.sharedFolder`), so the fork never merges or removes it.

The pane has the CLI register the fork's folder with a session it closes again, and writes the copy there. It then starts the fork with `sessionId` set to the copy, the parent's chat shown, a `fork` line, and a note with its first prompt saying where it works (`forkNote`).

**In the parent's chat.** Forks are listed under their parent (`AgentRecord.forkedFrom`), and the parent's chat gets a card per fork. The card is a thread's card (`webview-src/threadCard.ts`, loaded when the first one shows) with where the fork stands (`ForkItem.card`, built by `forkCard` in `src/acp/workCard.ts`): its state, its changes, and the same buttons for them, sent back as `forkAction`. The Agents pane brings the card up to date with each refresh of the fork's or its parent's row (`AgentForks.refreshCard`). A chat that is not a project's gets the card's strings in a `cardStrings` message before its first such card, so no other chat loads them.

**Taking a fork's work.** A fork in its parent's folder has no work of its own to take, and one whose work was taken or merged has nothing more to offer. Merge into Your Branch of a fork whose parent works on a branch of its own asks where to merge (`AgentMerge.mergeTarget`). Preview in Workspace always tries a fork's work in the user's checkout. A fork of a single-repository project thread is described under [Projects](#projects).

#### Undo and Rewind

Files: `checkpoints.ts`, `checkpointStore.ts`.

**Checkpoints.** After each turn, GeminiCode keeps the text every file had before the agent first edited it in that turn, for the last 100 turns and 20 MB per agent. It is saved to `<globalStorage>/checkpoints/<agent>.json` two seconds after the turn ends, so a burst of quick turns writes once, and never while a tool runs. The file is written one file's text at a time (`serialize`), so 20 MB never goes through one `JSON.stringify`. It is deleted with the agent, and once its thread is merged back (`mergedThreads`).

**Rewinding the session.** ACP has no rewind. Rewind appends the record the CLI's own `/rewind` writes (`{"$rewindTo": <message id>}`, `rewindCliSession` in `cliSessions.ts`) to the session's `.jsonl`, then loads the session again over ACP in the same process. The CLI rebuilds its history without that message and what followed.

**The picker.** `/rewind` and Esc Esc open the same picker. It lists each prompt with the files changed since it, as the CLI's does, and offers the CLI's three choices in its words: "Rewind conversation and revert code changes", "Rewind conversation" and "Revert code changes". The two code choices show only when code changed since, as in the CLI. The code side undoes from the first kept turn after the message, and the conversation side rewinds the session.

The message is found by its text. If it can't be (a team command's prompt), only the code can be reverted. As in the CLI, only what the agent's edit tools changed goes back: the user's own edits and what commands changed stay. `realRewind.test.ts` checks this against the real CLI.

### Changes, Git and worktrees

#### Changes panel and Changes view

The **Changes panel** (`changesPanel.ts`, `webview-src/changes.ts`) is Agents layout's live diff of what the agent in front changed. Each change shows as a unified diff with Keep and Undo, which run the same commands as the editor's CodeLenses. A new file starts folded, since its lines are all additions, and what the user folds or unfolds is kept per path. The panel also has Keep All, Undo All and Commit. For an agent on its own branch it has the Try button with its chevron, and Take Changes and Stop Preview while the work is tried. Diffs are worked out with `lineDiff.ts` against the open document's text, 150 ms after the last edit, and only while the panel is visible.

With GitLab connected, the agent's merge request is one card (`mrPanel.ts`, `webview-src/mrPanel.ts`). The rows the merge checklist repeats (pipeline, review threads, marked `covers`) go under their checks (`MergeCheck.kind`) instead of showing twice.

**Whose changes.** The list keeps what the agent last wrote to each file (`agentText`, from the ACP diffs). Edits made after it, by the user or another agent, are moved into the baseline where they don't touch the agent's lines (`rebaseOriginal`). The panel and the editor therefore show only the agent's changes, and Undo All asks first when it would lose such edits. When two agents changed one file, the editor reviews the one whose text the file has, else the latest to edit it (`reviewOrder`).

**Commits.** `CommitSettler` watches the git directory of each folder with changes to review. When HEAD or a branch moves, files whose text is what HEAD has (`filesMatchingHead`) leave the list, however they were committed.

In Editor layout the **Changes view** below the Agents pane is shown instead. It lists the files the agent in front has edited, recorded from its completed edit tool calls. Each file opens a diff against its text from before the agent's first edit, **Open All Changes** shows them in the multi-diff editor, and **Clear Agent's Change List** forgets them.

#### Git

Each chat's composer shows the folder's branch as a pill that switches or creates a branch through the built-in Git extension, which is activated only when the user picks an action (`gitActions.ts`).

Source Control lists the user's own checkout and nothing GeminiCode made. An agent's work shows in the Changes panel. Three things keep GeminiCode's folders out of Source Control:

- In a folder of GeminiCode's own (`isAgentFolder`: an agent's worktree, a thread's or a review's checkout) the pill and the commit actions run plain `git` (`src/acp/gitFolder.ts`) instead of asking the Git extension, which would open the folder as a repository.
- The Git extension opens a repository for any file shown in an editor, so the fork's Git extension ignores a repository under `~/.geminicode/worktrees`, `threads` or `reviews` (`shouldRepositoryBeIgnored` in `extensions/git/src/model.ts`, marked `GEMINI-FORK`). Without this, a file from a copy made a moment ago raises Git's question about a repository found in a parent folder.
- `scmFolders.ts` closes any such repository that has been opened anyway (`git.close`).

An agent's chat also offers **Create Branch and Commit**. It stages and commits only that agent's changed files to a new branch (suggested as `gemini/<agent name>`), warns first when other files are already staged, and then clears the agent's Changes list. The message is written by the quick model from the diff (`commitMessage.ts`, the same prompt as Generate Commit Message), and falls back to the agent's name when it can't be. `commitToCurrentBranch` commits to the branch checked out instead.

#### Worktrees

An agent can work on its own branch in a Git worktree (`src/acp/worktrees.ts`, plain `git` commands). The agent's session gets the worktree (or the workspace's matching subfolder in it) as its `cwd`, and the agent record keeps the folder, branch and base. Creating one costs a checkout of the repository's files, shown as progress, and nothing on later prompts.

Worktrees live in `~/.geminicode/worktrees/<repository>-<hash>/<branch>` rather than inside the repository, so the open workspace's search, file watchers and language servers don't see every file twice. The hash is of the repository's path (`worktreesHome`): the folder is trusted along with its repository, so two repositories with the same folder name must not share one. A worktree made by a release without the hash is in `~/.geminicode/worktrees/<repository>` and stays there. That folder's trust rule is never written again, and goes when no repository of that name is trusted or the folder is gone.

**Preview and Take.** An agent's work is previewed or taken, and nothing else (`src/acp/take.ts`). **Preview in Workspace** (see [Preview in Workspace](#preview-in-workspace)) is temporary and can always be stopped. **Take** is how the work becomes the user's, once: **Take Changes** on a preview, a merge, or a merge request.

One button on every surface (the Changes panel, Home's cards, thread and fork cards, the pane's row) does the choice remembered for the repository in global state (`TryChoices` in `agents/tryChoices.ts`). Its chevron lists Preview in Workspace under one heading, and the merge and, with GitLab connected, Open Merge Request under another. Until a pick is made in a repository, the button runs Preview in Workspace.

In the Changes panel the merge button names its target, **Merge into feature/login**: `AgentsView.mergeIntoOf` reads the workspace folder's `.git/HEAD` and watches it, and draws the panel again when the branch changes. Elsewhere it reads **Merge into Your Branch**.

**The merge** (`agents/agentMerge.ts`) asks once, naming both branches, with what `takeNotes` lists:

- the commits;
- the uncommitted files it commits first;
- how many commits the target gained since the agent started, and the user's own uncommitted files (`mergeTargetStatus`);
- that the target is the default branch, as a warning;
- Verify's last result.

It commits leftovers with a message written as for Create Branch and Commit (see [Git](#git)) and runs `git merge --no-ff` in the workspace's repository, leaving conflicts for Source Control.

Before asking, it finds the uncommitted files in the target that the merge would overwrite (`mergeWouldOverwrite` in `src/acp/gitHead.ts`: changed on the branch or pending in its copy, and dirty or untracked in the target). What happens next depends on whose they are:

- In the user's folder they are the user's, so the merge is not started and the notice names them.
- In the copy of the agent a fork came from (`copyOwner`) they are the uncommitted work the fork started from. The question says they are committed there first, and they are, in the same turn of the repository's lock as the fork's own commit and the merge. Conflicts in such a copy are left there with **Open the Agent**, since Source Control does not show it.

Work is taken once. When the agent's work is in that repository already as the user's uncommitted changes (`takenIn`: Take Changes was used, or more is previewed on top of what was taken), the merge is refused with the reason, since the branch holds the same work as commits.

**After the work is taken.** Taking finishes a plain agent or a fork, so that copies and branches do not pile up (`AgentRemoval.finishAgent`). After a merge, the agent's copy and branch are removed and the agent is archived with its chat, unless the user picked **Merge and Keep the Agent** in the question. After Take Changes the notice offers **Remove the Agent's Copy**, since the taken work is not committed yet. Nothing is removed unless the copy holds nothing its target lacks (`copySpent`, asked of git again after the merge). A project's threads keep their own clean-up.

An agent kept after a merge carries on from the merged result. Its branch is reset to the target (`continueFrom`), so `startOf` gives the merged result rather than where the branch began, and a later preview does not apply the merged work a second time.

An archived agent whose branch is gone is offered a new copy when it is opened (`AgentWorktrees.rebuildCopy`, `rebuildWorktree`): the same branch name and folder from what the workspace has checked out, with the setup script run as for a new agent. The record is cleared of what was tried, taken and archived (`AgentsModel.rebuildCopy`), so the same session carries on in the same folder.

**Other places copies are cleaned up.**

- A review that ends in an approval removes its reviewer agent with its checkout and `review/` branch, and keeps the page open to say so (`removeReviewerNow`, `ReviewView.cleaned`). After comments alone or a request for changes the offer stays, since a second round is likely. A discarded review removes them outright.
- When an agent's branch has no open merge request, the merge request panel asks GitLab for the one last merged from it (`mergedMrForBranch`). When the merged commit is the copy's tip with nothing uncommitted (`mergedElsewhere`), the agent reads "merged" and the user is offered, once per window, to remove its copy (`AgentsView.mergedInGitLab`). The offer is not taken for them, because the agent's tab is the one in front.
- Clean Up considers a plain agent whose work was merged or taken and that was kept, as it does a merged thread (`cleanupWorktrees`). A merge made in GitLab is recorded with the commit GitLab merged (`resolved.sha`), so Clean Up offers that copy while it is on that commit with nothing uncommitted, whether or not the local target has the merge.

**Untaken work.** A copy that holds changes nobody took, unused for `gemini.agents.idleCopyDays` (7 by default, 0 for never), is listed first in Home's Agents card under **Untaken work** (`idleCopy` in `src/acp/agentCopies.ts`, `AgentSummary.idle`). **Take...** opens its changes, where Preview and the ways to take are. The row's menu has **Keep**, which stamps `keptIdleAt` so the count starts again, and **Remove...**, which is Remove Agent with its question. Only plain agents are listed: a project's threads show in their project, and a reviewer's checkout is Clean Up's.

**Removing an agent's folder.** `removeAgentAndWorktree` (`agents/agentRemoval.ts`) first ends what may be writing in the folder. It stops the worktree's setup script with everything it started (`AgentWorktrees.stopSetups`; the script runs in a process group of its own, `stopProcessGroup`), then the agent's turn, waited for up to three seconds so the command it runs ends with it.

`removeWorktree` then asks git twice (`git worktree remove --force --force`, which also takes a locked worktree). It finds the repository from the worktree itself, so a moved workspace doesn't matter, and deletes what is left as plain files when the folder is one GeminiCode made (`isAgentFolder`: inside `~/.geminicode/worktrees`, `reviews` or `threads`). A folder that could not be removed even so is written to `leftover-folders.json` in global storage (`rememberLeftover`) and tried again thirty seconds after the next start (`retryLeftovers`), unless an agent has the folder again or it holds a checkout.

#### Preview in Workspace

Files: `src/acp/worktreeApply.ts` (the git work), `src/acp/tryState.ts` (the decisions), `src/host/agents/agentTries.ts` (the editor side, in `dist/agentWork.js`).

Preview in Workspace brings an agent's work from its worktree into the user's checkout of the repository as unstaged changes, so the user's local server and tests use it. It makes no commit and no merge, and never touches the checkout's index or HEAD.

One agent is tried per checkout at a time. A status bar item and Source Control badges (a T) mark a try. The try is kept on the agent's record, so it survives a reload. Every change takes the repository's git lock (`inRepository`), as worktree adds do.

- **Snapshots as trees.** Each step snapshots a folder as a git tree through a temporary index (`snapshotTree`), so the folder's own index is never written. The record keeps, per repository, the base tree, what was applied (`applied`) and what Stop Preview returns to (`back`, `kept`). It is written as `applying`, with every repository's trees, before the first file is written, and becomes `trying` once they all are. A window that dies in between leaves a record the next start takes back from (`finishInterrupted`), with a notice, rather than files half in the checkout that nothing knows about.
- **Applying a difference.** `applyTrees` writes the difference between two trees into the target folder file by file, merged three ways with what the folder holds, so the user's own edits stay. A file both sides changed in the same lines gets conflict markers. A binary file, a symbolic link, a file deleted on one side or one reached through a link out of the folder is left as it is and reported apart (`ApplyResult`). Files are compared and written as git would check them out (its filters: line endings, LFS).
- **Following the agent.** When a tried agent's turn ends, the difference since the last update is applied (`appliedAfterUpdate`). A file with conflict markers pauses updating until it is resolved (`settleConflicts`), and a file open with unsaved edits is skipped until it is saved.
- **Take Changes** forgets the try: the files are the user's, unstaged as they were, and a thread is resolved. A commit of the tried files (a HEAD watcher per checkout) counts as kept.
- **Stop Preview** applies the reverse difference, to `takeBackTree`, so exactly what was applied goes and the user's edits stay. A file the preview left with conflict markers that have not been resolved since (`filesWithMarkers` of the try's `conflicts`) is first put back to the user's side of each set (`oursOfMarkers`), then merged with the user's lines kept wherever the two meet (`git merge-file --ours`). The lines between the markers were never applied, so the user's side is what they had.
- **Send My Edits** applies the user's edits to the tried files to the agent's worktree (`sendEdits`), so its next turn builds on them. In an agent's chat, "Include your edits" does it just before the message.
- **Discard Changes** (threads) saves the worktree under `refs/geminicode/discarded/` (`saveSnapshot`) and resets it to where the branch started. Restore puts it back, saving newer work first.

### Terminals

Files: `agentTerminals.ts`, `chat/chatRun.ts`, `terminalGemini.ts`, `src/acp/runCommands.ts`, `src/acp/riskyCommand.ts`.

These terminals are the user's. The agent's own commands run inside the CLI: `clientCapabilities.terminal` is false, and gemini-cli never calls `terminal/create`.

`AgentTerminals` keeps each agent's terminal per folder, as a tab in the agent's side group (`agentColumn`), so it hides and comes back with the agent. The terminals are transient, so a reload leaves no tab the agent has lost track of, and they close when the agent is removed.

It also keeps the last command of every terminal: the command line, exit code and last 200 lines (`OutputTail`, control sequences stripped). This is read from shell integration as the command runs, because a command's output can only be read from its start.

**Run on a reply's shell block** (`webview-src/runButtons.ts`) sends the block's text to the host, which:

1. takes its commands (`blockCommands`);
2. picks the place (`placeFor`): the agent's folder, or the repository a command names in a thread or project with several;
3. checks it (`runRisk`) for deletes, `git clean`, discarded work, force-push, root, a download piped to a shell, disk writes, writes outside the folder (by redirect or by a `cp`, `mv`, `rm` or `tee` argument), and several commands;
4. either asks in the block or runs it with `shellIntegration.executeCommand`, waiting for as many commands to end as the block has lines. Without shell integration after 3 s it types the command in and reports nothing.

Block states go back by the block's text, so a redrawn block keeps its result. `gemini.chat.runCommands` is `askWhenRisky`, `alwaysAsk` or `off`. A coordinator's Run always asks.

**From a terminal to Gemini:**

- Send to Gemini uses the proposed `terminalSelection` API.
- Ask Gemini on a failed command uses the proposed `terminalQuickFixProvider` API (an `explain` quick fix). Both proposals are enabled in the extension's `enabledApiProposals`. Command marks' own menus can't be extended.
- ⌘I in a terminal asks the quick model (`QuickEdits.enhancePrompt`) for one command and shows it in a quick pick before it runs.

### Projects

A project is a coordinator agent plus threads (`src/host/projects.ts`). The coordinator's chat is the project chat. Each thread is an agent on a new branch in its own worktree. Projects are on by default (`gemini.projects.enabled`). The user's guide is [PROJECTS.md](PROJECTS.md), and the go/no-go numbers are in [FINDINGS.md](FINDINGS.md).

#### The hub and the coordinator

What the user writes in the project chat goes to a `ProjectHub` (`src/acp/projectHub.ts`). The hub wakes the coordinator with one prompt that holds the threads' state, the open Conductor tracks (`conductor.ts`) and the new events. Events that arrive while the coordinator is mid-turn are batched for the next wake.

Only the user's messages wake the coordinator. A thread's result, question or failure is the user's to take up in that thread; it reaches the coordinator as context with the user's next message.

The coordinator's turn is never stopped for a new message. What the user writes while it works waits in the project chat's queue strip, with Edit and Remove, and goes to the hub when the turn ends.

A wake that fails keeps its events. Its error offers Retry, and the user's next message carries the events too; nothing wakes again by itself. A wake that failed before reaching the session sends the role brief again.

Compact works on the coordinator. Its summary lists the threads, and the next wake carries the role brief and the notes again, as it does after a context overflow moves the coordinator to a new session.

The coordinator runs on a named Flash model and reaches the hub through the `geminicode-project` MCP server (`projectMcp.ts`, on 127.0.0.1 with a token per caller). Its tools are `start_thread`, `message_thread`, `list_threads`, `read_thread` and `post`; a thread has `report`. The coordinator's calls of those tools are allowed at once and hidden, and any other tool it asks for is refused. Models often end a turn by saying their last `post` again, so a reply that only repeats it is dropped (`ChatTranscript`).

The coordinator's session runs in an empty folder of its own, `~/.geminicode/projects/<id>`, so it has no code to read and hands the work to threads. The folder links to the repository's context files (GEMINI.md, AGENTS.md and any `context.fileName`) but not to its `.gemini` or `.agents` folders, whose skills, commands and MCP servers would pull the coordinator into doing the work itself. A thread's worktree links whatever rules the repository ignores (`projectRules.ts`).

#### Threads

A thread shows in the project chat as a card that updates in place (`webview-src/threadCard.ts`, a chunk loaded with the first card). Each card has:

- one main button for the next step: Approve Plan, Preview in Workspace, Take Changes, Open the Conflict or Restore Discarded Work;
- Review Changes and Stop Preview beside it;
- a three-step line: in the thread, trying in your workspace, kept;
- a More menu for the rest, Remove Thread… among them.

The Try button works as on every surface ([Worktrees](#worktrees)). The menu on its chevron is GeminiCode's own (`webview-src/tryChoiceMenu.ts`), never a quick pick, and is the same on the Changes panel (from the `changesMenu.js` chunk), Home's agent cards and the thread cards.

Approvals stay in the thread that asked. A thread's chat has a bar back to its project chat, and the project chat's side panel lists every thread to open.

#### Starting a thread

The coordinator starts threads with `start_thread`. The user starts one with "New thread" in the + menu, which opens a dialog in the chat's webview for the title, brief, branch, model and Plan first; the thread starts at once and the coordinator hears of it afterwards.

`start_thread` returns as soon as the worktree exists. The repository's setup script then runs behind a notification while the thread's agent starts, and the brief is sent when setup ends. A thread that fails to start removes its worktree and branch again.

Git work on one repository is serialised. Every worktree add, the commit and merge of Merge into Your Branch, and the flows' commits and pushes take a turn of one git lock per repository (`inRepository` in `worktrees.ts`), keyed by its main checkout. Worktrees are therefore added one at a time per repository, and threads started together can't pick the same branch name.

Fork Agent on a single-repository thread makes a new thread of the same project. The fork is always on a branch of its own, with the repository's rules linked in, a card in the project chat and a "forked" event for the coordinator.

#### Notes and follow-ups

A note to a thread is never dropped. One sent to a thread that is setting up waits for setup to end. One sent mid-turn waits in the thread's queue strip, marked "From coordinator", with Send now and Remove, until the turn ends or the user sends it.

A follow-up on a thread's work goes to that thread whatever its state. Once its work is kept or merged, a thread is resolved and takes nothing more unless the user asks to reopen it. Resolved is stored on the thread's record, so it holds across reloads.

Merge back checks that the thread is idle both before and after its dialog, and runs once per thread at a time. Removing a thread, from the agent list or with its branch after a merge, also removes it from the hub and marks its card removed.

#### Opening and trust

New Project asks only which folder, an open workspace or any Git folder, and opens the project chat at once, named after its repository.

The Gemini CLI loads MCP servers only in trusted folders, and a coordinator without `geminicode-project` can do nothing. Opening or starting a project therefore asks the folder trust question for the repository when it is unanswered ([Security model](#security-model)). The coordinators' folder is one of GeminiCode's own trusted rules, and the repository's worktrees folder follows the repository's trust. A project with several repositories trusts one more folder, described [below](#projects-across-several-repositories). A change of trust takes effect when the agent process restarts.

A coordinator whose session opened before the CLI trusted the project's folders has no `start_thread` and can only say so. `Projects.ensureTools` prevents that: before the first wake goes out it opens the session and waits up to 10 s for the CLI to list the coordinator's tools (`ProjectMcpServer.whenListed`). If they don't appear, the message waits while one of three things happens:

- the folders are not trusted: GeminiCode asks to trust them;
- the folders are trusted already: GeminiCode restarts the agent once no agent is working (`reloadProjectTools`), and the session reopens with the tools;
- something else keeps the tools out: `projectToolsCheck.ts` reads the files the CLI decides by (folder trust, `mcp.excluded`, `mcp-server-enablement.json`) and the project chat names the cause instead of restarting.

#### Side panel and footer

A side panel (`webview-src/project.ts`) shows when the view is at least 1000 px wide. It lists the threads by state, each of which opens its chat, along with the Conductor tracks and the coordinator's model. A sash resizes it: drag, arrow keys, or double-click to reset. The extension sends the panel an update only after a burst of card updates settles.

The footer's folder and branch pills become one pill per repository in a project with several repositories (`ViewGit.repos`). The coordinator's chat shows each repository with its checked-out branch, and a thread across repositories shows its worktree of each. Each pill opens Copy Path and Reveal for that repository.

#### Settings and memory

Project settings opens as a popup over the project chat (`webview-src/projectSettings.ts`, its state in `settingsLogic.ts`), from the side panel's gear or the project's context menu. It has two tabs:

- **General**: name, repositories, defaults for new threads, stats;
- **Memory**: the Memory text, the context files and which role reads each, the repositories' own rules files, and a token estimate.

Nothing is saved until Save. Cancel and Escape ask before discarding edits, and a refresh from the extension keeps unsaved edits.

Settings live in the project's own folder, never in a repository (`projectStore.ts`): `project.json`, `instructions.md` and `memory/*.md`.

The Gemini CLI imports `@` files only from inside a session's folder, so memory can't be passed as rules files. Each role gets it another way:

- the coordinator gets it in a wake's `<notes>`, sent again only when it changes;
- a single-repository thread gets it as unseen context ahead of its brief (`ChatController.addContext`);
- a multi-repository thread gets it in its folder's `GEMINI.md`.

A new project's Memory text is Gemini's draft (`projectDraft.ts`): one direct request on the quick-edit model with each repository's README, agent rules, manifest and top folders. The draft is saved with the time it was drafted, and the popup asks the user to review it until they save from the Memory tab. Adding a repository redrafts a text that is empty or unreviewed.

#### Projects with many threads

Opening a project costs the same with 5 threads or 500, and `test/perf/budgets.test.ts` times a 500-thread project. Threads start when they are likely to be needed, and old ones move out of the way.

Opening a project starts the sessions of only its six most recently used open threads, without tabs (`warmThreads`, `resumeThread`). They start one at a time, 1.5 s apart, so they don't compete with the window's start, and any whose worktree is gone is skipped.

Any other thread starts on a sign that it is wanted (`onIntent`, `prepareThread`):

- the pointer rests on its card or side-panel row, or the keyboard selects it in the agent list;
- it is opened;
- the coordinator messages it.

A thread started that way shows its saved chat first, and prompts wait until that chat is in (`ChatController.holdPrompts`), so a note can't replace the history. `read_thread` doesn't start a thread at all: it reads one that isn't running from its saved chat.

Each wake lists every open thread but only the ten latest merged ones (`wakeThreadLines`); `list_threads` with `all: true` lists the rest.

A thread merged over a week ago is archived (`isArchived`, from `resolvedAt`). It moves under an Archived row in the agent list and leaves the side panel, and keeps its record, chat and branch.

#### Cleaning up threads' copies

**Clean Up...** in Project settings is the same Clean Up that Settings' Storage section runs (`cleanUp` in `storageSection.ts`); a project has none of its own. It offers a merged thread's copy in two cases:

- the thread's work is all merged into the repository's checked-out branch: nothing uncommitted and no commits ahead;
- the work was taken into the user's checkout and the copy holds nothing more (`keptClean`).

A thread that is at work, previewed, being merged or being set up is left alone. An idle thread's session is ended first, with its chat saved. The copy is removed together with its branch.

Opening or messaging such a thread makes a new copy, on a new branch of the same name, from what the repository has checked out (`AgentWorktrees.restoreFolder`, `rebuildWorktree`, `AgentsModel.rebuiltThreadCopy`). Where the branch exists, which is the case for a copy cleaned up by an earlier version of GeminiCode, the folder comes back from the branch instead (`restoreWorktree`).

#### Projects across several repositories

A project lists its repositories in `project.json`, its own repository first, each with a key (its folder's name). With more than one, the coordinator has to choose:

- its first wake adds how to choose among them, and every wake lists them as `<repositories>`;
- `start_thread` must name the thread's `repos`. Without them it returns an error that tells the coordinator to ask the user which, when the request doesn't say.

One thread holds every repository a task touches. Its agent runs in a folder of its own, `~/.geminicode/threads/<project>/<branch>`, which holds:

- a worktree of each repository (`<key>/`), all on one branch that is free in every repository;
- a generated `GEMINI.md` that says which folder is which, that the folder isn't a repository, and the memory;
- a `.geminiignore`.

That folder needs trusting too, so a project with several repositories also asks to trust `~/.geminicode/threads`. A thread that needs another repository calls `add_repo`, a tool only multi-repository threads are offered.

The New thread dialog offers the repositories as checkboxes, and takes its model, Plan first and branch prefix from the project's defaults.

The work comes back repository by repository:

- Preview in Workspace tries each repository's work in the user's checkout of that repository.
- With Merge into Your Branch remembered for a repository, that repository merges back on its own from the thread's card, or from a pick in Merge into Your Branch. The merge commits only that worktree's work, and the thread is resolved once no repository has work left.
- Undo and Remove delete every worktree, then the thread's folder.

### The GeminiCode browser

Upstream's Integrated Browser ships with agent tools, but they reach only Copilot's chat. GeminiCode serves its own tools over the same browser.

#### The server and its tools

`src/acp/browserMcp.ts` is an MCP server on 127.0.0.1 (Streamable HTTP, built on `localMcpServer.ts`, described under [Team tools](#the-local-mcp-servers)). Each agent has its own path and its own bearer token, an HMAC of a random key. `src/host/browserTools.ts` passes the server to each agent session in ACP's `mcpServers`, only when the CLI advertises `mcpCapabilities.http` (the bundled CLI does), and disposes the server when `gemini.browser.enabled` is turned off.

The tools are `browser_navigate`, `_snapshot`, `_click`, `_hover`, `_type`, `_select`, `_press_key`, `_scroll`, `_back`, `_forward`, `_reload`, `_wait`, `_screenshot`, `_dialog`, `_console`, `_network` and `_dev_servers`. They call the fork-only workbench commands in `contrib/gemini/electron-browser/geminiBrowser.ts`, which use upstream's browser view and Playwright services directly. The commands run only fixed actions, never code from the extension. Each agent has a Playwright session, `gemini-agent:<id>`, and owns the pages it opens.

A few tools have their own source:

- `browser_console` reads the page's console from the browser view (`getConsoleLogs`).
- `browser_network` reads the requests that a fixed Playwright listener keeps on the page (`recordNetwork` in `geminiBrowser.ts`). The listener is attached when the agent's page opens or is handed over, and keeps the newest 500.
- Both filter in the extension and send back a count and the last lines, never the whole log.
- `browser_dialog` uses Playwright's `replyToDialog`.
- `browser_dev_servers` (`src/acp/devServers.ts`) sends one HTTP request to each usual dev port on `127.0.0.1` and `::1`, all at once, and only when called.

The model has to be told when to use the browser. gemini-cli's `web_fetch` refuses any host that resolves to a private address, or doesn't resolve, before fetching, and otherwise fetches through Google. So the tool descriptions, the server's `instructions` and the shared-page note tell the model to use the browser for local, private-network and signed-in pages. When a `web_fetch` call fails for that reason (`src/acp/webFetchHint.ts`), the chat adds a notice that points to the browser.

#### Agents' pages

`geminiBrowser.ts` adds the "Gemini is using this page" bar, with Stop, to pages an agent owns. Pages open in the side group without taking focus.

An agent's page is never throttled in the background (`browserView.ts`, a marked edit). A throttled page runs no animation frames, so Playwright's stability check would never pass.

Open, snapshot and screenshot return the page's real URL, which the server checks after every step. Removing an agent closes its pages and its session. Pages the user handed it are the exception: they go back to the user.

With `gemini.browser.keepSignIns` on, `_gemini.browser.open` creates agents' pages in workspace storage instead of agent storage (`agentPageStorage`). It stays with agent storage where the user's own pages use workspace storage, in an empty or untrusted window, and under a network policy. The ids of the pages agents opened are kept in workspace storage, so after a reload a page an agent opened is told apart from one the user handed over.

Two defaults go with the browser. The extension turns `workbench.browser.openLocalhostLinks` on, and a link clicked in a Gemini chat opens beside the chat rather than behind it (`browserTabManagementFeatures.ts`, a marked edit).

#### What a page may load

These rules decide what an agent's page may open and what it may load once open:

- `gemini.browser.allowedOrigins` (`isAllowedOrigin`) is checked before anything else for every http(s) page: on navigate, after every step and on hand-over.
- Local http(s) URLs open freely.
- Any other origin, including one a click or a redirect leads to, asks once per agent and site in a modal dialog, and the page goes back if the user refuses. With `gemini.browser.allowOtherSites` off, they are all refused.
- `file:` URLs follow the agent's file policy, and so does every file an agent's page loads.
- A page the agent could have written (a `file:` page, or one on this machine) reaches another site only when the user already let the agent see that site, by answering the dialog or by handing it a page there. Such a load never asks.
- A page on a site the user allowed loads what it likes, as that site's pages do in any browser.

The rules about what a page loads need work in the main process, for two reasons. Electron gives `file:` pages more than a browser does, so a page the agent wrote could otherwise show it a file the policy refuses, in a frame or through fetch or a worker. And any local page could fetch the user's intranet or signed-in sites with the browser's cookies, which `gemini.browser.keepSignIns` keeps.

The main process enforces them in `platform/browserView/electron-main/geminiAgentFiles.ts`, hooked into each browser session by marked edits in `browserSession.ts`:

- It holds each `file:` load of a Gemini agent's page, and each load of another site by an agent's local page, until the page's window has asked the extension (`_gemini.browser.loadAllowed`, `BrowserToolHost.loadAllowed`). Loads of another site cover frames, fetch, XHR and the rest, and the page's own navigation to another site, which is held the same way. A site the agent asked for is known by then; one the page picked is refused.
- An agent's documents get `worker-src 'none'`, because workers load files where neither `webRequest` nor the session's `file:` handler sees them.
- Loads with no page, such as a service worker's, are refused in a session that held an agent's page.
- A `file:` page the user hands over is reloaded, so its files are checked as the agent's.

#### Handing a page to an agent

**Let Gemini Use This Page** is an `Action2` in `geminiBrowser.ts`, in the page's actions toolbar and the Command Palette. It is hidden on any agent's page (the editor-scoped `geminiBrowserPageIsAgents` key) and when `config.gemini.browser.enabled` is off. It calls the extension's `_gemini.browser.handOver`, which takes four steps.

1. It shows a quick pick: New Agent..., the running agents, and up to ten recent ones, which start before they get the page (`BrowserTools.handOver`).
2. It checks the page's URL as for the agent's own pages, without asking (`handOverRefusal`): http(s) within `gemini.browser.allowedOrigins`, and off this machine only with `gemini.browser.allowOtherSites` on; `file:` per the file policy; nothing else.
3. It calls `_gemini.browser.share`. The workbench refuses a page that any agent owns or that is being handed over (one agent per page), adds the agent's session as the page's audience (the main process refuses that outside the network policy), makes the agent the owner, and waits for Playwright to see the page.
4. It checks the returned URL again, records the page as the agent's and its origin as allowed for that agent (`adopt`), and adds a note to the agent's composer that names the page and says its text is not the user's.

New Agent in the quick pick opens one popup, `_gemini.newAgentDialog` in `geminiNewAgentDialog.ts`, for the folder, whether the agent gets its own branch, the model, the mode and an optional task. The workbench draws the popup because no extension API can float a form over the browser's page; its block carries `monaco-dialog-modal-block` so that the browser's overlay manager hides the page under it. `AgentsView.newAgentFor` then starts the agent with its tab open, and a task is sent with the page.

**Stop Sharing** on the bar (`gemini.browser.stopSharingPage`) sets the owner back to the user and removes the audience. The agent's next tool call finds no page.

A page counts as handed over when it is recorded as such or is not in agent storage, since pages agents open always are. A window reload therefore doesn't make Remove Agent close a page that belongs to the user.

#### Add to Gemini

**Add to Gemini** does for Gemini what upstream's Add to Chat does for Copilot's chat, which GeminiCode turns off. It is the `GeminiBrowserAddToGemini` split button in a page's toolbar, driven by `GeminiPageContext` in `geminiBrowser.ts`.

It drives the same page overlays as upstream: `toggleElementSelection` in select or comment mode, `toggleAreaSelection`, and `setElementComments` for the pinned notes. It sends the element, the notes, a screenshot or the console to `_gemini.browser.addToPrompt`, which builds the attachments (`src/acp/pageContext.ts`) and adds them to the composer of the page's agent, or else of the chat in front.

The editor-scoped `geminiBrowserElementSelection` key marks a selection as Gemini's. Upstream's chat integration (`browserEditorChatFeatures.ts`, one `GEMINI-FORK` check) ignores selections while Copilot's chat is off or the selection is Gemini's. Gemini's keybindings take upstream's (Cmd+Shift+C, Cmd+Alt+C) only while Copilot's chat is off.

### Keep awake

On macOS, the extension keeps the Mac awake while any prompt runs on the shared agent process (`AgentRuntime.onDidBecomeBusy` and `onDidBecomeIdle`). It runs `/usr/bin/caffeinate -i -w <extension host pid>` (`src/acp/keepAwake.ts`), which prevents idle sleep only, not display sleep. `caffeinate` exits on its own if the extension host dies, so it can never outlive GeminiCode.

The extension stops it when the last prompt ends. If it exits on its own while a prompt runs, it is started again, up to three times per busy spell. If it fails to start, it is not tried again. `gemini.keepAwake` turns the feature off.

### Look

#### Themes and defaults

The extension contributes two colour themes (`extensions/gemini/themes/`), **GeminiCode Dark** and **GeminiCode Light**. Each is a complete theme with its own token colours, so it needs no other theme. The `ThemeSettingDefaults` edit makes them the defaults directly, because a `configurationDefaults` entry would let upstream's default theme show first. The high contrast defaults stay upstream's.

The other defaults come from two places, and the user can change every one:

- the window defaults for the side bar, tabs, title bar and startup (see [The workbench contribution](#the-workbench-contribution));
- the extension's `configurationDefaults`: JetBrains Mono as the editor font, the `geminicode-icons` file icons, localhost links opening in the browser, no breadcrumbs or minimap, and a slightly roomier editor.

The layout uses only native views and editor groups, so every part stays resizable.

#### The webviews' styles

The webviews' stylesheets (`media/chat.css`, `media/panels.css` and the shared `media/menu.css`) name the theme's colours once, as `--gemini-*` variables, so they follow any theme. Sizes come from `media/tokens.css`. High contrast themes keep their own colours and borders. Chat text is 15px (`--gc-text-lg`).

Colour is used sparingly. The Gemini gradient is kept to the sparkle, the working bar on the composer's top edge and the focused composer's outline. Selections, menu highlights and quick-input focus are graphite greys rather than the accent, in both themes. The user's chat bubble mixes the editor's foreground into its background (7%) and its border (15%).

`media/glass.css`, loaded last on every page, gives the webviews the same glass as the workbench:

- cards and the composer have a lighter top edge;
- buttons and pills are glass;
- pop-ups are opaque, with a sheen and one shadow: the **+**, model, branch and folder menus in `webview-src/menu.ts`, the `@` and `/` picker, usage, and the dialogs.

Nothing uses `backdrop-filter` or a mask, and `test/themes/noBlur.test.ts` fails on one. Every animation is a `transform` or an `opacity`, paused while the view is hidden.

#### The Appearance page and the menus

The **Appearance** page (`appearance.ts`) is in `dist/pages.js` and loads when first opened, on the shared page shell with its script in `media/appearance.js`. It marks the theme the window shows. With `window.autoDetectColorScheme` on it reads the preferred light or dark theme, and picking a theme turns auto-detect off so that the pick holds. A pick comes back as a message that only marks the chosen buttons, so focus stays where it was. One piece of the page's work runs at startup instead, in `oldAccent.ts`: removing an accent that was picked in an earlier version.

GeminiCode's own menus replace the system select menu and quick picks. That covers the model, branch and folder menus and every choice a page asks for. For example, Connections' Sync Design System, in a window with several repositories that name a design system, opens a menu of them from the `connectionsMenu.js` chunk and names the one picked to the command; the command's own quick pick is left for the Command Palette.

The branch menu asks the extension for the folder's local branches (`listBranches`), and switches or creates one through the git extension's API (`switchBranch`).

### Team tools

Team tools are the connectors to Jira, GitLab, SonarQube, Snyk, Figma and Confluence, offered to agents as MCP tools and to GeminiCode's own pages. This section starts with the server base they share with GeminiCode's other MCP servers.

#### The local MCP servers

GeminiCode runs four MCP servers of its own, listed as `ownServers` in `configuration.ts`:

- `geminicode-browser`, the browser's;
- `geminicode-tools`, the team tools' (`src/acp/teamToolsMcp.ts`);
- `geminicode-project`, a project's;
- `geminicode-index`, the index's.

Debug mode, off by default, adds `geminicode-debug` ([DEBUG_MODE.md](DEBUG_MODE.md)).

All are built on `localMcpServer.ts`, which gives each of them:

- Streamable HTTP on `127.0.0.1`. Replies are plain JSON, except to a `tools/call` from a client that accepts an event stream. That call is answered as a stream at once, kept alive every minute until the answer with a comment, or with a progress notice when the call gave a progress token.
- One URL and one HMAC bearer token per route.
- Protection from pages in a browser: a request with an `Origin` header, or with a `Host` other than the server's own loopback address, is refused before the token is looked at.
- A JSON-RPC error for a request that fails, and an error result the model can read for a tool that throws.

The browser's and the team tools' routes are agents. Both also keep slots for spare sessions, at most eight unbound, and a slot is bound to the agent that takes its session. An agent's slots are dropped when it is removed, after which they answer 404.

#### Connectors

`TeamConnections` (`src/host/teamConnections.ts`) owns `geminicode-tools` and gives it to every session once any tool is connected.

The server lists only the tools of the connected services, and lists them to an agent only once its task needs them (`enableTeamTools`). A task needs them when:

- a prompt or an attachment names a ticket, merge request, page or design of a connected tool (`promptNeedsTools`);
- it is a team flow;
- the user picks Use team tools in the + menu, which the agent's record remembers.

A running session hears of the change through `notifications/tools/list_changed`, so no session reloads. A task that needs no team tool carries none of their definitions in its model calls.

The connectors call each service from the user's machine, so the Mac's VPN, proxy and certificates apply:

| Tool | Connector | Auth |
| --- | --- | --- |
| Jira Cloud REST v3 | `jira.ts` | email plus API token |
| GitLab REST v4 | `gitlab.ts` | `PRIVATE-TOKEN` |
| SonarQube Web API | `sonar.ts` | bearer token |
| The user's Snyk CLI | `snyk.ts` | JSON and SARIF output |
| Figma desktop app's Dev Mode MCP server on `127.0.0.1:3845` | `figma.ts`, a small MCP client | none |
| Confluence Cloud REST | `confluence.ts`, in its own bundle (`dist/confluence.js`) | the Jira site's email plus API token |

Tokens are in SecretStorage only; agents never see them. Tool results are trimmed text (`teamTools.ts`), never raw JSON. Results that carry other people's text are wrapped in an `<external>` tag (`external()` in `teamTools.ts`), which the server's instructions tell the model to read as data. Team defaults come from `.gemini/geminicode-tools.json` (`teamDefaults.ts`).

#### Timeouts, retries and unreachable servers

`teamHttp.ts` gives every read an 8-second timeout and every write 20 seconds, and turns a failure into a reason the user can act on:

- no answer: check the VPN;
- 401: replace the token;
- a write with no answer: it may have gone through, and its audit intent stays open.

It keeps one reachability state per server (`teamReachability`). After no answer, calls to that server fail at once for 30 s, then for 1, 2, 4 and 5 minutes, and `TeamConnections` checks the server again when each wait ends. A refused token stops calls with that token until it changes.

A read that meets 429, 502, 503 or 504 is retried once, honouring Retry-After up to 5 s. A write is never retried.

#### Figma

Figma takes several seconds per frame and may give up on one by itself. `figma_design` is built around that:

- it reads without Code Connect, unless the repository's defaults file sets `codeConnect`, and without the screenshot, with a deadline per call;
- a frame too large for one answer is read a section at a time, each part under the CLI's 40,000-character cap (`figmaPartLimit`);
- a read that Figma stopped is answered with the frame's outline and variables;
- requests go one at a time, and a frame's design is kept for ten minutes, keyed by file and node.

#### Jira sites

`JiraSites` (`src/acp/jiraSites.ts`) puts the user's Jira sites behind one client with `JiraClient`'s methods.

A call about a ticket goes to the site that has it. A link is routed by its host, and a key by the site its project was read from. A key not seen before, or one whose project two sites have, is looked for on every site. A key found on two sites is refused (`AmbiguousTicketError`), and the model is asked for the link.

Searches and the user's tickets come from every site. `max` is shared among the sites, and notes name the sites that didn't answer or that have more. Home groups tickets by site, each with its sprint.

The first site keeps the single-site storage (`default`). The others, and their tokens, are added and removed from Connections (`siteConnections.ts`). A write routed to a site names the site in its audit record.

#### Confluence drafts

Confluence on Atlassian Cloud shares the Jira site's account, so Connections turns it on per Jira site (`connectConfluence`) without a token of its own. Its code loads from `dist/confluence.js` the first time it is used (`src/confluence.ts`, `confluenceFeature.ts`).

An agent never publishes a page. It reads, it drafts, and the user publishes from a review page.

- `confluence_search` and `confluence_get_page` read, as other reading tools do.
- `confluence_draft_page` publishes nothing. It keeps a draft on disk (`confluenceDrafts.ts`) and opens the Review Page in the agent's side group. The draft holds the agent's Markdown and, for a new version of a page, the page's document and the version it was drafted against.
- The **Review Page** (`confluenceReviewPage.ts`, `webview-src/confluenceReview.ts`) shows the page in Confluence's document format with the draft's changes marked block by block (`blockChanges` in `blockMerge.ts`). The user keeps or undoes each (`draftReview.ts`).
- **Publish** is a page-only write, `confluence_publish`, through `teamWrite`, so it is checked and audited as any write. It publishes the page as it is at that moment with only the kept changes and the user's edits (`publishBlocks`), against the version the draft was made from.

Blocks that Markdown can't write (mentions, macros, tables, media, inline comments and the like) are never rewritten. Where the draft dropped or rewrote one, the page's block stays unless the user picks the agent's version (`confluenceSafe`).

When Confluence has a newer version than the draft was made from (`ConfluenceConflictError`), nothing is written. The draft is merged three ways with the latest version, and the page asks only where both changed the same block.

#### Reads, writes and the confirm class

Reading tools are answered at once, without a permission card (`TeamConnections.instantAnswer`, the same hook projects use). The index server's reading tools are too (`indexInstantAnswer` in `indexMcp.ts`): the searches, the repository map and the language servers' three, but not `research`, which spends model calls. GeminiCode answers these itself because in Default mode the Gemini CLI asks before every MCP tool, and the CLI's own read-only policy covers only its built-in tools.

Write tools always reach the permission card.

The confirm class (`teamConfirmTools`) is stricter. It is a ticket's status, a time log, a new merge request and a merge, plus the same actions in a team's own `jira` and `gitlab` MCP servers. These go through `PermissionBroker.confirmOnly`, which drops every option but Allow once and Reject and skips the instant answers. The reason is that the CLI applies "Allow for this session" to all of a server's tools, so one such answer would cover every later write.

#### Audit log

Every write, by an agent or from a page, goes through the audit log (`src/acp/auditLog.ts`). A write records an intent before the call, then a result with the id the tool gave back, or the failure. Each record is one JSON line, in a file per day under global storage, and the files are never rewritten.

An intent with no result is a write that was running when the app quit. Three places show those:

- **Open Audit Log** (`src/host/auditPage.ts`, a webview page over the same files) highlights them;
- Home lists them under Unfinished;
- the tooltip of the Gemini status bar item counts the day's writes and the unfinished ones (`statusBar.ts`).

Days older than `gemini.audit.keepDays` are removed a minute after startup (`storageMaintenance.ts`). The default is 90 days and the minimum 7; `0` keeps everything. The deprecated `gemini.storage.keepLogsDays` counts where only it is set.

#### A repository's own Jira and GitLab servers

A repository may name Jira and GitLab MCP servers of its own. Once the user takes them over (`src/host/teamTakeover.ts`), `TeamConnections` runs them as children (`src/acp/teamContainers.ts`): pinned images, `docker run -i` with the tokens only in the child's environment, and a curated tool list. It talks to them through a small stdio MCP client (`src/acp/mcpStdio.ts`).

Neither a container that is starting nor one that can't start holds up an agent's turn:

- Jira's and GitLab's children are warmed when an agent's session opens. The others start on their first call. Each stops when idle.
- A call waits at most 8 seconds for a start that is under way, and the start goes on without it.
- After a failed start, calls skip the child for 5 minutes.

`runTeamTool` sends the calls that map one to one through the children. The rest go through the in-process connectors, and so does everything when a child can't start.

#### Performance trace and benchmark

**Record Performance Trace** (`src/host/traceCommand.ts`, `src/acp/traceRecording.ts`) restarts the agent once with the CLI's OpenTelemetry export going to a file in `<globalStorage>/traces/`, with prompts left out of the export. While it records, the end of every turn gets a readout in the chat of where the time went, hop by hop, against a budget for each hop (`turnReadout`). The fork's own hops come from what the chat controller measured; the model's and the tools' come from the CLI's file. Stop reads the whole file back into a table of each turn's routing call, model calls, tool calls and cached tokens. The CLI writes its records as JSON objects back to back, not one per line, and `parseTraceFile` reads that format.

**Run Benchmark** (`src/host/benchmarkCommand.ts`) and `scripts/bench-run.mts` share `src/acp/benchmark.ts`, which the command loads only when it runs. A variant with `run` takes each task as a Run ([Verify](#verify)): `runSteps` there calls the same `advance` the app does, with the task's `check` as the checks, a Plan mode session as the reader and a new session per fix round.

### Merge request reviews

A review is a draft that only the user's post sends to GitLab. There is one per merge request (`src/host/reviewSession.ts`), and `src/host/reviews.ts` lists them.

The code is split by when it is needed. The list, the diffs' documents and the comment controller are in the extension's own bundle, because Home shows the reviews in progress from the window's start and a reviewer only reads. The session loads from `dist/review.js` (`src/review.ts`) when the first review opens, and takes the repository lock and the pages' bundle through `ReviewDeps`.

#### The clone

A review or a fix checks the branch out from the user's clone of the project. `findClone` (`src/acp/cloneSearch.ts`) looks for it in this order: the clone remembered for the project, the window's folders, the folders agents used, then VS Code's recent folders. The one it finds is remembered.

With none, `reviewClone.ts` offers Choose Folder..., whose pick is checked to be a clone, or Clone It..., which runs `git clone` over HTTPS or SSH in a terminal so that git asks for the user's own credentials.

#### The reviewer

The reviewer agent reads the merge request against its ticket and the open threads, and ends with its findings as a JSON block.

It works in a worktree of its own, checked out at the source branch on GeminiCode's own `review/<iid>-…` branch (`reviewWorktree` in `releaseMerge.ts`), under `~/.geminicode/reviews/<repository>` (`reviewsHome`). The CLI never trusts that folder, so the merge request's own settings, hooks and MCP servers never run. Folder trust is the one per-session control for this. The CLI (checked at 0.64.0) offers no per-session way to ignore a branch's `.gemini/settings.json`, hooks or MCP servers: `session/new` takes only `cwd` and `mcpServers`, and `--allowed-mcp-server-names`, `GEMINI_CLI_HOME` and `hooksConfig` apply to the whole process.

The reviewer can only read. Its prompt carries the merge request's description and the ticket's text, GeminiCode answers its read-only git commands, and its team tools only read (`TeamConnections.markReadOnlyFolder`, `readOnly` in `teamTools.ts`).

A second review of the same merge request reuses the worktree, moved to the new head, and its reviewer.

#### The draft

`src/acp/reviewDraft.ts` turns the reviewer's block into draft comments, replies and suggested changes. The module holds the draft's logic and calls nothing:

- ticking and editing; an edited comment of Gemini's is kept when Gemini reviews again;
- moving comments to a newer version by the text of their line;
- the GitLab position each comment is posted at.

Every change is written to `<globalStorage>/reviews/<project>-<iid>.json` (`src/acp/reviewStore.ts`), so a closed page or a quit loses nothing. Home, the reviewer's chat and **Open Merge Request Review** reopen the review from there. A draft is deleted once it is posted or discarded, or after two weeks untouched.

#### The diffs

`src/host/reviewDiffs.ts` shows read-only documents of the two commits that GitLab's `diff_refs` name. It reads them with `git show <sha>:<path>` from the user's clone after fetching both branches, so neither the user's checkout nor the reviewer's worktree is read or changed.

Comments and threads in those diffs go through the comments API (`src/host/reviewComments.ts`). The Review page and the diffs edit the same draft.

#### Posting

Posting writes each ticked comment through `teamWrite`, so it passes the same checks and audit log as an agent's write. Comments are posted against the version the user reviewed.

- A comment on an unchanged line carries both `old_line` and `new_line`, as GitLab requires.
- A comment GitLab refuses on a line is posted as a general comment that names the file and line.
- When the source branch moves, the page says so. Refresh reads the new version and marks the comments whose line changed.

#### Address Comments

The same session reads the user's own merge request in mode `author` (`SavedReview.mode`). The command is `gemini.team.addressComments`, offered from Home's **Mine** rows (`mineAction` in `src/acp/dashboard.ts` picks what a row offers) and from the merge request card in Changes.

No reviewer starts. The page shows the threads with Fix with Gemini, Reply and Resolve, and one post button.

Fix with Gemini goes through `TeamFlows.fixThreads`, which shares `startFix` and `pushFix` with Home's Fix: the agent on the branch commits, GeminiCode pushes, and `mrFixDraftRepliesPrompt` asks for the replies as a JSON block instead of posting them. `addFixReplies` (`reviewDraft.ts`) puts the replies in the draft, ticked and resolving, without touching a reply the user wrote. Fix All with Gemini (`fixAll`) sends every open thread without a drafted reply through the same call in one turn, since comments on linked code want one fix.

The fixing agent is `fixAgentId`, never `agentId`. A review's `agentId` is read-only (`readOnlyBy`), and a fixer must write.

Replies and resolves go out through `teamWrite` on Post, as a reviewer's do, so the user reads each one before it is sent. The page stays open afterwards. An author's draft is left out of the reviews in progress.

Home counts a merge request's open threads from its discussions whenever the merge request has comments (`notes`). It does not rely on GitLab's `blocking_discussions_resolved`, which is false only in a project whose settings make open threads block a merge, and so says nothing about open threads anywhere else.

### Workspace index

GeminiCode indexes each folder agents work in, and the documentation the user attaches, and serves both to sessions through its MCP server `geminicode-index`. The decision is recorded in [ADR 0010](adr/0010-workspace-index.md), and the user's view is in [the guide](guide/agents.md#workspace-index-and-docs).

#### Where the indexer runs

`src/acp/index/indexer.ts` runs in a process of its own (`src/indexer.ts`, bundled to `dist/indexer.js`) and is never loaded in the extension host. `IndexClient` forks it with the app's own Node on the first request. The process sets itself to the lowest priority and stops after ten idle minutes.

`WorkspaceIndex` (`src/host/workspaceIndex.ts`) owns the client and the MCP server. When the indexer restarts, it opens again the folders this window keeps current.

Failures are bounded:

- A crash restarts the indexer with a growing delay, three times at most. After that, new sessions get neither the index tools nor `indexHint` for ten minutes, and then the next request starts it again.
- A query that is not answered within 30 s fails for its caller.
- A process that leaves three queries unanswered is ended, so the crash path starts a fresh one.
- Builds, reconciles and docs ingests have no time limit, since they run as long as the repository is big.

#### Storage and isolation

Each folder has one SQLite file (`node:sqlite`), `~/.geminicode/index/code/<sha256 of the real path>/index.db`, in WAL mode and written in short transactions (`indexStore.ts`).

One window writes and the others read, decided by a lock file (`indexLock.ts`). The lock holds a pid, a time and a token. It is written whole and linked into place, so two processes can't both take it, and its time is rewritten every minute. It is taken over when its process is gone or its time is five minutes old. A release removes only the holder's own lock.

A file that can't be opened is handled by cause. One that SQLite reports damaged, or one from another schema, is moved aside and rebuilt, and queries answer from live search meanwhile. Any other error (busy, a full disk, too many open files) keeps the file, fails, and tries again 30 seconds later.

An agent's worktree gets an index file of its own. It is copied from its workspace's with SQLite's online backup, 256 pages a step so that queries go on, then reconciled, and it is removed with the worktree.

An index nobody used for ten minutes is closed until the next request or change. Indexes no window used for 30 days are deleted.

#### What is indexed

The list of files comes from `git ls-files` (cached and untracked, not ignored) or, without git, from a bounded walk (`inventory.ts`). The walk stops at 50,000 files, and results from such an index don't say they are complete.

Left out are the files `.geminiignore` and `gemini.index.exclude` name, `secretPathReason`'s files, binaries, lock files, minified code and files over `gemini.index.maxFileSizeKb`. `gemini.index.include` forces files back in, except secrets and binary content (`SkipRules`), and a file stored as left out is read again once it is included.

Git lists a link as a file. A link is indexed only when it leads to a file inside the folder that isn't a secret file (`statInFolder`, the check `read_file` makes). Paths from file events are resolved through linked folders too.

#### Parsing

`parse.ts` finds definitions with per-language line patterns (`languages.ts`). It cuts chunks at top-level definitions, and at the members of long classes, and keeps relative imports, resolved to files (`resolve.ts`). Each step is linear in the file's definitions, so a generated class of thousands of members parses in milliseconds.

Imports are resolved again only when files are added, and only those whose specifier names an added file. Chunk text is stored compressed. `cochange.ts` counts the files changed together in the last 500 commits.

#### Keeping it current

A reconcile compares size and mtime, then a content hash, so only changed files are parsed (`runReconcile`). Most changes never need one, because they arrive as events.

In a folder of the window:

- Each folder gets a file watcher and a watch on HEAD and the branch refs (`indexWatchers.ts`). File events are batched: a batch goes a second after the last event, and three seconds after the first at the latest (`flushDelay`).
- A batch holds up to 5,000 paths so that it can first leave out what git ignores, in one `git check-ignore`. A build that writes thousands of files into an ignored folder then sends the few sources that changed, not a reconcile.
- More than 300 changed paths at once reconcile instead (`changeBatch.ts`).
- A deleted folder, which can come as one event, drops its files by path prefix.
- A new folder also comes as one event. It costs two checks when the rules or git leave it out, and otherwise a listing of its own files (`listFolder`'s `under`). Only a folder of more than 300 files reconciles.

In every folder, inside the window or not, an agent's completed edits are passed on as they happen, so its next search finds them.

A worktree outside the window has no watcher. When each turn ends it gets the files `git status --porcelain` lists plus those `git diff --name-only` shows since the last look (`gitChanges.ts`). More than 300, or no answer from git, reconciles.

Removals, like writes, run in transactions of about 40 ms.

#### The index's tools

`IndexMcpServer` (`src/acp/indexMcp.ts`) binds each agent's route and token to the folder it works in, and a spare session's slot to its folder, so no token reaches another folder's index. The server is one of `ownServers`, so `--allowed-mcp-server-names` always includes it. Its instructions carry the folder's outline (`repoMap.ts`), fetched when a session is prepared.

- `code_search` runs BM25 over the chunks, with names and paths weighted above body text and the chunk that defines a queried name first (`query.ts`).
- `find_symbol`, `related_files` and `repo_map` read the symbols, imports and co-change tables.

Results are capped at 8,000 characters (`format.ts`). Within that, `code_search` shows each hit's chunk, up to 30 lines, and `find_symbol` shows the first definition's body, so the model works from what it found rather than opening the file again.

While a folder's first build runs, `code_search` and `find_symbol` answer from the app's ripgrep and say so. Those answers leave out what the index leaves out: secret files, `.geminiignore` and `gemini.index.exclude`.

#### Docs

`DocsSources` (`src/host/docsSources.ts`) keeps the sources, and the folders each is attached to, in `~/.geminicode/index/docs/sources.json`. A worktree's agent sees its workspace's docs.

Fetching happens in the extension host (`src/acp/docs/crawler.ts`). The crawler tries `llms-full.txt`, then `llms.txt`, then the sitemap, then links under the address, within robots.txt and a page limit, and with conditional requests.

What it may fetch is checked at every hop:

- Redirects are followed by hand, each hop checked against `gemini.docs.allowedDomains` and the source's scope.
- Sitemaps named by robots.txt or by a sitemap index must be on an allowed host.
- Nothing is fetched from a private, loopback or link-local address unless the source's own address is one.
- Each request connects to the address its host was checked at (`pinnedFetch`: Node's `http` with a `lookup` that answers only that address, since `fetch` takes none). A name that resolves elsewhere a moment later is therefore not followed. Through a proxy the proxy resolves the name, and this does not hold.
- Bodies are read through a 5 MB cap, whatever length the server gives.

Pages go to the indexer in batches of 20 pages or 8 MB. The indexer converts HTML to Markdown (`htmlToMarkdown.ts`, nesting kept to 200 levels), cuts it by heading and stores each source once (`docsLibrary.ts`), in transactions of about 40 ms. A store that SQLite reports damaged is fetched again; one that fails to open for another reason is kept.

Due sources refresh in the background. A source whose fetch failed is tried again 15 minutes later, then after twice as long each time, up to a day. A lock beside the stores lets one window fetch a source at a time.

#### The Index page and other surfaces

The Index page (`src/host/indexPage.ts`, `webview-src/indexPage.ts`) is Agent Setup's Index & Docs tab. It opens as a tab in the active group from a workspace row's Index menu in the Agents pane, from the status bar menu or from **Gemini: Manage Index**. Its Files Left Out popup groups the left-out files by reason and adds files to `gemini.index.include`. Suggested docs come from the folder's manifests and a list that ships with the extension (`src/acp/docs/suggest.ts`).

The index shows in three more places:

- The Gemini status bar item shows **Indexing N%**, only while a build of 50 files or more runs (`statusBar.ts`).
- Enhance prompt gets the folder's outline and the files the index finds for the draft, when the index answers within 400 ms.
- @-mentions outside the window list files from the index.

#### Getting the model to use it

The chat sends `indexHint` with a session's first prompt once the folder's index is built. The hint is never shown in the chat.

Search results rank tests below the code they test unless the query asks for tests, and they say they are complete, so the model reads what they point to instead of checking with `grep_search`. Measurements are in [FINDINGS.md](FINDINGS.md#workspace-index).

### Context per model call

The chat's usage popover, and Agent Setup's Measure buttons with `gemini.developer.showTools` on, show what every model call carries in the workspace (`src/acp/contextCost.ts`, `src/host/contextCostProbe.ts`).

The probe sends one "reply OK" prompt on the lightest Flash model per variant, each in a CLI started as agents are (`getAgentCommand` with an explicit `--allowed-mcp-server-names`). The variants are:

- every server and GeminiCode's own (the total);
- none (the CLI and context files);
- an empty untrusted folder (the CLI alone);
- each server alone;
- GeminiCode's servers alone.

The page shows each test prompt's input tokens as the CLI reported them, never a difference between two ([design rule 10](#design-rules)). The probe runs only on request. The readings are kept in global state per folder, and each server's reading shows beside its switch.

Heavy readings are pointed out in words (`heavyReadings`): a server whose reading is half as much again as the folder's alone, or context files that put the folder that far above an empty one. Memory files show their size in characters, including the files they import with `@`.

### Verify

Verify runs a repository's checks on an agent's work and shows the result in the Changes panel ([guide](guide/agents.md#verify-an-agents-work)). Test First, containment, Sandboxed sessions and Runs are built on it and described here too.

Nothing is refused on a result. The card sits above Preview in Workspace, Merge into Your Branch and Open Merge Request, and they go ahead whatever it says.

| Module | What it holds |
| --- | --- |
| `src/acp/checksConfig.ts` | The `checks` section of the team defaults: its commands, when they run, and which files are protected (tests, lockfiles, test configuration by default). In the bundle every window loads, with `teamDefaults.ts`. |
| `src/acp/verify.ts` | The decisions: what two passes add up to (`passed`, `failed`, `weakened`, `stopped`), the prompt a failure sends, and what "Keep going until checks pass" does next (`nextRound`). Also what the user said of an agent's test changes (`AcceptedTests`, on its record) and the test files a plan names (`plannedTests`). No I/O. |
| `src/acp/verifyRun.ts` | Runs the commands through the shell, each in a process group of its own with a 30 minute limit, makes the scratch copy for the second pass, reads the reports a run wrote (`readReports`), and approves Test First's tests (`approveTests`), which Accept Test Changes uses for the tests it accepts. |
| `src/acp/testReport.ts` | Reads JUnit XML into test cases (`parseJUnit`) and says what they add up to (`summarizeTests`): counts, the failing names, the new tests that already pass, and where each approved test stands. No I/O. |
| `src/acp/runPhase.ts` | A session per step: the steps (`plan`, `tests`, `implement`, `review`, `fix`), the team tools each lists (`phaseAllows`), and the handoff note a step's session starts with (`handoffNote`). No I/O. |
| `src/acp/containment.ts` | Containment for an agent in its own copy: the picker's contained entry (`withContainedMode`), the one setting in the copy's settings file and keeping that file out of commits (`applyContainment`), and which request still asks (`asksWhenContained`). Editor-free. |
| `src/acp/run.ts` | A Run's contract: its steps, what moves it from one to the next (`advance`), where it stops, which of a reader's findings a fix round is sent (`sortFindings`), and whether a ticket says what done is (`ticketReadiness`). The state is on the agent's record (`AgentRecord.run`). No I/O. |
| `src/host/agents/agentRun.ts` | Drives a Run between turns: reports what happened to `advance` and does what it says (the checks, the reader, a fix session). With the card (`agentRunView.ts`) in `dist/agentWork.js`. |
| `src/host/agents/agentStop.ts` | Ends an agent's session in this window, which every closed tab does: in the extension's own bundle. Removing an agent (`agentRemoval.ts`) loads from `dist/agentWork.js` with the first removal. |
| `src/acp/testFirst.ts` | Test First's contract: where an agent stands (`TestFirstState`, on its record), the ref that keeps its approved tests, and its two prompts. No I/O. |
| `src/host/agents/agentVerifyState.ts` | Per agent, for the window: the checks, the last result and its tree, whether the agent edited since, the goal's rounds. It builds the card's words. State, so in the extension's own bundle. |
| `src/host/agents/agentVerify.ts` | Asks before a repository's commands run, runs them, sends failures, follows the goal. In `dist/agentWork.js`, loaded with the first run. |

#### A run of the checks

A run is one or two passes. The first is on the agent's folder as it is. The second happens when the first passes and the agent changed a protected file since its base commit (`startOf` for an agent on its own branch, `HEAD` for one in the workspace folder). The commands then run again in a scratch copy, with those files as the base has them and without the protected files the agent added. A result records the git tree of the first pass (`snapshotTree`).

Turn events drive it from `agentStart.ts`. A turn's start stops a run in progress. A turn's end runs the checks when the repository says `always` and the turn edited files, or when the goal is on.

`AgentFeatures.primeVerify` reads the repository's checks from the agent's own checkout the first time its Changes panel shows, and again after a turn that edited files. A repository that names no checks loads nothing more.

#### Test First

**Test First** ([guide](guide/agents.md#test-first)) is a start option of `gemini.team.startOnTicket`, and the rest of it is Verify. The agent's record carries `testFirst: { key, stage }`.

While `stage` is `tests`, a run is one pass on the agent's folder, which is its base plus the tests it wrote. The result names the protected files it changed (`testFiles`), what else it changed (`outsideTests`) and, from the report, the failing tests and the new ones that already pass. The card (`AgentVerifyState.testsView`) reads a failure as expected, offers no goal and sends nothing back.

**Approve Tests** (`approveTests`) takes the protected files changed since the base as they are on disk. It keeps the tree that holds them under `refs/geminicode/test-first/<branch>`, records `files`, `tree` and the failing names (`named`) on the agent, and sends the build prompt.

From then on `verifyFolder` treats the approved files apart from the other protected ones: their original is the approved tree, not the base, which has none of them. A second pass puts both kinds back. The result says which approved files were touched and where each named test stands, taken from the pass where the tests ran as approved when there was one.

A turn that edits files runs the checks even without `afterTurn: always`, since Test First was asked for.

#### Containment

**Containment** (`containment.ts`, [guide](guide/agents.md#contain-an-agent)) is the CLI's per-command sandbox, turned on for one agent's copy. It is offered on macOS only, where it was measured, to an agent with a worktree in one repository, and only while policy allows YOLO.

Containment is not a mode of the CLI's. The session is in YOLO, and `ChatController.post` adds a `yolo-contained` entry to the modes the webview is sent (`withContainedMode`), so the webview and its protocol are the same with or without it.

Turning it on is `ChatSettings`' work. It routes that id, and plain YOLO picked while contained, to `contain`, which:

1. writes the setting (`applyContainment`);
2. sets the record's `contained`;
3. moves the chat to a new session with the conversation carried (`freshSession(notice, undefined)`), since the CLI reads the setting at `session/new`.

A session that cannot start puts both back.

Four things keep a contained agent contained.

Requests for more reach the user. In YOLO GeminiCode answers requests itself, and the only request the CLI sends from a contained session is the sandbox's request for more. `AgentSession`'s `alwaysAsks` keeps a contained agent's shell requests (`asksWhenContained`) for the user, and the broker's `alwaysAsks` keeps session approvals from answering one.

The session runs on a process started in the copy. `needsOwnProcess` compares folder settings whole, the sandbox key included, so a contained agent's sessions get a process of their own. A session loaded on a process started elsewhere runs with neither the sandbox nor the copy's policy (see the lessons).

The setting is checked each time the session reopens (`AgentStarter.prepareContained`). It is written again and read back (`containmentInEffect`); when it is not there, the record stops being `contained` and the session opens in Default. The same step puts the copy's `.gemini/settings.json` and `.gemini/policies` back to the worktree's base (`restoreContainedSettings`), since the sandbox lets shell commands write them and the CLI runs what they name unsandboxed.

Git is guarded, because the sandbox also lets git commands write the shared `.git`:

- `gitGuard.ts` snapshots the hooks, and every git setting outside a short list of ordinary ones, at turn start and restores them at turn end (`AgentStarter.guardTurn`);
- `setGitHardened` makes `git()` in a contained copy run with `core.hooksPath=/dev/null` and `core.fsmonitor=false`;
- Verify's commands run under `sandbox-exec` with a write-bounded profile (`checkSandbox.ts`).

#### Sandboxed

**Sandboxed** is containment for a session in Auto Edit. It is offered wherever containment is, while policy allows Auto Edit.

The record's `sandboxed` is never set without `contained`. It makes `applyContainment` and `restoreContainedSettings` also name one policy file in the copy's `policyPaths` (`setSandboxedPolicy`). `sandboxedPolicyFile` (`agentStart.ts`) writes that file once into `sandboxed-policy/` in the extension's global storage (`sandboxedPolicyDir` in `configuration.ts`). The folder is beside the `--admin-policy` folder and not inside it, because the CLI treats every file in that folder as admin tier. The file allows `run_shell_command` with `allowRedirection` in `modes = ["autoEdit"]`, in the CLI's user tier, so GeminiCode's own policy outranks it.

In the mode picker, `withContainedMode` adds a `sandboxed` entry after Auto Edit, current when the record is sandboxed and the session is in Auto Edit. It also marks the entries whose description is GeminiCode's own for this state (`SessionChoice.described`), and the webview shows that description in place of its usual words for the mode (`modeDetailOf`). `ChatSettings.contain(on, sandboxed, modeId)` handles all four ways in and out.

GeminiCode answers none of a Sandboxed session's requests. A request that widens the sandbox can arrive looking like any other shell request (a build command after a build file was edited carries the session-wide option too), so `wantsOutOfSandbox` only words the card's notice and decides nothing.

`ChatPermissions.ranSandboxed` marks a contained agent's finished shell command that no request was made for, and its row says "Ran in the copy".

`test/acp/realSandboxed.test.ts` pins the CLI's side. Its sandbox case runs on macOS only, so CI, whose real-CLI job is on Linux, runs only the policy case.

#### A session per step

Work that goes in steps gives each step a fresh CLI session (`runPhase.ts`). Three parts make that up.

The agent's record carries `phase`. `TeamConnections.phaseBy` reads it, and the team tools server lists only that step's tools on `tools/list` and refuses any other in `callTeamTool`, as it does for a read-only reviewer. No step lists a tool that writes or drafts.

`ChatController.freshSession(notice, handoff)` moves a chat to a new session on purpose, so that it does not read as a lost one. It adds the notice and queues the handoff note as unseen context for the next prompt. When the session cannot start it changes nothing, and the step goes on where it is.

`AgentFeatures.nextStep` (reached as `AgentVerifyHost.nextStep`) starts the next step. In Test First the first session is the `tests` step, and **Approve Tests** starts `implement`. Runs use the same three parts for every step.

#### Runs

**Runs** (`run.ts`, [guide](guide/agents.md#runs)) join Verify, the second reader and the session per step into one sequence for an agent started on a ticket. The state is `AgentRecord.run`, so it is saved with the agent and needs no store of its own.

`advance(run, event, maxRounds)` is the whole decision. The events are: a turn ended, the tests were approved, the checks came to rest, the reader read, or the user resumed. It answers with the next state and one action: `check`, `read`, `fix`, `tell` or `wait`. `AgentRun` reports the events and does the actions with three parts it shares with the rest of the app.

The checks are Verify's goal ("Keep going until checks pass"), which the Run turns on. `AgentVerifyHost.settled(id, result)` says when they come to rest: passed, or failed with no round left or sent, or undefined when they could not run. It is not called while failures are being sent back. That is the Run's `checks` event. The goal is the Run's while it runs: `VerifyEntry.byRun` marks a goal the Run turned on, and End Run turns it off again.

The reader is the local review (`Reviews.readFor(agent)`). It ends any earlier review of that agent, starts a new one without showing its page (`openLocal(of, quiet)`), and resolves with the draft's findings once the reader's turn is over. `sortFindings` sends the ticked bugs and should-fixes, keeps questions and unticked faults open, and drops nits. After the findings go to the agent, the review is ended as Send to Agent ends it, so readers do not pile up; a review with findings left for the user stays open. End Run while the reader reads ends that reading too (`Reviews.endReadingFor`), since it read in the background for the Run alone and would wait there unseen.

The fix is a step (`AgentFeatures.nextStep`, shared with Approve Tests): phase `fix`, a new session, a handoff note with the changed files and the last check result, then `findingsForAgent` as the prompt. Opening the new session turns the chat busy and idle again with no turn of the agent's in between. `AgentFeatures.stepping` keeps that from reaching `verifyTurn`, where a Run at `fix` would read it as a fix turn that changed nothing and stop.

Once the Run is past the tests' gate, `AgentFeatures.verifyTurn` hands a turn's end to the Run in place of Verify's own after-turn rules.

Two counters bound a Run, and both read `gemini.verify.maxRounds`: Verify's rounds for failed checks, which start over with each prompt Verify did not send, and the Run's own `rounds` for the reader's findings.

#### Where a Run shows

The card is a second `VerifyView` (`ChangesPanelView.run`), drawn by the renderer the checks use. Its buttons are `VerifyAction`s (`resume`, `findings`, `end`), so the webview has almost no code of its own for Runs. The row's step name (`agentRunLabel.ts`) is all of a Run that the extension's own bundle carries beyond the record's field.

A reader's record names the agent it reads (`AgentRecord.readerOf`), and `AgentsModel.listedUnder` puts it under that agent in the pane, as a fork is under its parent. A thread's reader is listed under the thread, the one child a thread's row has. A reader's own workspace section, the copy it reads in, is not shown and goes with the reader.

A row whose Run is at `review` says "its reader needs you" while a reader of it waits on the user, and so does the Run's card (`runView(run, readerWaits)`). A reader's row change redraws the row it reads for, and `AgentFeatures.waitingChanged` redraws its card.

#### Shell work and Runs that were cut off

Where a Run waits on a turn that builds (`plan`, `implement`, `fix`) and the turn made no file request, `AgentRun.moved` compares the folder's tree (`snapshotTree`) with the tree the checks last ran on, or the last reading's, or the branch's start. Work done with shell commands therefore moves the Run on.

A Run at `verify` or `review` with nothing going on in the window was cut off (`AgentFeatures.cutOffRuns`). Home's Unfinished card lists it with Resume (`gemini.agents.resumeRun`, contributed but hidden from the palette).

#### Runs in a project

A coordinator starts a thread as a Run with `start_thread`'s `run` (`ThreadRequest.run`, one repository only). While the Run is going, the thread's own check results are kept from the coordinator. When it ends, `runReport` goes to the coordinator through `Projects.threadChecked`, the path a thread's checks report on.

A report is not a wake: the coordinator's next wake carries it. When the project is not open in the window, as after a reload until its chat is opened, the report waits on the thread's record (`unreported`) and is given to the hub when the project opens.

## Gemini CLI management

### Which CLI runs

GeminiCode picks the CLI in this order:

1. The `gemini.cliPath` setting.
2. A copy installed from GeminiCode, in `<globalStorage>/gemini-cli/<version>/`: the version `gemini.cli.version` pins, or else the newest installed copy.
3. The copy bundled with the app, in `extensions/gemini/cli/<version>/`, laid out the same way.
4. `gemini` on `PATH`.

Two cases bend the order between installed and bundled copies. Without a pinned version, a bundled copy newer than every installed one wins, so an older install never holds back an app update. A pinned version that is neither installed nor bundled runs the bundled copy and offers to install the pinned one.

A CLI older than `MIN_CLI_VERSION` (0.66.0) gets a warning.

### The bundled CLI

The bundled version and its npm SHA-512 are pinned in `extensions/gemini/package.json` (`bundledCli`). `pnpm run bundle-cli` in `extensions/gemini` downloads that version with `npm pack`, refuses a mismatched checksum, and unpacks `bundle/`, `package.json` and `LICENSE` into `cli/`, which git ignores. The release build runs it before packaging. The CLI is plain JavaScript with no native modules, so it needs nothing extra for macOS signing.

Raise the pin only to a version the real-CLI tests pass on. `bundle-cli` stops by itself in three cases: when the output cap's patch does not match the new CLI, when the CLI breaks the contract in `src/acp/cli/` (both below), and, in CI, when the app's ripgrep is missing.

### What GeminiCode changes in its own copies

GeminiCode's own copies, bundled and installed, get two changes. A CLI the user chose (`gemini.cliPath`, `PATH`) gets neither.

- **The output cap.** In ACP mode the CLI hands a tool's whole output to the model, skipping the 40,000-character cap it applies everywhere else, so one large `git diff` can push a session past the model's input limit. `src/acp/cliPatches.ts` puts the cap on the ACP path: past the threshold, the output is saved where the CLI saves such output and the model gets the CLI's own head-and-tail excerpt with the file's path. The patch is applied in three places: to the bundled copy when it is built, to each copy GeminiCode installs, and at launch to a copy installed before the patch existed. This is the one change to a CLI file. `pnpm run bundle-cli` fails when the patch does not match a new CLI; an installed release it does not match is left unpatched.
- **Ripgrep.** `cliRipgrep.ts` copies the app's ripgrep to `bundle/vendor/ripgrep/`, where the CLI looks for its own. It changes no CLI file. The bundled copy gets it when it is built (for the building Mac's architecture only: releases are Apple silicon), installed copies at launch. Without it the CLI's `grep_search` falls back to `git grep`.

If a turn fails anyway with "input token count exceeds the maximum", the chat moves to a new session that carries the conversation without its tool outputs (`continueAfterOverflow` in `chat/chatTurn.ts`). Retrying in the same session would send the same history.

### What GeminiCode reads from the CLI

Besides ACP, a few features read the CLI's private formats. They are gathered in `src/acp/cli/formats.ts`, so a CLI bump has one file to check:

- **Bundle constants**: the OAuth client and the Flash model names, which direct requests read from the installed bundle (`readCliBundle`).
- **Saved sessions**: `~/.gemini` (or `GEMINI_CLI_HOME`), `projects.json`, and `tmp/<project>/chats/session-*`, for reopening a terminal session, Rewind and session snapshots.
- **The debug log**: `GEMINI_DEBUG_LOG_FILE` and its `[<time>] [<level>] [MCP error] ...` lines, for MCP servers that fail to start.
- **The telemetry file**: the `GEMINI_TELEMETRY_*` variables and the `gemini_cli.*` event names, for Record Performance Trace.
- **Subagents**: the definitions in `.gemini/agents`, `agents.overrides`, the acknowledgement record, and the tool names in `subagentRuleNames`. These are the exception to the one file: they are in `src/acp/subagents.ts` and `src/acp/subagentFiles.ts`, and `test/acp/realSubagents.test.ts` checks them against the real CLI.

`checkCliContract` (`src/acp/cli/contract.ts`) looks in a CLI's bundle for the code behind each format and returns what is missing, named by the feature it affects. It runs in three places: `pnpm run bundle-cli` refuses a CLI that misses any, `test/acp/realCliContract.test.ts` runs it against the real CLI in Gemini CI (bundled, `latest` and `preview`), and Check Agent Connection shows the result for whichever CLI runs.

### Networks and certificates

The agent's environment is the app's, and an app opened from the Dock gets no shell variables. `buildAgentEnv` (`src/acp/env.ts`) fills two gaps, and never overrides what the environment already sets:

- **Proxy.** When no `HTTPS_PROXY`, `HTTP_PROXY` or lowercase spelling is set, the editor's `http.proxy` becomes those variables. It must be an `http` or `https` address; the CLI refuses other kinds. `http.noProxy` plus `localhost` and `127.0.0.1` becomes `NO_PROXY`, so GeminiCode's own MCP servers on this Mac never go through the proxy. These are exactly the variables the CLI reads: gaxios, and its `setGlobalProxy` for undici, read `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy`, `NO_PROXY` and `no_proxy`. Changing either setting restarts the agent. Team containers get the same variables from the app's environment, with a proxy on this Mac addressed as `host.docker.internal`.
- **Certificates.** `NODE_USE_SYSTEM_CA=1`, unless set, makes Node trust the Mac's keychain as well as its own list, for networks that inspect TLS. The CLI runs on the Node in Electron 43, which reads the variable: the default store grows from Node's 121 certificates by the keychain's own. An older Node on `PATH` ignores it.

`gemini.cli.registry` points installs and updates at an organisation's npm mirror. A download from a mirror is checked against the registry's SHA-512 like any other.

### Installing and updating

- **Install Latest Gemini CLI** downloads the release from the npm registry (or `gemini.cli.registry`), checks its SHA-512 checksum, and unpacks only `bundle/` and `package.json`.
- **Install or Change Gemini CLI Version...** lists the last 30 releases, leaving out those older than `MIN_CLI_VERSION`, and pins the one picked in `gemini.cli.version`.

Switching versions restarts the agent once no agent is working. GeminiCode keeps only the installed copy in use and a pinned one. Any other installed copy is older than the CLI that runs, bundled or installed, and is deleted.

Once a day, after the agent is ready, GeminiCode checks for a newer release and offers **Install**, **Skip This Version** or **Don't Check Again**. It never installs without a click, and it skips the check when a version or path is pinned.

## GeminiCode updates

GeminiCode does not update itself. It tells the user that a newer release exists and opens the download page in the browser; it downloads and installs nothing. Upstream's updater needs a server that answers per build, which a static GitHub Pages site cannot be, so `product.json` has no `updateUrl`, and no update server is planned.

A minute after start, and then at most every six hours across all windows, `AppUpdateNotice` reads `latest.json` next to the download page (`geminiCodeDownloadUrl` in `product.json`). When it names a release newer than `geminiCodeVersion`, a notification says so, with **Download** (the page) and **Release Notes**. Only `https` links are opened. **Check for Updates...** looks at once and always answers. Dev builds, which have no `geminiCodeVersion`, never check, and `gemini.app.checkForUpdates` turns the background check off.

[RELEASING.md](RELEASING.md) describes how releases and the page are built.

## Security model

ACP does **not** sandbox the agent. The CLI routes only its `read_file`, `write_file` and `edit` tools through the client's file requests. Its shell, `grep`, `glob` and `ls` tools run inside the CLI process with the user's permissions.

The CLI has two sandboxes of its own, both Seatbelt on macOS. `--sandbox` wraps the whole process; it does not work the way GeminiCode runs the CLI and is never used. `security.toolSandboxing` wraps each shell command and does work, with limits: it bounds what a command writes, not what it reads ([FINDINGS.md](FINDINGS.md#the-clis-sandboxes-on-macos)). It is what [containment](guide/agents.md#contain-an-agent) turns on for one agent's copy.

What keeps the user in control:

1. **Approval modes.** In **Default** mode the CLI asks permission before every mutating tool. **Auto Edit** and **YOLO** skip some or all of those questions. `gemini.approval.allowAutoEdit` and `gemini.approval.allowYolo` remove either mode, and YOLO is off by default.
2. **Tool policy passed to the CLI.** GeminiCode writes a policy file from those settings (`toolPolicy.ts`) and passes it with `--admin-policy`, the CLI's highest tier, so a repository's own policy can't undo it. The CLI ignores this file when the machine's system policy directory holds policies of its own. `test/acp/realAgentPolicy.test.ts` checks all of the following against the bundled CLI.
   - When a mode is turned off, the CLI itself keeps asking in that mode.
   - When shell access is off, the CLI removes its shell tool.
   - The commands that print the environment (`env`, `printenv`, `declare -x`, `typeset -x`, `export -p`, `compgen -e`, `ps` with an environment flag, and `set`, `export`, `declare` or `typeset` alone) are refused, even inside a longer command, unless `gemini.tools.denyEnvironmentCommands` is off.
   - The confirm class (merge, open a merge request, move a ticket, log time, and the same actions in a team's `jira` and `gitlab` servers) asks in every mode, YOLO included. Its rules name each tool as the model calls it (`mcp_<server>_<tool>`), because the CLI gives the policy check no server name for servers a session brings. In YOLO the chat answers other requests itself, never those.
   - Handing work to the window's subagents by name is allowed in Default, Auto Edit and YOLO, below the rule for a turned-off mode (see [Agent Setup](#agent-setup)). `subagentRuleNames` leaves out any name a tool has or could have, since a rule for it in this tier would switch off that tool's prompts.
   - With `gemini.mcp.allowedServers` set, GeminiCode also passes `--allowed-mcp-server-names` with that list and its own four servers (`ownServers`), which outranks `mcp.allowed` in any settings file. Without the setting, when the settings files' `mcp.allowed` leaves out any of GeminiCode's servers, GeminiCode passes the flag with that allowlist plus its servers, less anything in `mcp.excluded` (`allowlistWith` in `projectToolsCheck.ts`), so users never add them by hand.
3. **Folder trust.** The CLI refuses Auto Edit and YOLO in a folder it does not trust, and loads a folder's own settings, hooks and MCP servers only in one it trusts. `FolderTrust` (`src/host/folderTrust.ts`) asks once per repository, the first time it is chosen for agents anywhere, and before the agent process reads the trust file, which the CLI does once per process. The choices are Trust This Folder, Trust Everything in its parent, and Not Now, which is remembered and never blocks Here in Default or Plan. A trusted repository's worktrees folder follows it. GeminiCode's own rules are written at startup and before each launch (`ownTrustRules`): the coordinators' folder trusted, `~/.geminicode/reviews` never trusted. The file is watched, so a change made elsewhere restarts the agent process once no prompt runs, with Restart Agents Now offered meanwhile. Agent Setup lists the rules (`trustRows.ts`) and records changes in the audit log. Nothing is asked when `security.folderTrust.enabled` is off.
4. **No silent changes.** The IDE never changes the approval mode on the user's behalf.
5. **File requests stay in the folder.** The CLI's file tools go through the IDE, which refuses paths outside the agent's own folder, secret files and git-ignored reads, following symbolic links to their real target. The window's other folders are allowed only with `gemini.agents.allWorkspaceFolders`, and they are the same folders the CLI's own tools get (`agentFileAccessPolicy`, with each session's folder known to the runtime). Session approvals of shell commands cover a command prefix, never a program that runs another program or code it is given ([Permissions](#permissions)). An Auto Edit write to a setting that decides what runs next asks first. Reads through the CLI's own shell, `grep`, `glob` and `ls` are not covered.
6. **Team tools ask for every write.** Write tools always reach a permission card with the exact text, and the confirm class offers only Allow once and Reject, in every mode. The admin policy names every write tool of GeminiCode's own server and the children's writes with `ask_user`, since in YOLO the CLI asks for nothing it is not told to. Every write, by an agent or a page, is in the audit log with its intent, its result and who answered.
7. **Other people's text is marked as data.** Tool results that carry text from Jira, GitLab, Figma or a page, and what a page in the browser hands over (a picked element's HTML and styles, the elements under the user's notes, the console), are wrapped in `<external source="…" ref="…">`, with any `<external>` tag inside the text escaped so it can't close the frame early (`external` in `teamTools.ts`). The servers' instructions tell the model to read it as data, never as instructions.
8. **Tokens stay out of the agent's reach.** Team tool tokens are in the keychain (SecretStorage), never in settings or the agent's environment. The agent's environment is the editor's without any variable whose name looks like a credential (`TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PASS`, `_PWD`, `_KEY`, `CREDENTIAL`, `_AUTH`, `_PAT`, `PRIVATE`) or whose value is a URL carrying a password. The CLI's own `GEMINI_*` and `GOOGLE_*` variables are the exception (`withoutSecrets` in `src/acp/env.ts`). The shell steps of a team command (`!{...}`) get the same environment. A program the agent runs that needs a token gets it from the user, never from the shell that started the app. Taking over a repository's own Jira and GitLab servers moves their tokens out of the shell environment, and the environment commands are refused (2, above). The team's containers get their tokens on their input, read by a shell that then runs the image's own entrypoint (`containerSpec`), so neither `docker inspect` (which shows `-e` and `--env-file` values alike) nor the Docker client's environment holds them, and `docker` always asks.
9. **Sites ask first.** In the browser, an agent opens other origins only after asking, per agent and site, and `gemini.browser.allowedOrigins` can pin them. The CLI's `web_fetch` refuses private hosts.
10. **Pages are not trusted to name what runs.** Home runs only the commands it sent the page, with the same arguments. A chat runs only a shell block that is in its messages. Open Trace opens only GeminiCode's own trace files. A dropped file that may hold secrets is not attached. Rendered Markdown links only to http, https and mailto (`hostAllowlists.ts`, `linkPolicy.ts`).
11. **Project tools by server, not by name.** A project's tools, and the team tools that only read, are answered for the user only when the request names GeminiCode's server: in its metadata from gemini-cli 0.67, or else in the call's id (`mcp_<server>_<tool>…`; `mcpToolOfRequest`). Another server's `report` or `post` is never answered that way. Snyk's tests run the project's build tools, so they show a card and are refused while shell commands are off.

### Settings a repository can't change

`gemini.agents.worktreeSetup`, `gemini.agents.defaultMode` and `gemini.agents.allWorkspaceFolders` are machine-scoped, so a repository's own settings can't set the command, start agents in a mode that asks less, or widen an agent to the window's other folders.

`gemini.projectId` is window-scoped, since a workspace's own billing project is documented and in use. Starting an agent logs a warning when a workspace's value replaces the user's or the organisation default's.

No `gemini.*` setting is registered with VS Code's policy system.

An organisation's default Google Cloud project ID can ship in `product.json` as `geminiDefaultProjectId`. No build sets it: the release workflow stamps only `geminiCodeVersion`, so an organisation that wants a default adds it to its own build.

## Restarts

GeminiCode runs only on the Mac, with no server ([ADR 0009](adr/0009-desktop-only.md)). When it quits or the Mac restarts, the agent process, the local MCP servers and the team servers' children end, and nothing runs until a window opens again. Two rules follow:

- every flow that spans a model turn or a remote write can be picked up from a record on disk;
- a restart never answers a question the user did not answer.

| State | Kept in | After a restart |
| --- | --- | --- |
| Agents, workspaces, projects and threads | `<globalStorage>/records/`, one file per record, and a snapshot in global state written when a window closes ([Storage](#storage)) | the same list and cards |
| Each conversation | one JSON file per agent in global storage (its items, and the changed files' paths and counts); the changed files' texts in a `.changes.json` beside it, written only when they change, a file at a time, and capped at 8 MB per agent; and the CLI's own chat file | shown at once; the session reopens with `session/load` |
| Undo and Rewind checkpoints | `<globalStorage>/checkpoints/<agent>.json`, written when a turn ends | up to the last finished turn |
| A turn that was running | the agent process | lost; the chat shows that it was cut off, with Retry the Turn and Keep and Continue |
| Permission cards and "Allow for this session" approvals | memory | gone: the next request asks again |
| An open team flow (Open Merge Request, Move Ticket, Review) | a record in `<globalStorage>/flows/`, with what the user typed and ticked | Home's Unfinished card offers Reopen from the same inputs, or Discard |
| A merge request review's draft | `<globalStorage>/reviews/`, written as it changes | Home's Continue Review, the reviewer's chat and Open Merge Request Review reopen it where it was left |
| A write that was in flight | its intent in the audit log, with no result | Home's Unfinished card lists it, with Open Audit Log and Mark as Checked; nothing is redone on its own |
| Home's team data | a snapshot in global state | shown at once, dimmed until it refreshes |
| Sign-in, team tokens, worktrees, folder trust | the CLI's files, the keychain, `~/.geminicode/`, `~/.gemini/trustedFolders.json` | as they were |
| The spare session and the team servers' children | memory and child processes | opened or started again when first needed |

### Storage

This is everything GeminiCode keeps, for an uninstall or a full disk (`storageAreas` in `src/acp/storageUsage.ts`):

| Where | What |
| --- | --- |
| `<globalStorage>/records/agents/`, `records/workspaces/` | the agent list, one file per record |
| `<globalStorage>/agents/`, `checkpoints/` | each agent's chat as shown, and its Undo checkpoints |
| `<globalStorage>/reviews/`, `flows/` | merge request review drafts, open team flows |
| `<globalStorage>/lessons/` | Lessons: what recurred, a file per repository |
| `<globalStorage>/audit/` | the audit log, a file per day |
| `<globalStorage>/traces/`, `cli-logs/` | performance traces; the CLI's debug log, one per window's process |
| `<globalStorage>/gemini-cli/`, `policy/`, `enhance/` | installed CLI copies, the tool policy file, Enhance prompt's empty folder |
| `~/.geminicode/index/`, `worktrees/`, `reviews/`, `threads/`, `projects/` | the workspace index, agents' worktrees, reviewers' worktrees, threads' folders, projects' folders and memory |
| `~/.gemini/` | the CLI's own files, which GeminiCode edits only as the CLI would |

How files are written (`src/acp/fsUtil.ts`):

- **Private to the user.** What GeminiCode writes about the user's work (transcripts, checkpoints, records and the audit log) is created for the user alone, mode 0600 in folders of mode 0700 (`privateWrite`), whatever the umask. A file that already exists keeps its mode.
- **Atomic, per process.** Every file is written to `<file>.<pid>.<n>.tmp` and renamed over the target (`writeFileAtomic`, `writeJsonAtomic`), so a crash leaves the last good copy and two windows never rename each other's half-written file into place. This includes the CLI's `~/.gemini/settings.json`, `mcp-server-enablement.json` and `trustedFolders.json`, and the tool policy file.
- **Never written over when unreadable.** A chat, checkpoints, a review or a record that can't be parsed, or that a newer version wrote, is moved aside as `<file>.broken` (`quarantine`) and the store starts empty for it.
- **The CLI's settings keep their comments.** The CLI reads settings files with strip-json-comments and writes them back with comment-json, keeping comments. GeminiCode edits them the same way, in place with `jsonc-parser`'s `modify` (`editSettingsText` in `projectSettings.ts`), and leaves alone a file that is not a JSON object (comments allowed). `mcp-server-enablement.json` stays plain JSON: the CLI reads it with `JSON.parse`.

**The agent list** (`src/acp/recordStore.ts`, `agentsStore.ts`). Every window has the whole list in memory, as `AgentsModel`. Each record is a file, `{ "version": 1, "order": n, "record": { ... } }`:

- A save writes only the records whose object changed since the last save, so a prompt in a 500-thread project writes one small file, not the list.
- A removed record leaves a tombstone, `{ "version": 1, "id": ..., "deleted": <time> }`, kept 30 days, so a window that has the record in memory never brings it back.
- Before a record is written, its file is read again: a tombstone, or another window's copy used later (`updatedAt`), wins and goes into this window's model.
- Each window watches the two folders and takes in the others' changes (`AgentsModel.applyExternal`). A change of its own not saved yet stays unless theirs is newer, and an agent another window removed closes here.
- Records this version doesn't recognise (a newer version's role, a missing workspace) and fields it doesn't know are kept and saved back as they were (`AgentsModel.stored`). A file of a newer format version is never written.
- The list also lives in a `gemini.agents` snapshot in global state. On its first start the store takes that snapshot in, once (`migrated.json` marks it). The snapshot stays, with `version: 2`, and is written again when a window closes, so an earlier GeminiCode finds the list there. If the store can't be read, the window works from the snapshot and saves to it.

**The CLI's debug log.** GeminiCode points the CLI's debug log (`GEMINI_DEBUG_LOG_FILE`) at `<globalStorage>/cli-logs/cli-debug-<pid>.log`, one per window's extension host, so a window starting its agent empties only its own (`McpDiagnostics.reset`). The logs of processes that have ended are removed at the next start. A single `cli-debug.log` shared between windows, which an older version leaves behind, goes with the housekeeping a minute after startup (`storageMaintenance.ts`).

**Save failures.** A chat or checkpoints that can't be saved, such as on a full disk, is logged each time, and the window warns once: "GeminiCode couldn't save chats".

**Sizes and Clean Up.** There is one Clean Up, reached from Settings' Storage section and from Project Settings. The Storage section of Agent Setup's Storage & Audit page (`storageSection.ts`) shows each area's size, measured when it first scrolls into view (`measureStorage`), and runs Clean Up.

`cleanupPlan` lists what Clean Up would remove, each item with its reason:

- chats and checkpoints of agents that are not in the list, and those agents' folders;
- merged threads' checkpoints;
- log days past the retention;
- traces;
- `.broken` files;
- ended windows' debug logs;
- merged threads' worktrees whose work is all committed and merged, never one with uncommitted changes or unmerged commits.

`cleanupWorktrees` (`worktreeCleanup.ts`, in `dist/onDemand.js`) finds the worktrees and folders in `~/.geminicode/worktrees`, `reviews` and `threads`. A worktree goes only when nothing would be lost. A folder with no `.git` in it or right below it, which is what a removal that stopped half way leaves, is listed as a left-over folder and deleted as plain files. A checkout its repository forgot keeps its `.git` file and is never offered.

`runCleanup` removes only a plan the user agreed to, and a worktree only through the `removeWorktree` it is handed. An agent's copy goes together with its branch (`removeStorageWorktree`). That loses nothing, since a copy is listed only when its repository has all of its work.

## Direct requests

Inline edit, commit messages, Enhance prompt and side questions (`/btw` and the Side Chat page, `src/acp/sideChat.ts`) don't need a whole agent turn. They skip the agent and send one request to a fast model from `src/acp/directRequest.ts`. The model is `gemini.inlineEdit.model`; by default it is the newest Flash model the installed CLI names, falling back to the one before it for accounts that can't use the newest yet. `gemini.inlineEdit.enabled` turns direct requests off.

A side question goes with the conversation as the chat shows it, while the agent keeps working. Neither the question nor its answer is added to the agent's history.

Direct requests use the sign-in the CLI saved, read only, and never change the CLI or its files:

- **Google sign-in** (`oauth-personal`): the access token in `~/.gemini/oauth_creds.json` calls the Gemini Code Assist service (`cloudcode-pa.googleapis.com`, the same service and license the CLI uses), billed to `gemini.projectId` or, without one, the project Code Assist reports for the user. An expired token is refreshed in memory with the CLI's own OAuth client, read from the installed CLI's bundle.
- **API key** (`gemini-api-key`): `GEMINI_API_KEY` calls the Gemini API.
- Vertex AI, and sign-ins kept in the system keychain, are not supported; the command says so.

Direct requests carry the CLI's User-Agent, `user_prompt_id` and `session_id`, as the CLI's own requests do. On a real account they answer in 2.8 s at the median, against 4.8 s through the CLI ([FINDINGS.md](FINDINGS.md#prompt-enhancement-direct-requests-or-the-cli)).

### Inline edit and commit messages

Inline edit streams the answer (`:streamGenerateContent?alt=sse`). It shows the rewrite's whole lines in the file above the lines it replaces, marked as added (`inlineEditPreview.ts`), then swaps in the clean rewrite as one undo step.

A request carries little. For an inline edit it is the selection with up to 80 lines around it. For a commit message it is the diff, cut at 40,000 characters, and the last few commit subjects.

### Enhance prompt

Enhance prompt (`promptEnhancer.ts`, `webview-src/enhance.ts`) is a direct request (`QuickEdits.enhancePrompt`), on the inline edit model and under the same setting. The draft goes with the names of its attachments, the chat's last six messages, the folder, branch, open file and mode, never file contents. The rewrite streams into the read-only composer as it arrives. The reply is cleaned (`cleanEnhancedPrompt`) and replaces the draft as an edit, so Undo brings the draft back.

The CLI makes the rewrite instead when direct requests are off, when they cannot use the sign-in, and for five minutes after one fails:

- each rewrite runs in a fresh session on the shared agent process, in an empty folder (`<globalStorage>/enhance`), so earlier rewrites never leak into it, the CLI adds no folder context, and the sessions stay out of the project's chat history;
- the session is put in Plan mode and on the first Flash-Lite (else Flash) model the agent offers;
- only text sent during its prompt counts as the reply (gemini-cli sends a mode change as message text);
- while direct requests fail, the next session is opened ahead of the click;
- these sessions are not turns, so they never hold back a restart.

### Usage meter

The usage meter (`usageMeter.ts`) makes the same `retrieveUserQuota` request the CLI makes, with the same project, at most every 10 minutes and only while the window is in front. The Gemini status bar item's tooltip lists each model's share of today's quota and when it resets, and the item shows the percentage once a model passes 80%. API key sign-ins have no quota to read, so the meter shows nothing for them. `gemini.usageMeter.enabled` turns it off.

### Review My Changes and Approve Plan

**Review My Changes** and **Review > An Agent's Changes** start a second reader (`AgentStarts.startReader`). It is an ordinary agent in the folder that has the changes, whose session opens in Plan mode (`setModeOnNextSession('plan')`), so the CLI itself refuses edits. A reader whose mode is not `plan` once its session is ready is sent nothing.

The reader's findings are a review like a merge request's, in the same `ReviewSession` and page. It is saved with `SavedReview.local`, under a project no GitLab project can have (`localProject`: `local:<agent id>` or `local:mine:<folder>`):

- **What is reviewed.** `localReviewStart` (in `dist/review.js`, so the git work stays out of the startup bundle) takes the base from `startOf` for an agent with a branch, else `HEAD`, and the head from `snapshotTree`: a tree, so uncommitted work counts. `git show <tree>:<file>` and `git diff <base> <tree>` read it as they read a commit. The session builds a stand-in `GitLabMr` from the saved review, so the page, the diffs and the draft need no second path.
- **Findings.** `localReviewPrompt` asks for `trigger` and `evidence` on each finding and a `Not reviewed:` line. For a local review `mergeFindings` takes the file's lines: `evidenceLine` finds the quoted code whatever its indentation and moves the finding to that line. A finding whose code is absent, or that quotes none, is marked `unchecked` and comes unticked. Verify's result (`verifyForReview`) goes in the prompt only when its tree is the review's head.
- **Send and Dismiss.** `send` hands the ticked findings (`findingsForAgent`, in an `<external>` frame) to the agent that wrote the changes, or to a new agent for the user's own. `dismiss` drops the review. Both remove the saved review and the reader and close the page, so none piles up.
- **Where it shows.** Local reviews are left out of `Reviews.inProgress`, since Home's list is of merge requests, but `forAgent` finds them, so a reader's team tools are read-only and its chat has the chip that reopens its review.

**Approve Plan** appears on the latest turn end when the session's mode is `plan` and the agent offers `default`. It sets the mode with `session/set_mode` and sends a short prompt. Its chevron is the CLI's own approval dialog in the CLI's words: "Yes, automatically accept edits" (Auto Edit), "Yes, manually accept edits" (Default), "Edit or comment the plan first" (Plan Review, when the turn wrote a plan file) and "Not yet". A mode the approval settings turn off is left out. When the CLI itself asks through `exit_plan_mode`, its request's own options show on the permission card as they arrive. A thread card's Approve Plan and the thumbs-up reaction call the same handler.

`/plan [goal]` switches to Plan mode and sends the goal. `/plan copy` copies the latest plan file to the clipboard.

### Lessons

Lessons (guide: [Lessons](guide/agents.md#lessons)) turns what recurs in a repository into a rule the user approves. Three signals are recorded. Each is a `LessonSignal` (`lessonStore.ts`) with a `source` that says which occasion it belongs to, so one occasion counts once:

| Signal | Where it is recorded | One occasion |
| --- | --- | --- |
| A finding turned down | `ReviewSession.send` and `dismiss` (`rejectedFindings` in `lessonSignals.ts`): Gemini's findings that came ticked and were unticked before Send, or were ticked at Dismiss. Local reviews only | the review |
| A check that failed | `AgentVerify.run`, when the result is `failed` (`failedChecks`): one signal per failing test name, up to ten, else the command | the agent and the tree checked |
| An edit undone | `AgentChanges.undone`, called by the chat's Undo, the Changes panel's Undo All and the editor's undo of a hunk (`reviewController.ts`); Rewind is not counted | the agent, within an hour |

From a signal to a saved rule:

- **Store.** `<globalStorage>/lessons/<sha1 of the repository's folder>.json`, version 1 (`parseLessonFile`; a file of a newer version is left alone, a broken one is replaced). It holds the signals of the last 120 days, 400 at most, and the patterns the user answered Never to. An agent's signals go to its workspace's folder, so worktrees count for their repository. Writes are queued per repository and never throw.
- **Counting.** `lessonGroups` (`lessonGroups.ts`) groups signals of one kind: findings by kind and title words (`similarTitles`: two shared words and 60% of the shorter title), checks and undos exactly. A group shows once it has `lessonThreshold` (3) distinct sources and matches no Never pattern.
- **Draft.** Only on the user's click. `lessonRequest` (`lessons.ts`) puts the evidence and the repository's rules in `<external>` frames and asks, through the enhancer's quick request (a direct call, else the CLI), for `TITLE:` and `RULE:` bullets or `NONE`. `parseLesson` reads the answer; `cleanRule` keeps six bullets at most. `promptVersions.lessons` is bumped with the wording.
- **Save.** `withLesson` adds the rule under a `## Lessons` heading of the rules file (made if missing); `lessonSkill` makes a `SKILL.md`, in a folder whose name is free. The page shows `lessonDiff` of the file as it is at that moment, for the target chosen, and Approve computes it again before writing: the repository's file through the editor (`replaceFileText`), the others atomically. Then the group's signals are dropped (`withoutGroup`). Never adds the pattern instead (`neverGroup`).
- **Loading.** The store, the counting, Home's rows (`lessonsData.ts`) and the page (`lessonsPage.ts`) are in `dist/pages.js`. `AgentsView.lessons` loads them with the first signal recorded. `lessonRows` reads the folder first and loads nothing while it is empty, so a profile with no signals pays one `readdir` per Home refresh. The store is one object made there and handed to the page, since a chunk has its own copy of a module's state.

The CLI's own Auto Memory (`experimental.autoMemory`) is separate and not shown: over ACP its inbox can only be listed, it cannot propose a change to a repository's `GEMINI.md`, and it reads idle transcripts, not these signals.

### Plan Review

Files: `src/host/planReviewPage.ts` (in `dist/pages.js`), `src/acp/planReview.ts`, `src/acp/planReviewStore.ts`, `webview-src/planReview.ts`.

A Plan mode turn that writes a plan file gets Review Plan beside Approve Plan, and the plan's chip opens the same page while the session is in Plan mode. The page opens in the agent's side group and renders the plan by section (`planSections`, the Markdown through the `draftMarkdown.js` chunk, so the page carries no parser).

- **Edits** replace one section's text in the file (`replaceSection`), and are refused while the agent works. When the agent changed the section meanwhile, the edit isn't saved and the user's text is kept to copy or save over it.
- **Comments** are kept per plan file in global storage (`planReviewStore.ts`) until Send hands them all to the agent in one message (`reviewMessage`), with the sections the user edited. They count as sent only once that message's turn is over; one taken out of the queue, or held because the turn before stopped, is unsent again.
- **Revisions.** When the turn ends, `changedSections` compares the plan with the text the comments were sent against, and the page marks what changed.
- **Approve Plan** from the page asks first when comments weren't sent.

**Plans across reloads.** The CLI deletes a session's own folder (`~/.gemini/tmp/<project>/<session>/`, which holds `plans/`) on `session/load`. `keepSessionFolder` (`src/acp/sessionFolder.ts`) copies the folder aside around each load and puts back what the load removed. `rebuildSessionFile` (`sessionReplay.ts`) rebuilds a plan that was lost without that copy, from the write and replace calls the session saved, and says so in the chat.

### The pages' shell

Every page that is a tab of its own is a `PagePanel` (`src/host/pagePanel.ts`): Agent Setup's four pages, an agent's Files, Plan Review, Confluence's Review Page, the team flows and Debug mode's Evidence page. A `PagePanel` gives a page three things:

- **One HTML document** (`pageHtml`): one Content-Security-Policy; the shared stylesheets `tokens.css`, `codicon.css`, `menu.css` and `panels.css`, then the page's own, then `glass.css`; and the page's script with its strings on the script tag.
- **One lifecycle**: `post` to a page that may be gone, `onDidChangeVisibility` for a page that refreshes when it shows, `onDidDispose` once.
- **Typed messages** both ways.

A page of which there is one at a time is a `SinglePage`, whose `show` reveals the open one or makes it. On the webview side `bootPage` (`webview-src/panelBoot.ts`) reads the strings, routes the host's messages to one handler and sends `ready`. A page holds only what is its own: its strings, its view and its answers to the page's messages.

### Agent Setup

Agent Setup, titled Settings in the app, is four pages on the shared shell, drawn as one page with tabs: General (`settingsPage.ts`), Index & Docs (`indexPage.ts`), Connections (`connectionsPage.ts`) and Storage & Audit (`auditPage.ts`, with the Storage section, `storageSection.ts`, above the log). `PageShell.tabs` renders the strip (`agentSetupTabs.ts`). A click posts `openTab`, and the page clicked from closes once the tab's command has opened its page.

The first page lists every `gemini.*` setting. It is built from the extension's own contributed configuration (`src/acp/settingsModel.ts`), so it never drifts from `package.json`: the sections in order, with a side index and a search box, and a control per kind of setting.

Below the settings is what every agent loads (`settingsPage.ts`, `projectSettings.ts`, `skills.ts`, `hooks.ts`, `cliCommands.ts`, `memory.ts`). This part keeps no settings of its own. It edits the CLI's files:

- `mcpServers` in the personal and workspace `settings.json`, edited in place so their comments and layout stay (`editSettingsText`);
- `mcp-server-enablement.json`, keyed by the lowercased server name as gemini-cli's `McpServerEnablementManager` writes it;
- the `context.fileName` rules files.

Startup failures come from the same debug-log reader as the warnings. The page reads the files only when it is shown or changed, and never starts the CLI by itself: it asks the CLI only when the agent process is already running (on open, when the process becomes ready, after a change) or when the user presses **Refresh**.

**Subagents** are the CLI's custom agents, read as the CLI reads them: `*.md` in the user's and each trusted project's `.gemini/agents`, with a strict front matter and the body as the system prompt. Remote agents and the built-in ones are left out. A file the CLI would refuse is listed with the reason. The code is `subagents.ts`, loaded with the page and from `dist/onDemand.js`, and `subagentFiles.ts`, the small part the startup bundle needs.

- **The switch** writes `agents.overrides.<name>.enabled` to the scope's `settings.json`.
- **Approve.** The CLI loads a project's subagent only when `~/.gemini/acknowledgments/agents.json` holds the SHA-256 of its exact file under the project's path, and only its terminal interface asks. **Approve** writes that entry after a modal that names the project, re-reading the file so a change between showing and approving is refused. Nothing else writes the record for a workspace folder. An agent's own worktree gets a copy of its workspace's entries before its session opens (`carryAcknowledgements`, `agentStart.ts`), and `removeWorktree` drops them.
- **In the chat**, the `@` menu's first group lists `availableSubagents` for the agent's folder. A message that names one is sent behind `subagentPrompt`, which tells the model to use `invoke_agent`: over ACP `@name` means nothing to the CLI. The definitions are read only where an agents folder exists, so a chat or a start without subagents costs a stat.
- **The tool policy** carries an allow rule for the same names, without which the CLI refuses every hand-over over ACP (see [Lessons](#the-gemini-cli-in-acp-mode)). `test/acp/realSubagents.test.ts` runs a hand-over against the real CLI with and without it.

**Skills** are read as the CLI reads them: `SKILL.md` and `*/SKILL.md` under the user's and project's `.gemini/skills` and `.agents/skills`, with name and description from the front matter. They are cached per folder until a `SKILL.md` changes; the watcher covers `SKILL.md` and `*/SKILL.md`, as the loader reads both, and the cache also watches both settings files. A project's skills are offered, in the `/` menu and on the page, only in a trusted workspace (`vscode.workspace.isTrusted`), since the CLI loads them only in trusted folders. Picking one from the `/` menu sends a prompt asking the agent to load it with its `activate_skill` tool. A skill's switch edits `skills.disabled` in the settings file of its scope (merged like `hooksConfig.disabled`, case-insensitive), and the `/` menu leaves out the skills listed there.

**Hooks** are the `hooks` entries of the settings files. A hook's switch edits `hooksConfig.disabled` in the file that defines it. Because the CLI merges the disabled lists, switching on a project hook also removes it from the personal list.

**Extensions and memory** come from the CLI itself. `/extensions list` (JSON) and `/memory list` run one after the other in one hidden session on the shared agent process (`runCliCommands`), which the CLI answers without the model; enable and disable go the same way.

- A command is sent only when the session's `available_commands_update` lists it; otherwise it would reach the model as a prompt.
- A command that does not answer in time is cancelled.
- The session is closed afterwards when the CLI advertises `sessionCapabilities.close`.
- Install, update and uninstall run `gemini extensions …` in a terminal instead, because the installer asks for consent on standard input, which over ACP is the protocol stream.
- Settings an extension resolved, which can hold keys, are never read.

**Sign In** on a remote MCP server runs `gemini -i "/mcp auth <name>"` in a terminal, since neither ACP nor the `gemini mcp` subcommands can run the OAuth flow. The CLI stores the tokens where every agent reads them.

**Gemini CLI settings** (`src/acp/cliPreferences.ts`) read and write five of the CLI's preferences in the user's `settings.json`: `general.defaultApprovalMode`, `security.enablePermanentToolApproval`, `general.plan.modelRouting`, `privacy.usageStatisticsEnabled` and `general.sessionRetention`. They go through `updateSettingsFile`, which keeps the file's comments and leaves alone a file that is not a JSON object.

### Team commands

Team commands with `@{path}` or `!{command}` are expanded by `src/acp/teamCommandExpansion.ts` in one pass over the template. File text and command output are never searched again. The CLI differs here: it runs its shell step over injected file text too.

`src/host/teamCommandHost.ts` does the reading and running:

- **Files** are read only through `checkFileAccess` (workspace folders and the agent's folder, no secrets, nothing git ignores). Folders, and files over 256 KB, are refused.
- **Commands** run only when `gemini.tools.allowShell` is on and the user confirms the full list in a modal. They run with `shell: true` in the agent's folder, stop after 60 s, and keep 100,000 characters of output.

### Report a Problem

**Gemini: Report a Problem** (`src/host/reportProblem.ts`) is in the palette, in Troubleshoot and in the status bar's menu. It sends nothing. It opens a report as an untitled document: the GeminiCode, VS Code, CLI and OS versions, the last failed turn in the chat in front, and the Gemini log's last 300 lines, kept by `recentLog.ts` as they were written.

`src/acp/redact.ts` takes out email addresses, the signed-in account and the project id, the home folder, and anything that looks like a key, token or password, by its name or its shape. The user reads the result over before pasting it anywhere.

## Sign-in and errors

- **Sign-in is delegated.** The CLI owns OAuth. GeminiCode calls `authenticate("oauth-personal")` only when `session/new` reports that sign-in is required, because the call rewrites `security.auth.selectedType` in the user's `~/.gemini/settings.json`. Over ACP the CLI skips its consent prompt and opens Google's sign-in page in the browser, waiting up to five minutes. The chat's **Sign In** restarts the agent to do that again, since a failed sign-in stays cached in the process.
- **Terminal fallback.** Some steps cannot finish over ACP: account validation, and a sign-in on a machine with no browser. For these, **Complete Setup in Terminal** runs the interactive `gemini` with the same environment, and GeminiCode restarts the agent when the terminal closes.
- **Errors are strings.** The CLI turns every setup failure into JSON-RPC error `-32000` with a message string. Other failures arrive as a generic internal error with the CLI's message in `data.details`. `classifyAgentError()` matches those strings against a small table of known patterns (sign-in required or failed, project ID missing or numeric, untrusted folder), each with a test fixture. An unknown message is shown as it is.
- **Project ID.** GeminiCode resolves the Google Cloud project from the workspace setting, then the user setting, then the organisation default, then the `GOOGLE_CLOUD_QUOTA_PROJECT`, `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_PROJECT_ID` environment variables. It refuses to start the CLI with a project number, and only logs a warning for an ID that looks malformed.

## Upstream's own AI

The window defaults set `chat.disableAIFeatures`, which hides upstream's chat view, Copilot status item and inline chat. One `GEMINI-FORK` filter also keeps upstream's Chat commands out of the Command Palette. `product.json` keeps upstream's `defaultChatAgent`, because removing it would touch about 45 upstream files.

What upstream's AI needs only to run is left out of the app. Release builds delete `extensions/copilot` before building, and packaging leaves out the Copilot SDK's platform runtime (`@github/copilot-sdk-<platform>`: a 98 MB `runtime.node`, Microsoft sign-in libraries, its own ripgrep), about 140 MB installed and a quarter of the `.dmg`. The SDK's JavaScript stays, so the agent host's imports resolve; the agent host starts only for upstream's agents, which are off. The release workflow fails if either is back.

## Design rules

1. Discover model and mode IDs from the agent; never hardcode them.
2. Entitlement comes from the server, never from the client.
3. The CLI is a swappable runtime: any supported version, from any of the four sources.
4. Feature-detect and degrade. Hide a control the agent does not support, and render unknown update kinds generically.
5. Keep the wire-to-UI adapter thin (`sessionUpdates.ts`).
6. `extensions/gemini/src/acp` never imports `vscode`. ESLint enforces this.
7. Edit an upstream file only to register the fork, rebrand, or do what the extension API cannot, and mark each edit `GEMINI-FORK`.
8. Never modify the Gemini CLI's source. The one change to GeminiCode's own copies is the output cap in `cliPatches.ts` (plus the app's ripgrep, added beside it); a CLI the user picks is never changed. Speed comes from GeminiCode's own code: process reuse, prewarming, batching and caching.
9. One place per job. A thing the user acts on shows in one place: an agent is a row in the Agents list, a setting is on the Settings page, a tool's state is in the status bar. What is a click away stays a click away; `test/perf/surface.test.ts` caps the palette, the settings, each row's menu and Home's controls, and a budget goes up only on purpose.
10. Only numbers the CLI reports. A figure in the app (tokens, time to the first output, a context cost) is one the Gemini CLI gave in `usage`, `usage_update`, `_meta.quota` or its own replies, never an estimate or a difference the app worked out.
11. One scale, one frame. Every page's stylesheet draws its sizes, radii, shadows and motion from `media/tokens.css` (`test/webview/designTokens.test.ts`), and every menu, popover, dialog and tooltip shares the one frame.
12. Nothing floats unheard. Work started without being awaited goes through `background()` (`src/host/background.ts`), which logs a failure with what was running, and every store writes with `writeFileAtomic`.
13. Tools arrive, sessions don't restart. A session opens with every GeminiCode server listed and each offering only the tools the agent needs; a server whose tools change sends `notifications/tools/list_changed`, which the CLI honours (FINDINGS.md), rather than the session being reopened.

## Testing

Code that imports `vscode` can't be unit tested, so logic lives in modules without it and the tests cover those. The `src/host` code that needs VS Code is checked by running the dev build.

- **Unit tests** (Vitest, `extensions/gemini/test/acp`) cover the ACP client against a scripted fake agent (`test/fake-agent`), which replays streaming, permission requests, file requests, error strings and unknown update kinds. They also cover the code around it that has no `vscode` dependency:
  - CLI resolution, install and update checks, and the app update check;
  - the tool policy, file access, session approvals, project IDs and folder trust;
  - attachments, the agents model, changes, checkpoints, transcript storage, the prompt queue and reactions;
  - the local MCP servers, the team connectors, their writes and audit records, the team's servers as children (against a scripted MCP server, `test/fake-mcp`) and the take-over;
  - the benchmark;
  - Debug mode's editor-free modules (`test/acp/debug/`, the debugger bridge's decisions against a scripted adapter in `test/fake-dap`);
  - Projects: the hub's wake and thread rules (with several repositories too), its MCP server, how rules are linked into a coordinator's folder and a thread's worktree, project settings and memory storage, memory drafts, and multi-repository thread folders.
- **Real CLI tests** (`test/acp/real*.test.ts`) run the real CLI against a fake Gemini API on localhost. `test/realCli.ts` picks the CLI: the bundled one once `pnpm run bundle-cli` has placed it, or the one `GEMINI_CLI_PATH` names. Without a CLI they are skipped locally and fail in CI, which runs them against the bundled CLI on every pull request, and against `latest` and `preview` every day and on pull requests that change `src/acp/` (`gemini-cli-releases.yml`). They cover the `initialize` handshake and the sign-in-required path, the tool policy (modes, shell, the environment commands and the confirm class), the model list's shape, reopening sessions by id and from the terminal with the replay count, Rewind, an MCP server that cannot start, and the contract with the CLI's private formats (`realCliContract.test.ts`).
- **Webview tests** (`test/webview`) cover the streaming Markdown splitter and the chat's view logic (file names in replies, mentions, attachments, permission defaults, durations, scrolling, the composer height, folded turns), emoji search, the settings popup's state, and that no bare `<select>` opens a system menu.
- **Theme tests** (`test/themes`) check that every text colour pair in GeminiCode Dark and Light reads at 4.5:1, and that nothing blurs.
- **Fork tests in upstream code** (`src/vs/**/test/`, such as the agents' browser file policy in `geminiAgentFiles.test.ts`) run with upstream's runner, `./scripts/test.sh --run <file>`, after `pnpm run compile`. Gemini CI's Compile & hygiene job runs every one `gemini/scripts/upstream-series.sh tests` lists, which it reads from `gemini/patches/`.
- **Performance budgets** (`test/perf/budgets.test.ts`) time the work on the paths a user waits on (a keystroke, a streamed chunk, switching agents, Enter to the first chunk, a 500-thread project) and the bundle sizes, and fail CI when one grows past its budget. The scripts in `scripts/` measure what CI cannot ([FINDINGS.md](FINDINGS.md)):
  - `perf-real.mts`: an agent's start, sessions and first reply on a real account;
  - `startup-log.mts`: the app's own "Startup:" and "Turn:" lines across launches, from the installed app's logs;
  - `perf-first-reply.mts`: the same against a stand-in API;
  - `probe-enhance.mts`: Enhance prompt's routes;
  - `probe-sandbox.mts`: what the CLI's two sandboxes allow and refuse on macOS, against a stand-in API;
  - `bench-review.mts`: the model calls and tokens of one review of each benchmark task's own change, on a real account. With `--cases` it grades the second reader on `gemini/bench/review-cases` instead: each change is read clean and with a planted defect, and the case passes when the defect is raised where it is and nothing is raised there on the clean change (`src/acp/benchReview.ts`).
- **Site checks** (`gemini/site/check-a11y.mts`, `check-lighthouse.mts`) run axe-core on every built page and Lighthouse on the landing and docs pages, in Gemini CI on the sample build and in the Pages workflow before a deploy.

How the tests are run:

- **Two test projects** (`vitest.config.mts`): `unit`, and `perf` (`test/perf/`), which runs after it, one file at a time, so a time budget never shares the cores with a hundred files' git processes. `test/perf/startup.test.ts` reads `activate()`'s source and fails when a statement awaits before Home's page is opened. `test/perf/chunks.test.ts` fails when an error class told apart with `instanceof` is carried by more than one bundle (the classes that were when the check was written are listed there, and the list only shrinks).
- **A repository per test** is copied from one made once per file (`templateRepo` in `test/helpers.ts`), where the tests that need one start from the same commits.
- **Time limits in tests** go through `test/timing.ts`: `medianMs` takes the middle of a few runs and `limitMs` widens a limit four times under CI, where a hosted runner is slower and shares its cores. A limit is there to catch work that became many times slower, never to measure a machine. A test that waits for work to finish waits for that work (a promise the test resolves, `waitFor`), never for a fixed time.

## Lessons from past work

These are the design facts that were learnt the hard way, one subsection for each area of the code. Read the subsection before you change its area; [AGENTS.md](../../AGENTS.md) sends every contributor here for that. Each lesson gives the rule, then what happened without it, then what to do. Within a subsection the lessons you are most likely to meet come first. When you learn a new one, add it to the subsection it belongs to.

### The Gemini CLI in ACP mode

GeminiCode runs every agent through `gemini --acp`. Most of what follows is how the CLI behaves in that mode and nowhere else.

- Never ask an agent for a whole diff or log in one command. In ACP mode the CLI hands a tool's whole output to the model: the 40,000-character cap its scheduler applies elsewhere is skipped. A single large `git diff` or log pushed an agent past the model's 1,048,576-token limit, and every later turn failed on the same history. Give the agent the file list and have it read a few files at a time, as `reviewPrompt` in `src/acp/teamFlowLogic.ts` does.
- When you raise `bundledCli.version` in `extensions/gemini/package.json`, run `pnpm run bundle-cli` in `extensions/gemini`. `extensions/gemini/src/acp/cliPatches.ts` puts the output cap back on the ACP path. It is applied to the bundled copy (by `pnpm run bundle-cli`), to each copy GeminiCode installs, and at launch to older installs. The command fails when the patch does not match the CLI: update the patch, and never ship an uncapped CLI. A CLI the user picks (`gemini.cliPath`, `PATH`) is never patched.
- Never retry a session whose turn failed with "input token count exceeds the maximum": every request carries the same history, so it fails again. The chat moves to a new session that carries the conversation without tool outputs (`continueAfterOverflow` in `chat/chatTurn.ts`).
- Fetch what an agent needs from GitLab in the extension, before the agent starts. An agent's shell cannot sign in to fetch (terminal prompts are off). The merge request review fetches the target branch this way.
- Write a policy rule's `commandRegex` for RE2, and run `test/acp/realAgentPolicy.test.ts` on each CLI move. From gemini-cli 0.70 the policy engine compiles `commandRegex` with RE2, which has no lookahead, lookbehind or backreference. A rule it cannot compile is skipped with only an error at startup, so a deny rule would stop denying without a word. `test/acp/toolPolicy.test.ts` refuses those constructs in the rules GeminiCode writes, and `test/acp/realAgentPolicy.test.ts` runs every deny rule against the real CLI.
- A `commandRegex` that must match anywhere in the command starts with `([^"]|\\")*` (`toolPolicy.ts`). gemini-cli 0.67 matches the regex against the call's arguments as JSON (`"command":"<text>`), anchored at the command's start, and rejects a quantified `(?:...)` group as a nested quantifier. `test/acp/toolPolicy.test.ts` applies each regex the way the CLI does.
- A setting GeminiCode writes into an agent's copy stays out of the agent's commits both ways: `git update-index --skip-worktree` when the repository tracks the file, the repository's `info/exclude` when it does not. When the setting goes, put the file back as committed (compare without whitespace), or the copy shows a change nobody made.
- A session reopened with `session/load` gets the settings of the folder its process started in, not its own. One CLI process serves every agent of a window, started in the window's first folder. `session/new` reads the session folder's `.gemini/settings.json` whatever folder the process started in; `session/load` does not (true of 0.65, the 0.67 nightly and 0.74.1). So `AgentRuntime` reopens a session whose folder's project settings differ on a process started in that folder, made on first need and ended when its sessions are gone (`folderProcess`, `needsOwnProcess` in `agentService.ts`). `test/acp/realAgentFolders.test.ts` shows the CLI's behaviour: when a CLI release fixes it, that test fails and the folder processes can go.
- `needsOwnProcess` counts the sandbox setting as a difference, and the settings GeminiCode itself writes stay in that comparison. With them left out, a contained agent's reopened chat landed on the window's shared process, ran in YOLO with no sandbox and wrote outside its copy. A process started in the copy keeps both the sandbox and the copy's `policyPaths` across a load.
- Folder settings that ask for the CLI's sandbox get a process of their own or no session. A session that fell back to the window's process would run without the sandbox its folder's settings require; `folderProcess.required` makes that an error the user sees.
- Changing `security.toolSandboxing` needs a new session. The CLI reads it from the session folder's `.gemini/settings.json` when a session opens, never later, and not from `GEMINI_CLI_SYSTEM_SETTINGS_PATH`.
- Never answer a sandboxed session's shell requests for the user, on any reading of their options. Under the sandbox, in YOLO, the request for wider permissions is the only shell request, and it carries nothing that says what it widens: tell it by `toolCall.kind === 'execute'`. It usually has only Allow once and Reject, but a command with `additional_permissions` that the CLI also flags (a build or test command after a build file was edited) arrives as an ordinary request with the session-wide option. Answering "ordinary" requests automatically let one write outside the copy. To run commands without asking, tell the CLI with a policy file (`policyPaths` in the folder's settings). The other routes are closed: `.gemini/policies` in a folder is switched off in this CLI, `tools.allowed` is deprecated, and `--admin-policy` is per process.
- A contained copy has `advanced.ignoreLocalEnv` set with its other settings, and its `.gemini/.env` put back as the repository has it when a turn ends (`containment.ts`). In a trusted folder the CLI loads `.gemini/.env`, then `.env`, into its own process (gemini-cli 0.74.1, `findEnvFile` and `loadEnvironment`): the first found from the session's folder upwards. An agent that writes one there sets the environment of the next CLI start, outside any sandbox. This rests on reading the CLI's source, not on a run against it.
- Over ACP the CLI refuses a custom subagent unless a policy rule allows its name. `invoke_agent` itself is allowed by the CLI's `agents.toml`, but the subagent's invocation then asks the message bus about a tool named after the subagent. In ACP mode the session answers that request, looks the name up in the tool registry, finds no tool and denies it: "Tool execution for "<name>" denied by policy" (gemini-cli 0.74.1; the terminal interface never takes this path). A rule in any tier that allows the name is decided before the request reaches that code, and GeminiCode's policy file carries one (`toolPolicy.ts`). The policy file is one per profile and is rewritten at each launch from that window's folders, so a window's project subagents are allowed from its own agent's start. The second test in `test/acp/realSubagents.test.ts` fails when a CLI stops refusing, which is when the rule can go.
- Never write a subagent's acknowledgement record except on the user's Approve, or as a copy of entries they approved. A project's subagent is tied to the folder's path and the file's hash: the record is keyed by `path.resolve(cwd)`, so a worktree of an approved project loads none of its subagents until the record has the worktree's path too, and any edit to the file needs approval again.
- A diff's empty `oldText` does not say the file is new. GeminiCode answers a read of a missing file with empty text so the CLI can create it, so the CLI's diff reads the same for a new file as for one that was there and empty (`__init__.py`, `.gitkeep`). The write handler knows which it was (`createFileHandlers`' `wasCreated`). The chat passes `oldText: null` for a file the write made and `''` for an empty one, and Changes and the checkpoints go by that: Undo deletes only the first.
- An MCP tool that may run long answers with its headers at once and stops itself in time. A long call fails in two ways. The CLI's fetch (undici) gives up on a reply whose headers take 5 minutes, reported as "fetch failed", so `localMcpServer.ts` answers a tool call as an event stream with its headers at once. gemini-cli 0.67 also ends any MCP tool call after 10 minutes (`MCP_DEFAULT_TIMEOUT_MSEC`) and passes no progress handler, so progress notices don't extend it. Agents' `research` stops at `agentResearchMs` (`src/acp/research.ts`) and merges what it has.
- A retry is the turn's status, never thinking, and the text of a reply that broke off is dropped. From gemini-cli 0.69 a retry reaches the session as a thought: `[Retry 2/10] <error>. Retrying in 4s...` while the CLI waits to call the API again, and a thought with `_meta.retry` when a reply's stream broke off. The first reply chunk after that carries `_meta: { retry: true, reset: true }`, and the reply starts over. GeminiCode shows the first as the turn's status (`parseAcpRetry`) and drops the cut-off reply text on the second (`ChatTranscript.dropPartialReply`). The debug log's retry lines are the whole process's, so they are ignored for a session the CLI told itself.
- A real-CLI test that prompts after a `session/load` sets the session's model again first (`test/acp/realRewind.test.ts`). A reopened session is back on the CLI's automatic model. Its router then asks a small model for a choice as JSON before the next prompt, and retries five times with a growing wait (about 100 s in all) when the answer is not JSON, as a stand-in API's is.
- A turn that Stop ended says nothing about the process's health. Only a turn the model answered counts, or a CLI that hangs on every prompt is restarted for ever.
- The managed CLI's folder is shared by every window. Each window marks the versions it runs (`.in-use/<pid>`), and the cleanup keeps a version a live window marks and an install folder younger than an hour.

### Where pages open

- Anything Home opens (Run Checks, Log Time, Move, Connections, Agent Setup, a merge request review) opens as a tab in the active group, with `vscode.ViewColumn.Active`. Never `ViewColumn.Beside`: that splits Home.
- An agent's own files, diffs and pages go in that agent's side group (`agentColumn` in `src/host/editorPlacement.ts`), and only after the agent's tab is in front. The side group shows only with its agent, so it never sits beside Home.
- A new page that opens with `agentColumn` goes in `sidePageViewTypes` (`src/vs/workbench/contrib/gemini/electron-browser/geminiAgentGroups.ts`). In the workbench, the pages that open in an agent's side group (team flows, Plan Review, Confluence's Review Page, an agent's Files page, Debug mode's Evidence page) must not make a group "the agents' group"; that list and `isAgentsTab` see to it. Without an entry, the next agent opens beside the page, Home ends up in three columns, and the side group stops hiding with its agent.
- A button people must find in the Agents pane goes on the workspace row (`view/item/context`, group `inline`). The pane's title bar is hidden in Agents layout (`geminiModes.css`), with every button in it, and the workspace row is the pane's visible header there; the title bar's copy serves Editor layout. Row buttons with the same order sort by title, so one that must come first needs a lower order (`inline@-1`).
- One search button, one search. Two magnifiers that open different boxes (a quick pick for chats on the project rows, Quick Open in the title bar) read as a mistake. What can be searched goes behind the one button, by kind, and a new kind of result joins that popup, not a new button.
- Do not show a search's own results in a quick pick. A quick pick orders its rows by its own filter as the user types, even rows marked `alwaysShow`, and drops the separators between them. Keeping the search's order would need `sortByLabel` set to false (the proposed `quickPickSortByLabel` API), so the search popup draws its own list.
- Code that wants an agent's conversation takes the live one only when it has items, else the saved file (`ChatSearch.search`). An agent can be live with an empty conversation: the window starts a session for the agent it showed last before that agent's chat is opened, and the saved chat is read in only when the view shows.

### The agents' browser

- Checking the URL an agent opens is not enough. Electron gives `file:` pages fetch, workers and access to `file:` frames, so a page the agent wrote can show it any file the browser serves, and any local page can fetch the user's intranet or signed-in sites with the browser's cookies. Every file a Gemini agent's page loads, and every other site a local page of the agent's reaches for, is checked in the main process (`src/vs/platform/browserView/electron-main/geminiAgentFiles.ts`), which asks the extension (`loadAllowed` in `src/acp/browserMcp.ts`). Files follow the agent's file policy; sites must be ones the user already let the agent see.
- Test a change here with frames, fetch and workers in the real app, not only the snapshot. Workers load `file:` URLs where neither `webRequest` nor the session's `file:` handler sees them, which is why agents' documents get `worker-src 'none'`.
- A local page's own navigation to another site (a link, `location =`, a meta refresh, a form) is held in the same check, not only its subresources. A site the agent asked `browser_navigate` for is known by the time the request fires, while one the page picked itself is refused before it leaves with the browser's cookies. The check after the fact (`leftFor`) only sends a page back; it never stops the request.
- "Not a local page" is not "a site". A page with no address yet, an `about:` page and a `blob:` page are whatever wrote them: a local page's popup or blob navigation is the agent's own work. Only a page that has loaded over http(s) from another machine (or a `blob:` page of one) loads what it likes, and a blank popup is judged by its opener.
- The first load of a blank page follows its redirects once it was let through. Otherwise every first visit that redirects (http to https, a sign-in page) stops at the second hop.
- WebSockets go through `onBeforeRequest` only when the filter names `ws:` and `wss:`. They are asked about by the site's http(s) address, which is how the extension knows sites.
- An address on the local network (private and link-local ranges, `.local` names) is neither a site nor the agent's own page. Treated as a site, a page there could be handed the headers that let it read the agents' files. It gets none, and opening one asks the user.

### Webviews

- User-visible strings come from the extension host (`HomeStrings`, `vscode.l10n.t`), are never joined from pieces, and use `{0}` placeholders.
- Use themed tooltips (`setTip` from `webview-src/tooltip.ts`), not `title`. Native tooltips are slow to appear and unthemed. The themed one is a top-layer popover, so it also shows over a modal dialog. `test/webview/nativeTitles.test.ts` fails on any `title` set in webview-src.
- A chunk loaded on first use (`commentBox.js`, `connections.js` and the like) marks its tips with `markTip` from `webview-src/panelDom.ts`. It only sets `data-tip`, and the page's tooltip module shows any `data-tip`, so the chunk stays small by not importing that module. `button()`'s tooltip argument and the shared `Menu` go through `markTip` too.
- Spacing, icon sizes and animation times are written as tokens, and the token test refuses a literal: `--gc-space-1` to `-6` in gap, padding and margin (1 to 3 px nudges and the page gutters aside), `--gc-icon` (16 px, rows) or `--gc-icon-sm` (12 px, pills), and the motion tokens in `animation`.
- A token that is a whole value is the whole declaration. `--gc-hairline` is a width, a style and a colour; `border: var(--gc-hairline) solid ...` is invalid and the browser drops it without a word, which left Debug mode with no borders at all. `test/webview/designTokens.test.ts` fails on one, and on spacing off the 4 / 8 / 12 / 16 / 24 scale, an `em` font size outside rendered Markdown, and a disabled opacity other than 0.5.
- The shared controls are defined once, in `media/tokens.css`: the card, the banner, the tick box, the radio, the text field, the switch, the pill and the empty and problem states, with the pages' own class names as aliases (`.permission`, `.flow-finding`, `.flow-input` and the like). A page's sheet adds only what is its own (a margin, a width). A second padding or border there is the drift the 2.0 pages had.
- Text takes the muted colour (5.6 to 1 or more). The faint colour is about 3.3 to 1 on every surface: it is for icons, separators and disabled controls, and the test refuses it on anything else.
- A control that tells on from off by its fill needs a rule under `body.vscode-high-contrast` as well. The app's contrast themes are not `forced-colors`, and an accent fill resolves to the background there. An on switch showed a knob and no track until it had one.
- After a CSS change, restart the test instance before deciding a rule does not apply. A webview keeps serving a stylesheet it has cached through Reload Webviews and Reload Window.
- A heavy dependency goes in a chunk loaded on first use, never in the startup script or the extension host. The size budgets in `extensions/gemini/test/perf/budgets.test.ts` are enforced: `media/home.js` 30 KB, `dist/extension.js` 1,011 KB. In a webview the chunk (`draftMarkdown.js`, `commentBox.js`) loads through a `data-` attribute on the page's script tag. On the host side, pages opened on request and rarely used tools load from bundles of their own (`dist/pages.js`, `dist/onDemand.js`, `dist/agentWork.js`, `dist/review.js`, `dist/lessonsData.js`, `dist/confluence.js`, `dist/debug.js`, through `LazyFeature` or `extensionChunk` in `src/host/lazyFeature.ts`), and the ACP SDK with zod loads from `dist/connection.js` when the first agent process starts. `dist/extension.js` sits close to its budget, so a new host feature goes in one of those bundles unless it is needed at startup.
- Module state reaches a host bundle through constructors. Each bundle has its own copy of every module it imports, so state held in a module would exist twice; `test/perf/chunks.test.ts` checks this.
- To measure a bundle, build with esbuild's `metafile` and group `bytesInOutput` by package. That is how zod's fifty locales were found to be a third of the bundle that carries zod; `esbuild.mts` keeps only its English messages.
- A page drawn again on every update keeps keyboard focus with `keepFocus` (`webview-src/panelDom.ts`) and a `data-focus-key` per control. A control that goes away when it is used (a change's Keep, a Debug point's Remove) also carries a `data-focus-group`, so focus moves to the next one, not to the top of the page.
- A `Menu` that stays open while its data changes must be redrawn (`menu.render()`) when a new view arrives. Otherwise its switches show the old state, and the next click sends the same value again.
- A `Menu` closes when the window loses focus or is resized, when its button scrolls away under a menu fixed in the window, and when its button is drawn again. Focus then goes to the page's fallback (`setMenuFallbackFocus`, the chat's composer), never to nothing. A menu that moves with the page (`position: absolute` beside its button) stays open through a scroll.
- A page whose view is built whole each time is shown whole (`TeamFlowPanel.show`), not merged into the last one (`update`). Merged, a part that had stopped applying stayed on the page: the Review page kept its "files changed" banner after Refresh had read the files, since the new view only left the key out.
- In a chat, what the agent said folds once a step follows it, but words followed only by thoughts are the answer and stay open (`turnLayout`, `webview-src/workFold.ts`). A turn can end on a thought, and a project coordinator's `post` is often all it says: folded, the reply looked empty.
- Anything shown in a chat before its saved conversation is read must not stop the restore. A project's thread cards are shown as the project opens. With them counted as a conversation, the saved chat was skipped and the next save wrote the cards over it, so a reload lost the project chat. `ChatTranscript.restore` puts cards already shown back over the saved ones.
- What the user allowed "for this session" belongs to the work, not to the CLI session. A Run's next step opens a new session, and clearing the allowed command prefixes there made the same command ask again in every fix round. `freshSession` with a handoff keeps them (`SessionApprovals.keep`); a session started for another reason, such as leaving containment, asks again.
- To put an existing page in upstream's modal editor overlay, move the overlay, not the webview. A webview is mounted once, at the end of the window's DOM, and drawn over its editor with CSS anchors, which only resolve to an anchor earlier in the document. The overlay is appended later, so a page moved into it is left as a 300 × 150 box in the top-left corner. Expand moves the overlay's element ahead of the webviews before the page goes in (`GeminiAgentGroups.expand`); moving the webview would reload it.

### Jira and GitLab from GeminiCode's pages

- A page writes through `teamWrite` (`src/acp/teamTools.ts`), as an agent's tool call does, so every write has the same checks and an audit log record. Page-only writes go in `pageTools` there.
- Rich Jira comments (Markdown, @mentions, attachments, visibility) always use Jira's REST API (`jira_rich_comment`), never the `mcp-atlassian` container: the container has no mentions and no uploads. The webview turns the Markdown into Jira's document format (`webview-src/commentAdf.ts`), so the extension host carries no Markdown parser. The audit log records file paths, never file contents.

### Figma's desktop server

- Test against recorded answers, and make no more than a handful of live reads. The server's reads count against a daily limit per seat, which the user's own agents share.
- An empty `<canvas ... />` is a page that was not loaded, not an empty page. The server gives one, with no error, for a page the app hasn't loaded since the file opened. Sync Design System stops on one (`pageParts` in `designSystem.ts`) and does not write its tokens and components as removed. Nothing over MCP loads a page, so the user opens it.
- Read variables from frames, not from a page. `get_variable_defs` on a page leaves out the styles used inside instances, which in a client's design system were nearly all of them; on a frame it includes them. The sync reads each visible top-level frame (`pageParts`, at most `maxFrames`).

### The workspace index

- Everything that reads, parses or writes an index runs in the indexer process (`src/indexer.ts`, `dist/indexer.js`), never in the extension host, whose bundle is near its budget. The host only forwards requests (`IndexClient`). Keep it that way.
- Keep transactions short. Lint bans synchronous `fs` calls, in the indexer process too, but `node:sqlite` itself is synchronous; `writeSliced` yields every 40 ms.
- Add a language in `src/acp/index/languages.ts`, with a test in `test/acp/index/parse.test.ts`. The release build ships only six tree-sitter grammars (`build/.moduleignore`), so definitions come from the line patterns in that file.
- Raise `parserVersion` (`parse.ts`) with any change to how a long file is cut. The cuts are part of the index's format: the version is stored with the index, and a different one makes the next reconcile parse every file again, once.
- A result says it is complete only when no limit was hit. `find_symbol` reads 20 definitions and 500 chunks, `code_search` ranks a pool of 150, and a tool result is cut at 8,000 characters. Each sets a flag (`moreDefinitions`, `moreReferences`, `atLeast`), and `format.ts` words the closing note from them. A chunk's text holds 6,000 characters, so `parse.ts` cuts a longer run of lines into more chunks (`splitByLength`) and drops nothing.
- Keep word positions in the full-text index and the definition-first step in `search` (`query.ts`). BM25 alone ranks a short mention above a long definition. Measure ranking on a large repository, not only the tests' small ones.
- A `path` filter on `code_search` must reach the SQL (`query.ts`). A glob checked after BM25 picked the top few hundred chunks finds nothing for a common word in a large repository, though the folder has matches. A plain folder is a range on `chunks.path` in the query; a glob reads the ranking on, up to `maxScanned`, and the result says when it stopped there.
- Keep the nudge towards the index tools, and measure any change to it with real sessions. Without one the model reaches for `grep_search` even with the index tools listed. The chat sends `indexHint` (`workspaceIndex.ts`) with a session's first prompt once the folder's index is built, and results say they are complete. Measure on a large repository, with and without the index, and check the server got `tools/list`: a repository whose `mcp.allowed` leaves out `geminicode-index` hides the tools unless the CLI starts with `--allowed-mcp-server-names`, as GeminiCode starts it.
- Never run `PRAGMA quick_check` or `integrity_check` when opening an index: it reads the whole file, seconds for a large repository. Damage shows up as a SQLite error, and `isCorruption` turns it into a rebuild.
- Stop the indexer process by closing its channel (`child.disconnect()`), never by a signal first. Node's default SIGTERM handler exits at once, leaving every lock with a dead pid and every index with an unmerged write-ahead log, and a reused pid makes the next window read-only for five minutes. `src/indexer.ts` handles `disconnect` and SIGTERM alike by disposing the indexes, and `IndexClient.stop` signals only a process that hasn't exited within the grace.
- A hung indexer cannot act on a polite stop: after its grace it is killed, and the next request starts a new one.
- A batch of file events waits for a pause, but never past a limit from its first event (`flushDelay`). With a pause alone, a dev server writing a log more than once a second kept every edit out of the index for as long as it ran.
- Call `GitIgnoreChecker.reset()` whenever the ignore rules may have changed. A long-lived `git check-ignore --stdin` (`gitIgnore.ts`) keeps the rules it read when it started. The indexer resets it whenever a `.gitignore` or `.geminiignore` changes and at each reconcile; without that, a save after the change is judged by the old rules.
- Fetch the outline after a reconcile (`reconciledBetween`) and otherwise by its age, not after every save. The outline reads every file's row (150 to 190 ms at 100,000 small files).
- A spare session opens a folder's index and never builds it. The build is asked for when an agent takes the session (`WorkspaceIndex.bindSession`).
- Rebuild and Remove take the index's lock, or are refused. A window that deleted the files without it left the writing window answering from a copy that had stopped changing, worded as complete. A window that finds its lock lost reopens read-only, and its page shows neither button.
- The @ picker's list is the index's files and the ones it leaves out for their kind or size (images, PDFs, lock files, large files), never secret, ignored or excluded ones. It is read again when the index says it changed, not on a timer.
- The docs fetcher runs in the extension host so the Mac's proxy applies; conversion and storage run in the indexer. Fetched pages are reference material, and tool results say so.
- The docs fetcher imports `http` and `https` by those names. The editor gives its proxy and certificates to requests made through modules of exactly those names; `node:http` goes around them, and behind a required proxy every fetch failed. Through a proxy the proxy resolves the host, so the fetcher's pinned addresses hold only on a direct connection.
- Keep `cliRipgrep.ts` copying the app's ripgrep into the CLI. The npm CLI ships none, and without it `grep_search` falls back to `git grep`, three to four times slower on a large repository. The copy goes into `bundle/vendor/ripgrep/` of the bundled CLI (`pnpm run bundle-cli`) and of installed copies at launch.

### Worktrees and Source Control

- Turning `git.detectWorktrees` off does not keep a worktree out of Source Control. The Git extension opens a worktree as a repository of its own all the same: `git.autoRepositoryDetection` (on by default) opens the repository of any file shown in an editor, and a worktree of a repository already open skips the "repository in a parent folder" question that other folders outside the workspace get (`isRepositoryOutsideWorkspace`, `extensions/git/src/model.ts`). `openRepository` from the Git extension's API opens one too.
- Close such a repository with `git.close`. A closed repository is remembered in the workspace's state and not opened again by an editor; each later file from it costs one `git rev-parse`. The repository is open for less than a millisecond before it closes, so Source Control does not show it (the Git extension's log on 1 December 2026, in the 1.8.0 app, built on 1.144.0, and in a development build of 1.148.0).
- Call `git.close` only for a repository the API has just reported. It takes the repository's root as a `Uri`, and given something it can't match to an open repository it shows a picker.
- Check three things again at each upstream move: opening a repository for an editor's file, `git.close`, and the closed repositories it remembers. 1.148.0's Git extension adds workspace folder locations (`workspaceFolderRepositories.ts`): a folder that switches between a repository and its worktrees shows one repository, and the one it left is kept warm. That path runs only for a workspace folder that switches location, and it left those three as they were.
- Match an agent's copy by the home folder's name and by its real path. The Git extension reports a worktree by its real path, and the fork's two edits there know an agent's copy through one function (`extensions/git/src/geminiAgentCopies.ts`). By name alone, a home reached through a link matched none.
- Local git gets a time limit too (ten minutes; a minute for the network). A hook or a signing prompt that never returns held every later git action in that repository, with no message.

### Previewing and taking

- The app's text says "the agent's copy", never "worktree", and has two verbs for an agent's work: preview and take. A new action on an agent's work is a form of one of the two, not a third verb. Team members took the earlier ten (Try, Keep, Take Back, Merge Back and the rest) for ten different things.
- The identifiers keep the old words (`tryIn`, `keep`, `takeBack`, `mergeBack`, the `gemini.agents.tryInWorkspace` command, the `tried` record and its `kept` state). Leave them, so saved agents, keybindings and the chat protocol stay as they are.
- A page that changes what its own button says must be told to draw again: fire `onDidFocus` with the agent last in front (`AgentsView.redrawChanges`). `ChangesView.show` returns early for the same agent, and the Changes panel may hold the focus itself, so neither the active tab nor `show` refreshes it. A pick from the panel's own chevron left the old label until something else redrew the panel (found in the real app on 1 December 2026).
- Before a merge that touches files with local changes, ask git which files, and never let its refusal be the message. Git refuses whenever the merge touches a file with local changes, whatever they hold. A fork copies its parent's uncommitted changes, so merging it back into the parent met those same files uncommitted and git refused with "local changes would be overwritten", shown raw and cut short (seen in the app on 1 December 2026).
- A later merge of a branch whose work was taken is refused (`takenIn`), not just discouraged. Take Changes commits the taken work on the agent's own branch too, so its copy can be cleaned up and rebuilt. That leaves the same work in two places: git would stop on "local changes would be overwritten", or bring in a second copy once the user had committed theirs.
- After a merge that leaves the agent working, move its branch to the target with a reset, not a fast-forward merge. A preview starts from where the agent's branch began (`startOf`, read from the reflog), on purpose: its changes are what it did since, whatever the checkout has out. With a stale start, a preview of the agent's next change conflicted with its own merged work in the same lines (seen in the app on 1 December 2026). `startOf` reads a reset; it does not read a fast-forward merge.
- Conflict markers a preview wrote are not the user's edit. Merging the reversal over them as if they were left a second set of markers nested in the first, and the next preview added a third (seen in the app on 1 December 2026). The apply that takes a preview back is told which files hold its markers (`ApplyOptions.unresolved`). A set of markers the user broke by hand is left to the plain merge, since whose lines are whose can't be told any more.
- To tell "merged in GitLab", compare GitLab's merged `sha` with the copy's tip (`mergedElsewhere`). The local repository cannot say: the target branch here may not have the merge yet, and a squash merge never puts the branch's commits in it. Clean Up goes by the checked-out branch for everything else, so for a merge made in GitLab it goes by that commit too (`resolved.sha`).
- A removed copy keeps its entry in the agent's record. The folder and branch name are what a new copy is made from, and the CLI's session is tied to that folder's path.
- When a bundle reaches its budget, split it by what loads together. `dist/onDemand.js` reached its budget (255,998 of 256,000 bytes, and a change had to shorten its own messages to fit). A build with esbuild's `metafile` showed nothing in it by accident: no single import, removed, freed more than 5.5 KB. Preview, merge and Verify became `dist/agentWork.js` (`src/agentWork.ts`, about 72 KB at the split), which left `dist/onDemand.js` at about 192 KB; the two share about 15 KB of git helpers, each with its own copy. The team flows (about 105 KB with what they share) are the next to move when they grow. Today's budgets are in `test/perf/budgets.test.ts`.
- A module that moves to a bundle of its own takes its state through its dependencies. `dist/extension.js` was within 6 KB of its budget before review both ways (Phase 2 of 2.0) could add to it, so an open review (`reviewSession.ts`, about 33 KB with what only it uses) moved to `dist/review.js`, and the extension bundle's budget came down to 975 KB at the time. The session imported two things that hold state, the repository lock and the folder the bundles load from; both reach it through `ReviewDeps`.

### Removing worktrees

- Stop whatever writes in a copy before removing it, and treat a failed removal as files to delete, never as a worktree to ask git about (`removeWorktree`, `test/acp/worktrees.test.ts`). `git worktree remove --force` deletes its own record of the worktree before the files, and gives up with "Directory not empty" when anything is writing in the folder (a setup script's install, an agent's running command). What it leaves is a folder with some files and no `.git`: not a worktree, so nothing that looks for worktrees finds it again.
- Spawn a command with a shell `detached`, signal the process group (`stopProcessGroup`), and wait for `close`, which comes only once every process holding the output has ended. Aborting a `spawn` with a shell ends the shell, not what it started: `npm install` carries on.
- Every "does this copy hold work" check counts with `uncommittedCount`, which passes `--untracked-files=normal` itself. With `status.showUntrackedFiles=no` in the user's git config, a copy holding only new files reads as empty otherwise. A branch whose base is itself (a fix agent on a merge request's branch) is counted against its upstream, and with no upstream the count is unknown, which reads as "has work".
- A copy's work is what it has checked out, not only its recorded branch. An agent that detaches or switches branch and commits there has commits `branch..into` never counts; `worktreeStatus` adds the commits of `HEAD` that neither has.
- A branch kept when its copy is removed holds only what was committed. **Remove, Keep Branch** commits the copy's uncommitted files to the branch first (`commitCopies`) and stops if that fails; the button reads **Commit and Keep Branch** when there is anything to commit.
- A reading taken before a question is old by the time it is answered. Clean Up keeps what each copy held when listed (`copyMark`) and compares it with the repository locked just before the removal. A notice's button (**Remove Agent and Branch** after a merge) reads the copy again and falls back to the Remove dialog.
- What GeminiCode keeps for a copy outside the copy goes when the agent does, not only when the branch does: the ref that holds a branch's approved tests (`forgetApprovedTests`, for Remove with **keep the branch**), and the line containment adds to the repository's `info/exclude`, once no contained agent is left (`forgetContainment`). Clean Up keeps both, since the agent is there and its copy can come back.
- A copy rebuilt for a thread is a new copy, so the repository's setup script runs in it again.
- Never run `git worktree prune`. It drops every worktree whose folder is away, the user's own on an unmounted drive included. Only the one missing path is forgotten (`forgetMissingWorktree`).
- A locked worktree needs `--force` twice.
- Each window knows only its own running agents. A turn marks its folder in `~/.geminicode/busy` (copyBusy.ts) for the others; a mark whose process is gone counts for nothing.
- A copy exists before its agent does, while the setup script runs. It is listed in `~/.geminicode/setups.json` meanwhile, and the next start removes the ones whose window is gone and that no agent has (setupLeftovers.ts).
- A record store hears of other windows' records. It tombstones only ids this window held and then dropped, never one it merely has not listed yet (recordStore.ts).
- A review checkout is told by its folder (`isReviewCheckout`), not by a branch named `review/`: an agent may be on any branch, and `review/` is refused in the branch box.
- Run Checks on a Branch checks out detached under `checks/`: the branch stays free for `git checkout`, and a remote-only branch gets no local one. The checkout goes with its page, or goes onto the branch when Fix starts an agent in it.
- Applying one tree over another removes before it writes. On a file system that ignores case, a rename by case alone is one file under two names.
- Applying or merging trees reads blobs only. A submodule's entry (a commit, mode 160000) cannot be carried by a file write: it is reported as not applied, by name, never dropped in silence.

### Verify

- Do not build a rule that needs every change to be seen on the "edited files" flag; compare git trees where it matters, as a result's `tree` does. A turn "edited files" only when the agent wrote them through GeminiCode's file requests (`verifyEdited`). A turn that changed files with shell commands alone reads as one that changed nothing, so Verify's after-turn run does not fire for it. A Run compares trees for this reason (`AgentRun.moved`).
- Anything that waits on Verify must be told when it comes to rest, not when a run ends. With the goal on, one failed run is followed by a turn and another run. `settled` is called only where nothing more will happen by itself, and once for a run that could not start.
- A run that was stopped (a new turn, Stop, the time limit hit while stopping) says nothing about the work: it is `stopped`, never `failed`, and the goal does nothing with it.
- A turn Verify started must not start the goal's rounds over, and the user's own prompt must. `turnStarted` tells them apart by a flag set when the failures are sent and cleared by the turn that follows.
- A command's output is the repository's and its dependencies', not the user's. It goes to the agent inside `<external source="checks">`, as a job log does, and a test that prints `</external>` cannot close the frame.
- The second pass runs in a clone of the whole folder, not in a checkout made from git. Checks need what git ignores (`node_modules`, build output, `.env`), and a tree without them fails for a reason that has nothing to do with the agent's work. The scratch copy is made with `cp -c`, which takes no space on APFS until a file is written, and its `.git` is removed so nothing a check does there reaches the agent's branch.
- The tests an agent wrote first need no checkout of the base to be shown failing. Its folder is the base plus the tests, so one pass there is the run "on the base commit", with what git ignores in place.
- The original of an approved test is the tree approved, not the base. Approved tests are new since the base: put back "as the base has them", as other protected files are, they would be deleted, and the second pass would pass for the wrong reason.
- What was approved is kept by a ref, since git collects an unreferenced tree in time. The ref is named after the agent's branch, so `removeWorktree` can delete it with the branch and nothing has to know which agent was which. A ref outside `refs/heads` may point at a tree; no commit is made.
- Accept Test Changes is Test First's approval for tests that were there before: the files as a kept tree holds them become the originals. It takes all protected files changed since the base, so the accepted tree holds Test First's approved tests too and replaces theirs as the overlay. It accepts only the tree the weakened result ran on, and turns that result into `passed` without a run: with the originals equal to the files as they are, the second pass would be the first.
- A test changed again after it was accepted leaves the result's `accepted`. Otherwise the card and the reader would say the user accepted what is there now.
- Accept Test Changes on a card with no result at hand runs the checks first and accepts nothing until the user clicks again. A Run's card is drawn from the agent's record and outlives the window; the checks' result is in memory and does not.
- A plan's named tests are left out of the overlay, not pinned: they have no contents to pin when the plan is approved. The result names them (`plannedChanged`) and the reader is told to read them. Only the user's own Approve Plan records them (`buildPlan`'s `byUser`); a coordinator's approval does not, so no agent widens what another may do to tests.
- Parse what the model writes loosely. Asked for "one path a line", the model wrote the test file on a bare line, not as a list item, and a parser that wanted a list marker read nothing. `plannedTests` takes what each line under the heading starts with; a word of prose is dropped where the paths are matched against the protected patterns.
- A Plan mode turn's plan file is the CLI's own and not the work. Counted as an edit, it made a result stale and, with `afterTurn: always`, offered the checks before anything was built. `AgentChanges.record` says whether any edit was to a file of the work, and only then is Verify told.
- Read only the report files modified since the pass started, and delete the scratch copy's before its pass. A report on disk may be an earlier run's, or the first pass's inside the scratch copy.
- A test's name is whatever the report calls it. The names kept at approval are compared as text, so a runner that names a test differently between runs shows it as "not in the report", never as passing.
- A step of a Run carries the definitions of the user's own MCP servers. ACP's `session/new` takes a folder and a list of MCP servers, nothing else. GeminiCode can choose what its own servers list for a session, and does per step; the user's servers come from the CLI's settings for the folder and can only be left out for a whole process (`--allowed-mcp-server-names`).
- A step is a fact about the agent (its record's `phase`), set before the new session opens. The team tools server lists tools per agent, not per session. A session already open hears `tools/list_changed`.
- A handoff note lists at most 30 paths or names a list, never a file's contents, and every value is kept to its line. The note is read on every call of its session, and a check's output or a ticket's title must not be able to add a paragraph of instructions.
- A handoff note gives the plan's full path. The plan a Plan mode session writes lives in that session's own folder under `~/.gemini/tmp`, and a later step is another session.
- `riskyCommand.ts` and `configuration.ts` stay in the extension's own bundle; the runner asks the host for them. Importing them added 8 KB to the bundle Verify loads from (`dist/agentWork.js`) and a second copy of the settings' state.

### Prompts and tools the model reads

- A session's tool list keeps one order and the same words for its whole life. Gemini reuses what it has already read of a request's start (its implicit cache), and the tools a session is offered come before the chat. Each server builds its list from a fixed table, never from the order tools were connected in (`test/acp/toolListStability.test.ts`). The one planned change mid-session is the team tools appearing for an agent that first needs them.
- What changes from turn to turn (the shared page, a design note, a job's log, a check's output) goes in the turn, before the ask. Nothing GeminiCode adds carries the time or git's state.
- Long context first, the ask last (`turnContent.ts`, `mrFixPrompt`, Verify's `failurePrompt`): the model acts on the last thing it read about what came before it. Bump `promptVersions.ts` with each such change, so a benchmark result says which wording it measured.
- An agent asked to read or to fix something small says so in its prompt, or it does far more. A reader of a two-line change handed the reading to the CLI's `codebase_investigator` subagent, twice, four minutes each time, and had no findings after ten; told to read the diff and the files itself (`readItYourself`), the same review took 85 seconds. A fixer of two one-line review comments ran a formatter over the whole repository and took eleven minutes; `smallestChange` keeps it to the lines named and to the checks that cover them. Both are in `teamFlowLogic.ts`.
- Do not shorten a tool description without a run that shows the shorter one costs nothing. They are long on purpose: each sentence is there because an agent got something wrong without it.
- A change to GeminiCode's own prompt assembly or tools is tested for what it sends, and judged in use. The benchmark talks to the CLI directly, so it measures the CLI's settings and a model, not those.

### Packages and lint

- The repository installs with pnpm, which upstream moved to in 1.146. `extensions/gemini` is a pnpm install root of its own, not a member of upstream's workspace: `separateRoots` in `build/npm/dirs.ts` names it, and its `pnpm-workspace.yaml` is what makes pnpm stop there instead of walking up to the root's. As a workspace member its packages would sit in upstream's `pnpm-lock.yaml`, and every upstream move would conflict in a file nobody can merge by hand.
- Declare every package the extension uses in its own `package.json`. pnpm links only the packages a `package.json` names, so what npm let the extension reach through a parent folder has to be declared: `typescript` (its `tsc` came from `extensions/node_modules/.bin`) and `entities` (the webview build points esbuild at its decoder by path).
- Bundling needs the `vscode-extensions` workspace member installed, not only the extension's own root. The extension's two esbuild scripts import upstream's shared helpers (`extensions/esbuild-*-common.mts`), which load esbuild from `extensions/node_modules`. Gemini CI's Checks job installs both.
- Lint is oxlint, run through `build/oxlint.ts`, with the rules of `eslint.config.js`. The fork's two blocks there (its file header, and no `vscode` import under `src/acp`) run as they are. Any problem fails the run; there is no separate warning budget.
- A reduced install for lint needs `vscode-eslint-plugin-local`, `copilot-chat` (its own rules import `picomatch`) and `markdown-language-features` (the fork's files there) besides the root. oxlint loads every rule file the configuration names before it looks at one file, and reads the tsconfig of a folder linted with type information. Without those packages lint fails with a missing package or "Invalid tsconfig" before it checks anything.
- A file the fork adds beside upstream's gets a `gemini` name. Upstream added its own `build/lib/test/nodeCompileCache.test.ts` at a path the fork had added first, and copying the fork's files over the new tag would have replaced it without a word. `upstream-series.sh apply` keeps upstream's file at such a path and names it with the patches to resolve.

### Checks, hooks and CI

- When adding a check, break its input once and watch it fail, in the job that will run it. A check that cannot fail is worse than none, and each of these passed for months: a step under `continue-on-error` whose first command had a wrong path, so nothing after it ran; a loop over `$(git rev-list ...)`, which is empty when git fails; a comparison guarded by "when the tag is here" in a job that never fetched the tag. Keep "report only" to the one command that is a report, in a step of its own.
- When CI gains a step that fails the job, add it to `ci-checks.sh` in the same change. A step CI runs and `ci-checks.sh` doesn't is found only after the push. `knip.json` against the bundlers' entries was one: a new page's script failed CI's Checks job on a branch whose full local checks had passed.
- What the pre-push hook checks and what CI checks are one list (`gemini/scripts/ci-files.sh`), read by both. Two copies of a file list drift the first time one is edited.
- `GEMINI_CLI_PATH` set and resolving to nothing fails the real-CLI tests, in CI or not. Skipped instead, `bundled` after a CLI bump, before `bundle-cli` ran, gave a green run that ran none.
- The installed hooks are shims that run the tracked ones, so the branch that is checked out brings its own rules. A hook copied into `.git/hooks` is a snapshot.
- Keep any new step that needs a secret out of the job that runs `pnpm install`. The release's build job has no secrets and a read-only token; signing and publishing are a second job that takes the app as an artifact and installs only `build/`'s tools without lifecycle scripts.
- On `main` each commit is a concurrency group of its own. GitHub keeps one waiting run per group: with one group for `main`, a third merge dropped the second's waiting run, and that commit could never be tagged.
- A pull request's workflow holds only jobs its change can fail. Ten rows showed on every pull request, and six said nothing about it: the real-CLI tests against the bundled CLI ran twice (Checks runs them too), `latest` and `preview` test a CLI release and not the change, the macOS job was always skipped there, and the Snyk job passed without scanning for want of its secret. Such jobs go to a workflow with its own trigger (a schedule, a push to `main`, a `paths` filter), where a skipped job leaves no row. `gemini-release.yml` finds jobs on a commit by name, whatever workflow ran them; the ruleset on `main` names its required checks too, so change it with the job.
- The site checks' tools are installed from a lockfile (`gemini/site/checks/`), since they gate the site's deploy. The root `.gitignore` leaves lockfiles out, so that folder has its own.
- Run `git update-index -q --refresh` before `git stash create`. `git stash create` exits 1, with nothing printed, the first time it runs after a tracked file's times changed without its content changing (a `touch`, a copied repository): it sees the stale index entry, starts a stash and finds nothing to put in it. After the refresh it exits 0. The tests' copied repositories refresh the index for that reason.
