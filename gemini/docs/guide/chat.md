# Chat and prompting

You work with an agent by talking to it. Each agent has a chat: you write what you want, attach whatever it should look at, and read its replies as it works. The composer at the bottom is where you write, attach files, and pick the mode and the model; most of what it offers sits in its **+** menu.

![The composer's + menu with Fork, the modes, Files, Context, Follow the agent, Open Terminal and the team tools](../../site/media/docs/plus-menu-dark.webp)

## The + menu

The **+** button at the bottom left of the composer opens the menu. Type in it to search. It holds:

- **Fork**: start a new agent from this conversation (`/fork`). See [Fork an agent](agents.md#fork-an-agent).
- **Mode**: Default, Auto Edit and Plan. See [Approval modes](review.md#approval-modes).
- **Files**: attach files or images from anywhere.
- **Use team tools**, while a team tool is connected and this agent doesn't have them yet: gives the agent Jira, GitLab and your other connected tools for the rest of its life. A ticket, merge request, page or design in a message or an attachment does the same by itself. Until then, the agent's model calls carry none of the tools' definitions. See [Team tools](team-tools.md#in-chat).
- **Context**: attach workspace files with `@`.
- **Follow the agent**: a switch that opens each file the agent reads or edits.
- **Open Terminal**: the agent's own terminal, in its folder. See [Terminal](terminal.md).
- **Debug with Gemini**, while `gemini.debugMode.enabled` is on: describe a bug, and the agent collects evidence from the running program before it fixes anything.
- **Open Merge Request**, with GitLab connected: the Open Merge Request page for the agent's branch.
- **From your tools**, for the tools you connected: **Jira ticket**, **GitLab merge request or issue**, **Figma Design...** and **Confluence page**. See [Team tools](team-tools.md).
- **Model**: the models the terminal's `/model` lists, in the same order.
- **Usage and quota**: how full the chat is, what each turn carries, and today's quota. See [Usage and quota](#usage-and-quota).
- **Skills and commands**: the same list as typing `/`.

A new agent starts in the mode `gemini.agents.defaultMode` sets, or in the Gemini CLI's own `general.defaultApprovalMode` when you haven't set it. The menu adds YOLO once you turn on `gemini.approval.allowYolo`, and drops Auto Edit when you turn off `gemini.approval.allowAutoEdit`. A mode other than Default shows as a chip beside **+**: click it to change the mode, or click its × to go back to Default.

In a trusted folder that is a Git repository with at least one commit, Auto Edit carries a **Recommended here** tag. In that mode edits apply at once and you review them with Keep and Undo, while commands ask first. The tag is a suggestion: it never switches the mode for you.

The model you pick is the one every new or reopened agent starts on, in every window. Until you pick one, agents start on the newest Flash model. The model also shows on the button beside Send, which opens the same list. **Set as Default for the CLI**, the list's last row, saves the model as the one the Gemini CLI itself starts on (`model.name` in `~/.gemini/settings.json`), as the terminal's `/model` dialog does, so a `gemini` started in a terminal uses it too.

From the keyboard:

| Keys | Command | What it does |
| --- | --- | --- |
| <kbd>⇧Tab</kbd> or <kbd>⌘.</kbd> | **Gemini: Cycle Approval Mode** | Steps to the next mode, as <kbd>⇧Tab</kbd> does in the Gemini CLI. It skips YOLO, and skips Plan while a turn runs. |
| <kbd>⌘Y</kbd> | **Gemini: Toggle YOLO** | Turns YOLO on or off. |
| <kbd>⌥⌘.</kbd> | **Gemini: Switch Model...** | Opens the model list. |
| <kbd>⌃⌘I</kbd> | **Gemini: Focus Chat** | Puts the cursor back in the message box. |

On Windows and Linux, Ctrl takes ⌘'s place, and **Focus Chat** is <kbd>Ctrl+Alt+I</kbd>.

## Attaching context

Type `@` in the composer, or choose **Context** in the **+** menu, and keep typing to find what you want. The list has a group for each kind of thing:

- **Subagents**, first in the list: the [subagents](helpers.md#subagents) that agents in this folder load. Picking one writes `@name` into the message, which is then sent with an instruction to hand the task to it.
- **Workspace files**: the agent gets a link and reads the file itself, unsaved changes included.
- **Folders**, below the files: the folders the matching files are in. The agent reads every file in the folder.
- **Symbols**: functions, classes and other definitions from the [workspace index](agents.md#workspace-index-and-docs), attached as their lines (up to 400). The group shows only while the index is on and built.
- **Workspace**: **Problems** (the folder's errors and warnings from the Problems view), **Uncommitted changes** (the diff against the last commit, new files included) and **Last terminal command** (the command that finished last in the agent's terminal, else in the terminal in front, with its output). Each row shows only when it has something to send.

You can also attach from where you are working:

- **The selection.** <kbd>⌘L</kbd> (**Add Selection to Chat**) attaches the editor selection with its line numbers, to the agent in front or to a new agent.
- **Fix with Gemini.** The light bulb on any error or warning in the editor offers **Fix with Gemini**. It attaches the problem and the ten lines either side of it to the agent in front, or to a new agent, ready for you to add a word and send.
- **Files from anywhere.** Choose **Files** in the **+** menu, paste, or drop files from Finder. Hold <kbd>⇧</kbd> when you drag from the Explorer.
- **Your team's tools.** Paste a Jira key, a GitLab merge request or a Figma link, or pick from **From your tools** in the **+** menu, where **Figma Design...** attaches a design as one frame link per screen size. See [Team tools](team-tools.md#in-chat).

How a file travels depends on where it is. A file inside the workspace goes as a link, as with `@`. From outside it, text and code files up to 1 MB go with their contents, and images and PDFs up to about 7.5 MB go inline. Any other file goes as a link, and the CLI asks once before it reads it.

The agent can't read secret files, such as `.env` and private keys, or git-ignored files.

GeminiCode has no inline (ghost text) completions while you type. Gemini changes code in the editor through the agents, inline edit and **Fix with Gemini**.

## Slash commands and skills

Type `/` at the start of the composer, or choose **Skills and commands** in the **+** menu, to list the commands under a heading for each source: GeminiCode's first, then your team's, the skills, and the Gemini CLI's. Keep typing to filter, then press <kbd>Tab</kbd> or <kbd>Enter</kbd> to complete the name and add arguments.

Some of GeminiCode's commands are Gemini CLI commands that GeminiCode runs itself, under the names the terminal uses:

| Command | What it does |
| --- | --- |
| `/resume` (also `/chat`) | Lists the CLI's saved sessions for this folder and restores the one you pick. |
| `/rewind` | Goes back to before one of your messages. See [Rewind](review.md#rewind). |
| `/plan [goal]` | Switches to Plan mode, and sends the goal if you give one. `/plan copy` copies the latest plan. |
| `/compress` | Summarises the older work. See [Compress](#compress). |
| `/context` (also `/stats`) | Shows what each turn carries. See [Usage and quota](#usage-and-quota). |
| `/permissions trust` | Opens the folder trust dialog. |

Two are GeminiCode's alone: `/btw` asks a [side question](#side-questions), and `/fork` forks the agent. The CLI's other commands, such as `/init`, `/memory` and `/restore`, go to the CLI and run there.

Team commands are TOML files in `.gemini/commands/` in the workspace, or in `~/.gemini/commands/` for your own; when both have a command of the same name, the workspace's wins. They use the Gemini CLI's own format, so the same files work in the terminal. `git/commit.toml` becomes `/git:commit`.

```toml
description = "Review a file for bugs"
prompt = "Review {{args}} for bugs and suggest fixes."
```

In a team command, `{{args}}` is replaced by what you typed after the name, `@{path}` puts a file's text in the prompt, and `!{command}` puts in the output of a shell command run in the agent's folder. Before any `!{command}` runs, GeminiCode lists the commands and asks. With `gemini.tools.allowShell` off, a team command that runs shell commands doesn't send.

Skills are folders with a `SKILL.md`, in `.gemini/skills/` or `.agents/skills/` in the workspace, or in `~/.gemini/skills/` or `~/.agents/skills/` for your own. Picking one asks the agent to load it, with what you typed after the name as the task.

## Enhance prompt

Write what you want in plain words, then click **Enhance** at the end of your text, or press <kbd>⌥⌘E</kbd> (<kbd>Ctrl+Alt+E</kbd> on Windows and Linux). Gemini rewrites the draft as a clearer prompt: what to do, where, and how to tell it's done, with a short list of open questions where your draft leaves something unclear.

![A short request rewritten by Enhance into a precise prompt](../../site/media/showcase-enhance-dark.webp "clip")

The rewrite replaces your draft as Gemini writes it. **Cancel** or <kbd>esc</kbd> stops it and leaves your draft as it was, and afterwards **Revert** (or <kbd>⌘Z</kbd>) puts your draft back. Nothing goes to the agent until you press Send, so you can use Enhance while the agent is busy.

![Before: a draft in plain words, with Enhance at its end](../../site/media/enhance-before-dark.webp)

![After: the draft rewritten as a precise prompt naming the files and the tests, with Revert](../../site/media/enhance-after-dark.webp)

Enhance keeps your `@` mentions, a leading `/command`, file paths, names and code exactly as you wrote them, and writes in your draft's language. It sees the last few messages of the chat, so "do the same for the tests" gets resolved. In a workspace with an index, it also sees an outline of the project and the files most likely involved, so it can name the right ones.

The rewrite is a quick request to a fast model. When quick requests are off (`gemini.inlineEdit.enabled`) or your sign-in can't make them, the Gemini CLI writes it instead, a little more slowly.

## Plan, then build

In **Plan** mode the agent reads and proposes a plan without changing anything. When a reply ends in Plan mode, **Approve Plan** appears under it. Click it and the chat switches to the mode it was in before Plan (Default if the chat started in Plan) and asks Gemini to carry out the plan.

![An agent in Plan mode writing a plan that ends with Approve Plan and Review Plan](../../site/media/showcase-plan-dark.webp "clip")

The chevron beside **Approve Plan** offers the CLI's own approval choices, in its words:

- **Yes, automatically accept edits** builds in Auto Edit.
- **Yes, manually accept edits** builds in Default, asking for each edit.
- **Edit or comment the plan first** opens Plan Review.
- **Not yet** leaves the plan as it is.

A choice shows only when its mode is on offer, so with Auto Edit turned off the first one is missing.

With the model on Auto, Gemini plans with Pro and builds with Flash. Turn off **Plan with Pro, build with Flash** in [Settings](helpers.md#gemini-cli-settings) to keep one model throughout. If you pick another model yourself after planning, a line under the button names both: "Builds with ...; planned with ...". On Auto there is no such line, because the Gemini CLI doesn't say ahead which model Auto will pick.

Some models end a Plan mode turn by asking the Gemini CLI to approve the plan themselves. GeminiCode leaves the approving to **Approve Plan**: the request is declined for you, the step reads **Plan ready for review** with the plan's file name, and the chat stays in Plan mode.

### Review the plan

When a Plan mode turn writes a plan file, **Review Plan** beside **Approve Plan** opens it on a page of its own, in the agent's side group. So does the plan's file chip while the agent is in Plan mode. The page shows the plan section by section.

![Plan Review with a plan's sections, comments beside them and Send Comments to Gemini](../../site/media/plan-review-dark.webp)

- **Edit in place.** Click a section, or press Return on it, to edit its Markdown; **Done** (<kbd>⌘↩</kbd>) saves it to the plan file and <kbd>esc</kbd> cancels. You can't edit while Gemini is working on the plan.
- **Comment.** The **+** beside a section, or **Comment** over selected text, adds a comment. Comments wait in a panel beside the plan, and stay there when you close the page.
- **Send Comments to Gemini** sends every comment at once, with the sections you edited, and Gemini revises the plan. When its turn ends, the page says how many sections changed and tags them **changed**. **Show What Changed** finds them, and **Remove Sent Comments** tidies the panel.
- **Approve Plan** builds the plan as it stands, your edits included. If some comments haven't been sent, it asks first: **Send Comments First** or **Build As It Is**.

**Open as Text** opens the plan file in the editor. A plan belongs to its session: reopen the session, after a restart for example, and **Review Plan** opens the same plan.

### Markdown files Gemini writes

When Gemini writes a new Markdown file, such as a report, it opens beside the chat, rendered, once it's written. Its chip, its link in the reply and its row in **Changes** open it there too.

- **Edit in place.** Click the pencil at the top right to unlock the file and type in it; the lock takes you back to reading.
- **Comment.** While it's locked, select text and type in **Add comment**. Comments stay on the file, and with the file when you close it.
- **Send Comments to Gemini**, the send button in the file's title bar, sends them all in one message, and Gemini revises the file. Your unsaved edits are saved first, and Gemini keeps them. If the message doesn't reach Gemini, your comments come back on the file.

Edits to Markdown files that were already there open as diffs, like other files. A plan from Plan mode opens in **Review Plan**.

## Watching the agent work

While the agent works, its thoughts and steps show under a **Working** line. Several steps of one kind in a row (nine searches, five commands) show as one line that opens to each step.

When the turn ends, they fold under one line, such as **Worked for 3m 12s · read 14 files, searched 11 patterns, ran 9 commands**, with the answer below it. The files the turn changed stay in sight as chips that open their diffs, and so does any step that failed, with **Show output**. Click the line to open the turn again. `gemini.chat.foldFinishedWork` turns the folding off.

![A finished turn opened, with its thoughts, searches, reads, commands and edits](../../site/media/docs/folded-turn-dark.webp)

To stop the agent, click the stop button, press <kbd>esc</kbd> twice in the message box, or press <kbd>⌘esc</kbd> (**Gemini: Stop Agent**).

A command's output longer than 80 lines shows its first and last 20, with a line such as **1,240 lines hidden · Show All** between them. **Show All** fetches the rest. So that a long chat doesn't hold every output in memory, the chat keeps the whole of the latest outputs, up to 16 MB; an output from before the window reloaded may be kept only in part.

When the agent hands part of the work to one of the Gemini CLI's subagents (such as the Codebase Investigator, or your own in `.gemini/agents/`), the chat shows a **Subagent** row with its name and how long it has worked. Click it to read the subagent's report.

After a turn that changed files, if the language servers report errors in those files, a notice lists up to five of them with **Fix**, which asks the agent to fix them and check again. This needs the [workspace index](agents.md#workspace-index-and-docs).

If nothing at all arrives from Gemini for 45 seconds (no text, step or thought), the turn says so: **No response from Gemini for 45 s. It may be retrying a busy server.** When the CLI's log shows it retrying after a server error, the notice says which attempt it is on. **Stop** stops the turn and **Show Log** opens the Gemini log. The notice goes away as soon as anything arrives, and it doesn't show while a command runs or a card waits for you.

## When a turn fails

A failed turn says what went wrong in plain words and offers a way out:

| Notice | Buttons |
| --- | --- |
| The quota is used up, for a model or for your account | **Retry** sends your message again; **Switch Model…** opens the model list. When the reset time is known, the notice names it and offers **Resume at Reset** first. See [Resume at the quota's reset](#resume-at-the-quotas-reset). |
| **Can't reach Google.** Check your connection, VPN or proxy. | **Retry**, and **Show Log** for the Gemini log. |
| **Your Gemini sign-in has expired.** | **Sign In** signs in again in the browser; then **Retry**. |
| **Gemini's service had a problem**, with the service's message | **Retry** and **Show Log**. |
| **The agent restarted.** | **Retry** sends your message again. |
| **The turn reached the request limit.** | **Continue** tells Gemini to carry on. |

Any other error shows the CLI's own message, without its JSON wrapper, with **Retry** and **Show Log**. The buttons stay on the latest failure until your next message.

Gemini sometimes refuses a session's request after a tool result, most often after an image such as a screenshot, and a retry sent the same way is refused again. When that happens twice, the chat says so and offers **Continue in a New Session**, which carries the conversation on without the tool outputs, and **Switch Model…**. Your files stay as the agent left them.

## Sending while the agent works

You don't have to wait for the agent to finish. While it works, the composer reads **↩ to steer, Tab or ⌘↩ to queue · ⌥⌘; asks on the side**.

- **<kbd>↩</kbd> steers.** Use it to change course: "use pnpm, not npm", or "leave the tests alone". The message shows above the input as **Sending after the current step**. At the next safe point, the chat stops the turn and sends your message, telling the agent to adjust its plan and carry on.
- **<kbd>Tab</kbd> or <kbd>⌘↩</kbd> queues** the message for after the turn, as <kbd>Tab</kbd> does in the Gemini CLI. It shows as **Queued: goes after this turn**. Several queued messages go together as one.

With `gemini.chat.sendWith` set to `cmdEnter`, <kbd>⌘↩</kbd> steers, <kbd>⇧⌘↩</kbd> queues and <kbd>↩</kbd> starts a new line. On Windows and Linux, Ctrl takes ⌘'s place.

![The composer while an agent runs a command, with one message sending after the current step and another queued](../../site/media/queue-dark.webp)

Each waiting message has **Send now**, **Edit** and **Remove**, and <kbd>↑</kbd> in an empty message box takes the last queued one back to edit. If you stop the agent, or the turn fails, nothing goes by itself: your messages stay queued until you send them.

A safe point is a moment when no command or edit is running and Gemini has read the last tool's result. Steering stops the turn between steps, never in the middle of one, so a running command or edit always finishes and no tool's work is lost. While the agent is thinking, writing or waiting at a permission card, the safe point is straight away.

When a long run of tools gives no safe point for 15 seconds, the message's row says **Waiting to stop safely: a tool is finishing** and offers **Stop Now**. That stops the turn at once. A tool that finished but whose result Gemini hasn't read yet is lost, and the agent may run it again.

The turn you steered gets its own end line and **Undo**, and your message starts a new turn. The Gemini CLI can't add a message to a running turn, so steering costs one more model request, mostly served from its cache.

In a project's thread, notes from the coordinator wait in the same place, as **From coordinator: goes after this turn**. In the project chat itself, every message waits for the coordinator's turn to end; see [Projects](projects.md#talk-to-the-coordinator).

## Side questions

To ask about the conversation without stopping the agent, type `/btw` and your question, such as `/btw why did it add axios?`, or press <kbd>⌥⌘;</kbd> (<kbd>Ctrl+Alt+;</kbd> on Windows and Linux) to open the side panel above the message box. For questions you want to keep, open the [Side Chat](#side-chat) beside the chat instead.

A fast model answers from the chat as it stands, in a second or two, while the agent keeps working. The question and its answer never enter the agent's conversation, so they don't slow its later steps or change what it does. The answer sees your messages, Gemini's replies, plans and tool calls, with long tool outputs cut short. It has no tools of its own, so it says when the chat doesn't hold the answer.

Under an answer:

- **Send to Agent** puts the question and the answer in the message box, for you to edit and send as a steering message.
- **Fork into Agent** opens Fork Agent with the question as the fork's first message, for a question that needs files read or commands run.
- **Copy** copies the answer.
- **Open in Side Chat** continues the question in the agent's [Side Chat](#side-chat), where it is kept. A project's coordinator chat has no Side Chat, so it doesn't offer this.

Earlier side questions stay in the panel until the chat closes. <kbd>⇧←</kbd> and <kbd>⇧→</kbd> step through them, and later questions can build on them.

Side questions use the quick requests' model (`gemini.inlineEdit.model`). If your sign-in can't make quick requests, a session of their own on the Gemini CLI answers instead.

### Read the code too

For a broad question about the code, such as "where are auth tokens read, stored or logged?", tick **Read the code too** beside **Ask**. GeminiCode then reads the agent's folder instead of answering from the chat alone:

1. It splits the question into up to eight parts by area of the code, from the workspace index's outline.
2. Read-only workers, four at a time, each read one part with the index tools. They run in Plan mode and every permission request they make is refused, so nothing changes.
3. One more worker rereads the most serious findings.
4. A report answers the question, with each finding's `path:line`. Findings the rereading confirmed are marked verified, and ones it disproved are left out.

The panel shows each part as it is read. **Stop** ends every worker and reports what was done so far. The report is the answer, so **Send to Agent**, **Fork into Agent** and **Copy** work on it as on any side answer, and later side questions can build on it.

Reading the code is slower than an answer from the chat and uses more of your quota. A project's coordinator chat doesn't offer it, since the project's threads do the reading there.

### Side Chat

**Side Chat**, the last link in the column beside an agent's chat, opens a page beside the chat for side questions you want to keep. It answers the same way as `/btw`, with the same **Read the code too**, and the agent keeps working.

- Questions and answers stay on the page as one thread, and each question sees the ones before it.
- **New Side Chat** (the + in the page's heading) starts another thread. **Earlier Side Chats** (the clock beside it) lists the agent's threads, newest first, to open or delete. An agent keeps its 20 newest threads, and each thread its 50 newest questions.
- Under each answer are **Send to Agent**, **Fork into Agent** and **Copy**, as in the panel. A question that fails says why, with **Try Again**.
- The threads are kept with the agent in this workspace and removed with it. Closing the page or restarting GeminiCode keeps them.

While the page is open, the **Side Chat** link is highlighted. **Close Side Chat** (the × in the page's heading) closes it, as closing its tab does; the threads stay.

## Replies

- Code is coloured as in the editor, and the button at the top of a code block copies it. A shell command also has **Run in Terminal**, which runs it in the agent's terminal; see [Terminal](terminal.md#run-a-command-from-a-reply).
- A file name in a reply, such as `src/cart/total.ts:11`, opens the file at that line. The name of a plan the chat wrote, or of a Markdown file the agent created, opens it where its chip would: the plan in Plan Review, the file in the Markdown editor.
- Math written as `$...$`, `$$...$$`, `\(...\)` or `\[...\]` is typeset; prices and shell variables stay plain text.
- Notes, tips, important points, warnings and cautions show as coloured callouts.

![A reply with typeset math and coloured code](../../site/media/replies-dark.webp)

Each message you send shows the time you sent it, **Rewind** (the clock) and **Copy**. Under each reply are how long the agent worked, the time it finished, **Copy** and **Fork**, with **Retry** on the latest reply and **Undo** on one that changed files; see [Undo or retry a reply](review.md#undo-or-retry-a-reply).

### Reacting to replies

When a reply only needs a nod, or a quick "no, not that", react to it with an emoji instead of writing a message.

The smiley at the end of a reply's row opens the reaction bar when you point at it or tab to it. The bar has four quick reactions, and a smiley of its own that opens every emoji, with search and the ones you used last. To react from the keyboard, send `+` and one emoji, such as `+👍`. It reacts to the latest reply instead of going as a message.

![The reaction bar on a reply, with Go ahead, Not what I meant, Explain more simply and Thanks](../../site/media/reactions-dark.webp)

| Reaction | What Gemini does |
| --- | --- |
| 👍 Go ahead | Carries on with what it proposed. On a plan, this is the same as **Approve Plan**. |
| 👎 Not what I meant | Stops, says in one line what it understood, and asks what to change. While the agent works, 👎 stops the turn at the next safe point, as <kbd>↩</kbd> does. |
| ❓ Explain more simply | Explains the reply again, more simply, with an example. |
| ❤️ Thanks | Nothing. The reply is marked, and no message is sent. |

Gemini reads any other emoji as intent: it says in one line how it read it before doing anything, so a misreading shows before any tool runs. Its edits and commands ask for permission as usual.

The picker tells you what an emoji will do before you pick it. Its footer gives the meaning of the emoji under the pointer, such as "Go ahead", or says that Gemini will tell you how it reads it first. Its first row, **With a meaning**, lists every emoji that has a meaning, your own included. Pointing at a reaction chip later shows what it asked for.

A reaction goes straight away. It shows as a pill at the start of the row under the reply, which stays in view, and as a line in the conversation; click the line to go back to the reply. While the agent works, reactions other than 👎 wait in the queue with your other messages, and a second reaction to the same reply replaces one that is waiting.

Gemini may react to your message too, when it has something to add, with a pill on the message's lower edge marked with Gemini's sparkle. Point at it to see the emoji's name, such as "party popper". Most messages get none.

To change what an emoji asks for, or to give another emoji a meaning, set `gemini.chat.reactions.meanings`, such as `{ "🚀": "Go ahead, then commit with a short message." }`. It is read from your own settings only: a workspace's settings cannot set it, as a meaning is an instruction to Gemini. `gemini.chat.reactions.enabled` turns reactions off, Gemini's own included.

Reactions work in agents' and threads' chats. A project's coordinator chat has none.

## Writing in the composer

Messages you send show Markdown the way replies do. In the composer, <kbd>⌘B</kbd> makes the selection bold, <kbd>⌘E</kbd> makes it code, and <kbd>⇧↩</kbd> on a list line starts the next item. The **Write** and **Preview** tabs (or <kbd>⇧⌘V</kbd>) switch between your draft and how it will look.

In an empty message box, <kbd>↑</kbd> and <kbd>↓</kbd> step through the prompts you sent earlier, as in a terminal, and <kbd>esc</kbd> twice opens [Rewind](review.md#rewind).

The composers underline misspelt words; right-click a word for suggestions or **Add to Dictionary**. The languages are the operating system's.

## Resume at the quota's reset

When a turn stops because a model's quota is used up and GeminiCode knows when it resets, the notice offers **Resume at Reset**. Press it and the chat sends your message again by itself shortly after the reset; until then the notice says when, and offers **Cancel Resume**.

While it waits, the agent's row in the Agents pane shows a clock and **Waiting for the quota to reset**, and Home lists it under Agents as **Waiting for quota until** the time.

- **Where the time comes from.** From the error when the Gemini CLI's message names one, which it usually doesn't; otherwise from today's quota for your account, when that shows the failed model's quota used up. With a Google sign-in that is the usual case. With an API key, or when the chat's model is **Auto** and the error does not name the model that failed, there is no time to wait for, and the notice offers only Retry and Switch Model.
- **Only while the window is open.** The wait is a timer in this window. Close or reload it and the wait is gone: the notice then offers Retry only, and nothing is sent later. A waiting chat does not keep the Mac awake; if it sleeps through the reset, the message goes out when it wakes.
- **Nothing else starts it.** It sends once, the message that failed, and only because you pressed the button. Sending a message yourself, retrying or starting a new chat calls it off. If the quota is used up again at the reset, the new notice offers it again.
- **A Run carries on from there.** The message that failed may be a Run's own, such as the checks' failures sent back; once it goes through, the Run continues as it would have.

A project's chat does not offer it: a project holds its new threads for the quota in its own way. See [Projects](projects.md).

## Usage and quota

The ring at the bottom right of the composer shows how full this chat's context window is. It turns amber at 50%, where the Gemini CLI starts summarising older messages, and red at 90%. Click it, or choose **Usage and quota** in the **+** menu, for:

- **Context window**: the tokens in the latest request out of the model's limit, and what they are made of: the conversation, the MCP servers' tools, the rule files (`GEMINI.md` and the files it imports), GeminiCode's own tools and the CLI's own prompt. The rule files are listed as the CLI loaded them, with their sizes, and one over 20 KB gets a warning, since every turn carries it.
- **Today's quota**: how much of today's quota each model has used for your account, and when it resets. **All N models** shows the rest. Once a model passes 80%, **Get higher limits** opens the page the CLI's `/upgrade` opens.
- **This chat**: input, cached and output tokens over the chat's replies, with **Details by model**.

The parts of the context window are measured in the background with one short request each on the lightest model, at most once a day per folder; **Measure Again** measures straight away. Typing `/context` opens the same view, and the Settings page's **Context per model call** shows the same measure.

Hover the **Gemini** item in the status bar to see today's quota too. Once a model passes 80%, the item shows the percentage, and at 95% it turns amber. The quota needs a Google sign-in, since API keys have no daily quota to read. `gemini.usageMeter.enabled` turns it off.

## Long conversations

### Compress

**Compress** summarises the work so far and carries the chat on from the summary, so a long conversation gets its context window back. Type `/compress`, or click **Compress** in the usage popover, which offers it while the agent is idle and has answered enough to compress. Once the context passes 40%, the chat suggests it once, with **Compress** and **Not Now**.

Gemini writes a summary of the work so far (the goal, decisions and constraints, files, current state and next steps), and the chat moves to a new session made of that summary and your latest prompts, kept as they were. A line across the chat marks the place, with **View Summary** and **Undo**; when the CLI had counted the session's context, the line says how many tokens it held. **Undo** goes back to the full session, even after a restart. The conversation above the line stays in the chat either way.

![A chat after /compress, with the Compressed line, View Summary and Undo](../../site/media/compact-line-dark.webp)

Writing the summary is a model turn, so it counts toward your quota.

The Gemini CLI also summarises by itself. When a session's history reaches half of the model's context window, it summarises the older part and keeps the most recent 30% as it was, and the CLI's own `/compress` does the same on request. Both happen only in memory: when the session is reopened, after a restart for example, it comes back whole. GeminiCode's **Compress** is the one that keeps its result.

### Finding your way

- Once a chat has two prompts, a thin outline of them runs down its left edge, one tick for each. Point at a tick to see the prompt and the start of its reply, and click it to jump there. <kbd>⌥⌘↑</kbd> and <kbd>⌥⌘↓</kbd> (<kbd>Ctrl+Alt+↑</kbd> and <kbd>Ctrl+Alt+↓</kbd> on Windows and Linux) jump from prompt to prompt.
- **Latest**, above the input, takes you back to the newest message.
- **Open Chat as Markdown**, under **More** in an agent's right-click menu in the Agents pane, or in the Command Palette for the agent in front, opens the whole conversation as a document you can search, save or share.

![The prompt outline at the chat's left edge, with a tick's card showing a prompt and the start of its reply](../../site/media/prompt-outline-dark.webp)

For a fresh session, start a new agent. Removing an agent you have finished with also deletes its conversation and undo history.
