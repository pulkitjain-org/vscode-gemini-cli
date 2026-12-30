# Settings

Every GeminiCode setting, in the sections of the [Settings page](helpers.md) (**Gemini: Settings**), which gives each one a switch, a picker or a field. VS Code's own Settings editor lists them too, under `gemini`. The Settings page also sets [a few of the Gemini CLI's own settings](helpers.md#gemini-cli-settings).

A setting in a workspace's settings applies only to that folder, and is shared with everyone who opens it when the folder's `.vscode/settings.json` is checked in. Settings marked *machine* are set per Mac, never by a workspace.

<!-- Generated from extensions/gemini/package.json by `node scripts/settings-doc.mts` in extensions/gemini. Edit the descriptions there. -->

## Account

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.projectId` *(restarts the agent)* | empty | The Google Cloud project the agent bills to, by its ID (such as `my-project-123`), not its number. It is passed to the CLI as `GOOGLE_CLOUD_PROJECT`. |
| `gemini.cli.checkForUpdates` *(machine)* | on | Once a day, check the npm registry for a newer Gemini CLI and offer to install it. Nothing installs without your click. |
| `gemini.app.checkForUpdates` *(machine)* | on | Every few hours, check the GeminiCode download page for a newer GeminiCode and say so. GeminiCode downloads nothing itself. |
| `gemini.cliPath` *(machine)* *(restarts the agent)* | empty | A `gemini` executable or a CLI's `bundle/gemini.js` to run instead of GeminiCode's own copies. |
| `gemini.cli.version` *(machine)* *(restarts the agent)* | empty | Which of GeminiCode's own Gemini CLI copies to run, such as `0.71.1`. Empty runs the newest. |
| `gemini.cli.registry` *(machine)* | empty | The npm registry GeminiCode installs its Gemini CLI copies from, such as your organisation's mirror; empty uses the public one. It must be an `https` address without credentials, and downloads are still checked against its SHA-512 checksums. |
| `gemini.agents.startEarly` *(machine)* | on | Start the Gemini CLI as soon as GeminiCode opens, once you have signed in, so the first prompt does not wait for it. It uses about 230 MB of memory before the first chat. |

## Agents

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.agents.defaultMode` *(machine)* | Default (`default`) | The approval mode new agents start in; while it is not set, the Gemini CLI's own `general.defaultApprovalMode` applies. A mode that ``gemini.approval.allowAutoEdit`` or ``gemini.approval.allowYolo`` turns off falls back to Default. Choices: Default (`default`), Auto Edit (`autoEdit`), Plan (`plan`), YOLO (`yolo`). |
| `gemini.agents.ownBranch` *(machine)* | off | Start every new agent in a Git repository on its own branch, in its own copy under `~/.geminicode/worktrees`, so agents never edit the same files. Off, agents work in the workspace folder, and **On a branch** on Home does this for one agent. See [Agents on their own branch](agents.md#agents-on-their-own-branch). |
| `gemini.agents.branchDefaults` | empty | Defaults for every agent started on a branch, by New Agent on Its Own Branch, Fork and New thread: `prefix` for the branch name (`gemini/` unless set), `model`, and `planFirst`. A project's own defaults override it for its threads. Set those under **Defaults for new threads** in the project's settings. |
| `gemini.agents.worktreeSetup` *(machine)* | empty | A shell command run in each new agent's copy of the repository before the agent starts, such as `npm ci && cp "$GEMINI_SOURCE_REPOSITORY/.env" .`; empty runs the repository's own `.gemini/worktree-setup.sh` if it has one. It runs only in trusted workspaces, and only your user settings can set it. Before a repository's script runs the first time, GeminiCode shows it and asks; the command can use `GEMINI_SOURCE_REPOSITORY`, the repository the copy came from, to copy files Git doesn't carry. |
| `gemini.agents.idleCopyDays` *(machine)* | `7` | After this many days unused, an agent's copy that still holds changes nobody took is listed on Home under Untaken work, with Take, Keep and Remove. `0` lists none. |
| `gemini.agents.allWorkspaceFolders` *(machine)* *(restarts the agent)* | off | Let every agent read and edit all folders of a multi-root window, not only the folder it works in. |
| `gemini.projects.enabled` *(machine)* | on | Offer Projects: a project chat whose coordinator splits work into threads, each an agent on its own branch, shown as cards you can open, try in your workspace and keep. Off, New Project and the Projects section are hidden. |
| `gemini.projects.maxRunningThreads` *(machine)* | `4` | How many of a project's threads may work at once; a thread started beyond it waits for a running one to finish. Above 90% of today's Gemini quota, new threads wait too, until the reset or **Start Anyway**. |
| `gemini.verify.maxRounds` *(machine)* | `2` | With **Keep going until checks pass** on, how many times in a row a repository's failed checks are sent back to an agent before it stops and waits for you; each round is an ordinary turn. `0` never sends them by itself. |
| `gemini.debugMode.enabled` | off | Let agents enter Debug mode: they collect evidence from the running program with logpoints, snapshot breakpoints and marked lines GeminiCode writes and removes, and edit only once it confirms a cause. It adds Debug with Gemini to an agent's More menu and the chat's + menu, and Ask Gemini Why to failed tests. |

## Permissions and safety

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.approval.allowAutoEdit` *(machine)* *(restarts the agent)* | on | Offer the Auto Edit approval mode, which applies the agent's file edits without asking. |
| `gemini.approval.allowYolo` *(machine)* *(restarts the agent)* | off | Offer the YOLO approval mode, which runs every tool, shell commands included, without asking. |
| `gemini.tools.allowShell` *(machine)* *(restarts the agent)* | on | Let the agent run shell commands; each still asks first unless YOLO is on. |
| `gemini.tools.denyEnvironmentCommands` *(machine)* *(restarts the agent)* | on | Block the shell commands that print the environment (`env`, `printenv`, and `set` or `export` alone), which would show an agent any token a server passes through it. |
| `gemini.mcp.allowedServers` *(machine)* *(restarts the agent)* | empty | The only MCP servers agents may use, besides GeminiCode's own; empty leaves it to the CLI's `mcp.allowed` setting, and a name here outranks any repository's settings file. |

## Chat

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.chat.sendWith` *(machine)* | Return (`enter`) | Which key sends a message in the chat's composer; the other one adds a line. Choices: Return (`enter`), ⌘Return (`cmdEnter`). |
| `gemini.chat.foldFinishedWork` *(machine)* | on | Fold each finished turn's thoughts and steps under one line, with the files it changed and any failed step kept in sight. Off, every step shows as it happened. |
| `gemini.chat.runCommands` *(machine)* | Ask when risky (`askWhenRisky`) | Offer Run on a reply's shell blocks, which runs the command in the agent's terminal, in its folder. Commands that delete work, force-push, run as root, download, write a disk or write outside the folder ask first, as do blocks of several commands. Choices: Ask when risky (`askWhenRisky`), Always ask (`alwaysAsk`), Off (`off`). See [Run a command from a reply](terminal.md#run-a-command-from-a-reply). |
| `gemini.chat.reactions.enabled` *(machine)* | on | React to Gemini's replies with an emoji (👍 goes ahead, 👎 stops and asks what to change, ❓ asks for a simpler explanation, ❤️ is a thanks), and let Gemini react to your messages when it has something to add. Off hides the reaction button and chips. |
| `gemini.chat.reactions.meanings` *(machine)* | empty | What an emoji reaction asks Gemini to do, by emoji, such as `{ "🚀": "Go ahead, then commit." }`; an entry changes a built-in meaning or adds one. Only your own settings are read, never a workspace's, as a meaning is an instruction to Gemini. |
| `gemini.inlineEdit.enabled` *(machine)* | on | Allow quick requests to a fast Gemini model, without an agent, with the sign-in the Gemini CLI saved: inline edit (⌘I on a selection), Write Commit Message with Gemini, Enhance Prompt and side questions. |
| `gemini.inlineEdit.model` *(machine)* | `latestFlash` | The model quick requests use: `latestFlash`, the newest Flash model the installed Gemini CLI knows (or the one before it when your account can't use it yet); `sameAsChat`, the model last picked in chat; or a model name such as `gemini-2.5-pro`. Side questions and Enhance Prompt use it too; with a sign-in that can't make quick requests, a session on the Gemini CLI answers instead. |

## Notifications and window

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.notifications` | Every finish and every wait (`all`) | System notifications while GeminiCode is in the background: when an agent needs your permission, and also when one finishes. The Dock icon counts the agents waiting either way. Choices: Every finish and every wait (`all`), Only when an agent needs you (`needsYou`), Off (`off`). On macOS, GeminiCode asks the system for permission the first time. |
| `gemini.keepAwake` *(machine)* | on | Keep the Mac from sleeping while any agent is working, and no longer. The display can still sleep. |
| `gemini.home.openOnStartup` *(machine)* | on | Open Home in front of your restored tabs every time GeminiCode starts. Off, Home shows when no tab is open in the Agents layout, or from the Agents pane. |
| `gemini.layout.showAgentsInNewWorkspaces` *(machine)* | on | Show the Agents pane, with the agent's Changes below it, the first time a workspace opens. Afterwards the layout you arrange is kept. |
| `gemini.usageMeter.enabled` *(machine)* | on | Show today's Gemini quota use in the Gemini status bar item and the chat's usage popover, read every 10 minutes at most with the sign-in the Gemini CLI saved. It works with a Google sign-in only. |

## Browser

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.browser.enabled` *(machine)* | on | Let agents open and use a page in the GeminiCode browser, to check the web app they work on; each agent gets a tab of its own, marked as theirs. Applies to agents started afterwards. |
| `gemini.browser.allowOtherSites` *(machine)* | on | Let agents open sites other than this machine's (`localhost`, `127.0.0.1`, files), after asking you once per site. Off, agents can only open local pages. |
| `gemini.browser.keepSignIns` *(machine)* | off | Keep the cookies and storage of agents' browser pages between sessions, per workspace, so agents stay signed in to the sites they use. Off, their pages forget everything when GeminiCode quits; either way they never share your own pages' storage. In remote and untrusted windows, or when `workbench.browser.dataStorage` keeps your own pages' data per workspace, agents' pages stay in memory whatever this says. |
| `gemini.browser.allowedOrigins` *(machine)* | empty | The only sites agents may open in the GeminiCode browser, such as `http://localhost:*` or `https://*.example.com` (`*` allows all); empty allows every site the other browser settings allow. You can still open any site yourself. |

## Index and docs

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.index.enabled` *(machine)* | on | Keep an index of the code in each folder agents work in, with the documentation you attach, so agents search it in one step instead of file by file; it stays on this machine, in `~/.geminicode/index`. Applies to agents started afterwards. The tools are `code_search`, `find_symbol`, `related_files`, `repo_map` and `docs_search`; see [Workspace index and docs](agents.md#workspace-index-and-docs). |
| `gemini.index.buildOn` *(machine)* | When an agent starts (`agentStart`) | When a folder's index is first built. After that it is kept up to date as files change, whichever you pick. Choices: When an agent starts (`agentStart`), When the workspace opens (`workspaceOpen`), Manually (`manual`). |
| `gemini.index.include` | empty | Files to index even though they would be left out, in `.gitignore` syntax, such as `src/generated/**` or `docs/large-spec.md`. Secret files such as `.env` and files with binary content are never indexed. **Index Anyway** on the Index & Docs tab adds a file here for you. |
| `gemini.index.exclude` | empty | Files and folders to leave out of the index, in `.gitignore` syntax, such as `fixtures/` or `**/*.snap`. Files git ignores, `.geminiignore` entries, secret files, binaries and lock files are always left out. |
| `gemini.index.maxFileSizeKb` *(machine)* | `1024` | Files larger than this, in KB, are left out of the index. ``gemini.index.include`` can still add one, up to 16 MB. |
| `gemini.docs.enabled` *(machine)* | on | Let you attach documentation from the web to a folder's index, for agents to search with `docs_search`. Pages are fetched from this machine, through its network settings. |
| `gemini.docs.allowedDomains` *(machine)* | empty | The only sites documentation may be fetched from, such as `react.dev` or `*.example.com`. Empty allows every site. |

## Team tools

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.team.openMergeRequestsIn` | GeminiCode's browser (`geminicode`) | Where a merge request opens when you click it on Home, in the merge request panel or in a team page. **Open in GitLab** in a card's menu always uses the default browser. Choices: GeminiCode's browser (`geminicode`), Default browser (`browser`). |
| `gemini.team.runTeamServers` *(machine)* | off | Run the tools' own MCP servers for the team tools' calls: Jira's, GitLab's and SonarQube's in Docker at pinned versions with your keychain tokens, and Snyk's from your Snyk CLI. Each stops when idle, and calls go to the tool's API while one is starting. Jira's and GitLab's servers start when an agent's session opens, the others on their first call. |
| `gemini.figma.viewports` | empty | The screen sizes **Add Figma Design** asks a frame for, such as `["Mobile", "Tablet", "Desktop"]`; empty uses XS, S, M and L. A repository's `figma.viewports` in `.gemini/geminicode-tools.json` outranks it. |

## Storage

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.audit.keepDays` *(machine)* | `90` | How many days of the audit log to keep; older days are removed in the background after GeminiCode starts. At least 7 days are kept, and `0` keeps everything. The Storage section of Settings' Storage & Audit tab sets it too. |

## Developer

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.developer.showTools` *(machine)* | off | Show the tools for working on GeminiCode itself: commands such as Run Benchmark, Record Performance Trace and Check Agent Connection in the Command Palette, the status bar menu's trace and benchmark entries, Settings' Measure buttons and Home's startup card. |

## Renamed and removed

These names are still read for a release, so nothing you set is lost; the editor marks them.

| Setting | What happened |
| --- | --- |
| `gemini.storage.keepLogsDays` | Renamed to gemini.audit.keepDays in 1.7, since it keeps the audit log only; this name is read until 1.8. |

## When a change applies

A change to a setting marked *restarts the agent* restarts it once no turn is running, or at once when the change takes a permission away or changes `gemini.mcp.allowedServers`. Open agents resume their sessions. "Applies to agents started afterwards" means running agents keep what they had. Every other change applies at once.
