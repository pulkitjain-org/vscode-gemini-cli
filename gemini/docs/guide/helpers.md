# The Settings page

**Settings** is one page for everything you can set. It lists every GeminiCode setting, each with a switch, a picker or a field, and below them what every agent loads when it starts. Open it with **Gemini: Settings**, from Home's gear menu (**Customize**), the **Gemini** status bar item's menu, or the Agents pane's **...** menu. Opening the page never starts the Gemini CLI.

Four pages share a row of tabs at the top:

- **General** is this page.
- **Index & Docs** is the [workspace index and docs](agents.md#workspace-index-and-docs).
- **Connections** is where you connect your [team tools](team-tools.md).
- **Storage & Audit** shows how much space GeminiCode's data takes, cleans up what nothing needs, and holds the [audit log](team-tools.md#audit-log).

Clicking a tab opens that page in place of the one you were on, so the editor keeps one tab for all four, with a title such as "Settings: Connections".

A side index jumps to each section of the General page: Account, Agents, Permissions and safety, Chat, Notifications and window, Browser, Index and docs, Team tools, Gemini CLI, What agents load, Storage and Developer. Below those it links to the other three pages.

Search covers every section. Each section keeps its advanced settings behind a **Show Advanced Settings** line, and deprecated settings show only in search results. A setting's menu (**...**) has **Copy Setting ID** and, once you have changed the setting, **Reset to Default**. The full list of settings, with their defaults, is in [Settings](settings.md).

The rest of this page of the guide is about the parts of Settings that GeminiCode shares with the `gemini` command in your terminal. **What agents load** holds the MCP servers, skills, subagents, hooks and extensions, each with a switch, and memory and rules. Your trusted folders are under **Permissions and safety**, and a few of the Gemini CLI's own settings under **Gemini CLI**.

![Settings with the context per model call, MCP servers, skills each with a switch, hooks, extensions and memory](../../site/media/docs/project-helpers-dark.webp)

A change under What agents load applies to agents started afterwards. To apply it to running agents, choose **Restart Agent** in the menu at the top of the page; it asks first while agents are working.

## Context per model call

Every step an agent takes is a model call, and each call sends the same context before your prompt: the Gemini CLI's own instructions and tools, your project's `GEMINI.md` and the files it imports, the skills list, and the tool definitions of every MCP server. On a large team project this can be over 60,000 tokens, which makes each step slower and uses more of your quota.

**Measure** shows how much each part costs: the total, a bar of the parts, and each MCP server's share beside its switch further down. The button shows when `gemini.developer.showTools` is on. Measuring sends one short prompt per part to the lightest Gemini model, and those prompts count against your quota, so it runs only when you ask. The result is kept until you measure again. The Memory list shows each file's size in characters, counting the files it imports.

When a part is heavy, the page says what you can do about it:

- **An MCP server with many tools.** A server's tools cost the same on every call, whether the agent uses them or not. Turn the server off with its switch when agents don't need it, or list only the tools they use in its `includeTools`.
- **Long context files.** Rules needed only for some tasks can move into skills, which load only when a task calls for them.

## MCP servers

The page lists the MCP servers in your personal `~/.gemini/settings.json` and in each open folder's `.gemini/settings.json`. A project's servers load only once you trust its folder.

Each server has a switch. It does the same as the CLI's `/mcp enable` and `/mcp disable`, so the terminal sees the change too.

- **Add Server** asks for a name and the command that starts the server, or its URL, and adds it to your personal settings.
- **Sign In**, on a server reached by URL, runs the CLI's `/mcp auth` in a terminal, which opens your browser. Type `/quit` when it's done and restart the agent.

When a server can't start, GeminiCode shows a warning that names the server and the reason, with **MCP Servers**, which opens this page, and **Show Log**. The page marks the server too. For a server reached by URL that doesn't answer, the warning asks you to check that it is running.

A server that starts with no tools and lists them later is working, and gets no warning. GeminiCode's own servers start that way for an agent whose task doesn't need them yet, and they stay connected however long a chat sits idle.

## Skills

Skills are folders with a `SKILL.md` that teaches Gemini a task, such as cutting a release. The page lists your own (`~/.gemini/skills`) and each project's (`.gemini/skills`, and `.agents/skills` in both places). **New Skill** makes one from a template and opens it.

Gemini loads a skill by itself when a task calls for it. To use one right away, pick it from the `/` menu. Each skill has a switch, like the CLI's `/skills enable` and `/skills disable`, and a skill that is off leaves the `/` menu.

## Subagents

Subagents are the Gemini CLI's custom agents: a Markdown file with a name, a description and the instructions the subagent works by. An agent hands one a task and gets its report back, which keeps the reading and the dead ends out of the agent's own conversation.

The page lists your own (`~/.gemini/agents`) and each trusted project's (`.gemini/agents`). **New Subagent** asks whether it is yours or the project's, then for a name and what it is for, makes the file from a template and opens it. Everything else (the tools it may use, its model, its instructions) is edited in the file. The CLI's built-in subagents and remote agents are not listed.

To use one, type `@` in a chat and pick it from the **Subagents** group, or type `@name` yourself: the message goes with an instruction to hand the task to that subagent. Agents also hand work over by themselves when a task matches a subagent's description. Handing work to a subagent is allowed without asking in Default, Auto Edit and YOLO, as in the CLI's terminal interface; what the subagent then does asks as usual.

On the page, a subagent has:

- **The switch** turns a subagent off for every agent, like `agents.overrides` in the CLI's settings. One that is off leaves the `@` menu.
- **Needs approval.** A project's subagent comes from the repository, so agents do not load it until you press **Approve**, and again whenever its file changes. Read the file first: it becomes instructions an agent follows.
- **Not loaded.** A file the CLI would refuse shows why, such as a missing description or a key the CLI does not know.

A change reaches agents when the agent process restarts, which the page offers.

## Hooks

Hooks are commands the CLI runs at set points: before or after a tool, when a turn starts or ends, and so on. Each has a switch. **Add Hook** asks when it runs, which tools it applies to, the command and whether it's yours or the project's. A project's hooks run only in trusted folders.

## Extensions

**Extensions** lists the Gemini CLI extensions installed, with a switch for each. **Install**, **Update** and **Uninstall** run the CLI's installer in a terminal, because it shows a security warning and may ask questions.

## Memory and rules

**Memory** lists the `GEMINI.md` files the CLI loads for the folder, including those in subfolders and extensions. **Add Memory** adds a line to your own or the project's `GEMINI.md`. The page also opens or creates your project's rules (`GEMINI.md`, or the name in `context.fileName`) and your personal rules (`~/.gemini/GEMINI.md`). Home's [Lessons](agents.md#lessons) card proposes rules for both from what recurs.

## Trusted folders

**Trusted Folders** lists every rule in the Gemini CLI's trust file, `~/.gemini/trustedFolders.json`, in plain words:

- **Trusted**, with the branches of the repository's agents.
- **Trusted, with subfolders**, naming the repositories inside.
- **Never trust**.

A rule added in the terminal or by hand says so. GeminiCode's own two rules show too and can't be removed: its project coordinators' folder is **Trusted by GeminiCode**, and merge request checkouts are **Never trusted**.

**Trust Folder...**, **Trust a Parent Folder...** and **Never Trust a Folder...** each add a rule, and **Remove** deletes one. Changes go to the [audit log](team-tools.md#audit-log), and agents pick them up once they finish their current work. [Folder trust](review.md#folder-trust) explains what trusting a folder allows.

## Gemini CLI settings

The **Gemini CLI** section sets nine of the CLI's own settings, in your personal `~/.gemini/settings.json`:

| On the page | Setting | Default |
| --- | --- | --- |
| Default approval mode | `general.defaultApprovalMode` | Default |
| Allow for all future sessions | `security.enablePermanentToolApproval` | Off |
| Plan with Pro, build with Flash | `general.plan.modelRouting` | On |
| Send usage statistics | `privacy.usageStatisticsEnabled` | On |
| Keep saved chats for | `general.sessionRetention` | 30 days |
| Wait for the model to start answering | `model.requestTimeoutMs` | 60 s |
| Compress the chat at | `model.compressionThreshold` | 50% of the context |
| Tries for each request | `general.maxAttempts` | 10 |
| Most of one tool result the model reads | `tools.truncateToolOutputThreshold` | 40,000 characters |

**Default approval mode** offers Default, Auto Edit and Plan, never YOLO. When `gemini.agents.defaultMode` is set, it decides instead, and the page says so.

The last four tune how the CLI talks to the model. GeminiCode leaves them at the CLI's defaults until you choose otherwise.

- **Wait for the model to start answering.** Raise it when requests that think for a long time end in a timeout and a retry.
- **Compress the chat at.** Lower, and the CLI summarises the chat sooner, so each request sends less. Higher keeps more of the chat word for word.
- **Tries for each request.** Fewer tries fail a turn sooner when the service is struggling.
- **Most of one tool result the model reads.** A longer result is saved to a file, and the model gets its start and end with the file's path.

Choosing the default takes the key out of the file, so a later CLI's own default applies. To see what a value is worth on your team's tasks, run the [benchmark](../../bench/README.md#variants) with and without it.

A project's `.gemini/settings.json` can override these, as in the CLI. GeminiCode edits a settings file in place and keeps its comments, as the CLI does. A file that isn't valid JSON is never rewritten: GeminiCode opens it at the right place so you can make the change yourself.

GeminiCode's own settings are listed in [Settings](settings.md).
