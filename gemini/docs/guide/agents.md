# Agents

An agent is a Gemini CLI session with a tab of its own: its chat, the files it opened, the changes it made and its own [terminal](terminal.md). You can run several at once, one fixing a bug while another writes tests, and switch between them as you would between files. When agents might trip over each other's edits, give one its own branch; when one agent's work splits in two, fork it. Every agent finds code through a local index of its workspace, and searches the documentation you attach.

![An agent's chat with the files it opened in a group beside it](../../site/media/files-dark.webp)

## Agents and Editor layouts

GeminiCode has two layouts. Switch between them with the **Agents | Editor** switch at the top of the window, or <kbd>⌥⌘M</kbd>. Each layout remembers which panels you had open.

- **Agents layout**, the default, is for working with agents: your agents on the left, the chat in the middle and the agent's changes on the right.
- **Editor layout** is the classic VS Code layout, with Explorer, Search and Source Control, for hands-on coding. The agent's changes sit below the Agents pane.

In the Agents layout the top of the window is a single row: the Home button, the layout switch, your open tabs (agents, Home, files and browser pages) in one capsule, then a globe for the browser, a magnifier for [search](#search), and the layout buttons.

The changes on the right open by themselves. The window starts with them closed, and they open when the agent in front starts changing files. If you close them during a turn, they stay closed until the next turn changes something.

Opening Explorer, Search or any other view from the Agents layout switches to the Editor layout with that view open.

In the Agents layout the agent list highlights the agent, project or thread whose tab is in front. The status bar leaves out the window's repository, branch and problem counts, because each agent's own folder and branch show under its composer. The Editor layout keeps them.

## Home

**Home** is where you start agents and see what needs you. It greets you, then shows one composer and a few cards. It opens when no tab is open in the Agents layout, and in front of your restored tabs each time GeminiCode starts.

To get back to Home, click the house at the start of the title bar, press <kbd>⇧⌘H</kbd> (outside the editor, where it is Replace in Files), or run **Gemini: Home**. To stop it opening at start-up, turn off `gemini.home.openOnStartup`.

### Start an agent

Describe the task and press Return (or **Start Agent**). You can also paste a Jira, GitLab or Figma link as the task. Under the task, choose where the agent works:

- **Here**: in this folder, on your current branch.
- **On a branch**: a new branch in its own copy of the repository (see [Agents on their own branch](#agents-on-their-own-branch)).

Hold the pointer over a choice to see what it does. A branch needs a Git repository, so in a folder outside one the choice isn't shown and the agent works here. **On a branch**, alone or in a project, also needs a trusted folder: in one that isn't trusted, Home says so in place, with **Trust...**. See [Folder trust](review.md#folder-trust).

While Projects are on (`gemini.projects.enabled`, on by default), the chevron beside **On a branch** offers **On its own branch** or a project: the projects of the folder's repository first, then those of other repositories, and **New Project in** the folder. A task sent to a project goes to its coordinator, which makes it a thread or passes it on (see [Projects](projects.md)). The choice then shows the project's name, and the button reads **Send to Project**, or **Start Project** for a new one.

The bar under the composer sets the rest:

- The folder the agent works in. The folder picker marks each folder **Trusted**, **Trusted by parent** or **Needs trust**, and **Open Folder...** adds a folder for agents without adding it to the window.
- The approval mode the agent starts in.
- The model it starts with.
- **From your tools...**, which lists your Jira tickets and GitLab merge requests so you can start on one. Until you connect Jira or GitLab it says so.

The composer's **+** menu has the actions for this folder: **Review** and, once Snyk or SonarQube is connected, **Run checks...**, then **Files** to attach files or images.

A new agent starts on your task as soon as you press Return, because GeminiCode keeps a session open and ready.

### The cards

Cards follow the composer:

- **Pending on you**: GitLab merge requests waiting for your review or assigned to you, and your own with their pipeline, approvals and whether they can merge.
- **Your tickets**: your open Jira tickets, this sprint's first, with **Start** on each one not yet begun or reopened.
- **Agents**: the agents at work, each with its state and **Review** on one whose changes are ready, then your projects. An agent that waits to [resume at the quota's reset](chat.md#resume-at-the-quotas-reset) is listed as **Waiting for quota until** the time. **All agents** shows the Agents pane, and **Show all** lists earlier agents too.
- **Gemini**: how much of today's quota you have used, the requests and tokens the Gemini CLI used today, the GeminiCode and Gemini CLI versions and the project, and a link to the audit log.

The token line on the **Gemini** card, such as **Today on this Mac: 1,240 requests, 3.1M tokens in (2.4M from cache), 45.6K out**, adds up what the CLI recorded in its own chat files for every chat on this Mac today, the terminal's too. It is read again about once a minute.

Until you connect GitLab and Jira, their cards offer to connect. See [Team tools](team-tools.md#home). A card's title shows, as its tooltip, the query that fills it, so you can check its numbers against the tool.

Two buttons at the top right manage the cards. **Refresh** reads Jira, GitLab, SonarQube and Snyk again; it spins until they answer, and its tooltip says when the cards were last updated. **Customize**, the gear, holds **Settings** ([The Settings page](helpers.md)), turns each card on or off and moves it up. The **Quality** card, with SonarQube's quality gate and Snyk's issues on a release branch, is off until you turn it on there; the same menu picks its release branch.

Two more cards appear only when they have something to show:

- **Unfinished when GeminiCode last quit** comes first, if GeminiCode quit while a Jira or GitLab change was running. It lists the flows to reopen, any write whose result never came back, and any [Run](#runs) cut off at its checks or its reader, to **Resume**. In the chat, a turn that was cut off shows a card with **Retry the Turn**.
- **Lessons** lists anything that has happened three times in a repository. See [Lessons](#lessons).

## Agents side by side

The Agents pane lists your agents under the folder each works in. A folder's projects come first, each a row you can expand to see its threads, then its agents, most recently used first. A fork hangs under the agent it came from, joined to it by a line, and the agents you archived are under an **Archived** row.

![The Agents pane with one agent working, the others done, and a fork under the agent it came from](../../site/media/agents-pane-dark.webp)

A row has a mark only when the agent is busy or wants you, so the quiet ones stay out of your way:

- a spinner while it works;
- a yellow dot when it needs you;
- a green dot when it has finished and you haven't looked yet;
- a red dot when something went wrong.

On the right the row shows how long the current turn has run, "needs you", the lines the agent added, or when it was last active. Point at a row to see its state, its changes, and its branch and folder.

An agent's tab carries the same information: a spinner while it works, an amber dot when it needs you, a red mark when something went wrong, a tick when it has finished, and how many lines it has added and removed.

Click an agent to show it. Agents you click share one tab: the next agent you click takes its place there, and the one it showed carries on with its turn. An agent gets a tab of its own once you send it a message, or when you choose **Keep in Own Tab** in the tab's title bar or under **More** in the row's right-click menu.

In the Editor layout, agents that are working, waiting, finished but not yet read, or stopped by an error show as pills in the title bar.

In a window with several folders, each agent keeps to the folder it works in, and **@** in its composer offers only that folder's files. Turn on `gemini.agents.allWorkspaceFolders` to let every agent use all of them.

To start an agent from outside the window, right-click GeminiCode in the Dock for **New Agent**.

### What you can do from a row

Hovering over a row shows buttons for **Open Changes**, **Fork Agent**, **Preview in Workspace** (on its own branch) and **Stop Agent** (while it works).

The row's right-click menu has **Open Agent**, **Rename...**, **Fork Agent**, **Stop Agent**, **More** and **Remove Agent** (**Remove Project** on a project's row; see [Remove a project](projects.md#remove-a-project)). **More** holds the rest: **Open Changes**, **Merge into Your Branch**, **Preview in Workspace**, **Stop Preview**, **Move to Its Own Branch**, **Open Terminal**, **Open Chat as Markdown** and **Keep in Own Tab**, and for a project **New Thread** and **Project Settings**.

A folder's right-click menu starts agents and projects there, holds its **Index** commands, and **Remove Workspace from List**.

### Stop, remove and archive

**Gemini: Stop Agent** (<kbd>⌘esc</kbd>) stops the agent in front.

Removing an agent deletes its conversation and undo history, and the question names any files whose changes you haven't reviewed yet. **Archive**, in the same question, keeps all of that and moves the agent under **Archived**, out of the list and off Home. Its next prompt brings it back.

## Search

The magnifier at the top right of the window, in the Agents layout, opens one search over three things: your agents by name, what was said in their chats, and the files of the folders open in the window. Type a phrase and the results are listed by kind.

- **Agents** are found by their title, in any folder, archived ones included. Choosing one opens its chat.
- **Chats** are the messages that have the phrase, from every agent in the pane, including the ones you have not opened in this window. Choosing one opens that chat at the message.
- **Files** are found by name or path, as in the chat's `@` menu. Choosing one opens it in the editor.

Each kind shows its first few results. The chips under the box (**All**, **Chats**, **Agents**, **Files**, each with its count) show one kind alone, as does the **more** row at the end of a kind; <kbd>tab</kbd> goes through them. The arrow keys move, <kbd>return</kbd> opens, and <kbd>esc</kbd> or a click outside closes the search. Type `>` and a command's name, then <kbd>return</kbd>, to continue in the Command Palette. Quick Open and the Command Palette keep their own shortcuts.

The chat search reads what you wrote and what the agent answered, not the agent's thoughts or its tools' output. A message with the whole phrase comes first, ignoring capitals and extra spaces; after those come messages that have every word of it somewhere. A message that an agent and its fork share is listed once.

When you open a result, the message is outlined and the words you searched for are marked in it, until you click in the chat or press <kbd>esc</kbd>. A message among a turn's folded steps opens the fold.

The chats searched are the ones GeminiCode has saved, which sets three limits:

- A removed agent's chat is not among them.
- A very long chat is searched from where its saved part starts (its last 300 items).
- Sessions you ran with `gemini` in a terminal are not searched until you [pick one up](#pick-up-a-gemini-cli-session).

## Files beside each agent

Files, diffs, pages and terminals an agent opens go in an editor group beside its chat, with a tab row so you can close them. Each agent has its own group. Switching agents hides the other groups without closing them, so when you come back to an agent its files are as you left them. Closing an agent's tab, or removing the agent, closes its files, except those with unsaved changes.

To give a page more room, such as Plan Review, a diff or the browser, click **Expand** at the top right of the group. The page opens over the whole window, with the chat dimmed behind it. **Back Beside the Chat**, Escape or a click outside it puts the page back where it was, with nothing lost.

![An agent's chat with the column in its right margin: where it works, Changes with the lines added and removed, Browser, Terminal and Files](../../site/media/agent-links-dark.webp)

The right margin of an agent's or a thread's chat has a column of links, so what the agent has made is one click away:

- **On** names where the agent works: the folder, or its branch.
- **Changes** opens what the agent changed, with the lines added and removed beside it.
- **Browser** shows the page the agent has open, or opens a new one in its group.
- **Terminal** opens the agent's terminal. See [The agent's terminal](terminal.md#the-agents-terminal).
- **Files** opens the agent's Files page.
- **Side Chat** opens a page beside the chat to ask about the conversation without stopping the agent, in threads that are kept with the agent. See [Side Chat](chat.md#side-chat).

The column never moves the chat. In a narrower chat it becomes a row of icons, and it hides when there is no room. A project's coordinator has none, since it changes no files itself.

### The Files page

The Files page lists the agent's folder. For an agent on its own branch, that is the branch's folder. The page has a search for files and folders, **New File**, the files you recently opened from it, and the folder as a tree, with ignored files dimmed.

![An agent's Files page beside its chat, with the search, New File, recent files and the folder tree](../../site/media/agent-files-dark.webp)

Opening a file shows it in the agent's group and moves the page into a narrow column beside it, showing only the tree, so you can open the next file from there. The column keeps its width when you switch agents and back. When you close the last file, the page takes its place again.

![A file open in an agent's group, with the Files page as a narrow tree beside it](../../site/media/agent-files-beside-dark.webp)

## Follow the agent

To watch an agent work, turn on **Follow the agent** in the composer's **+** menu. Each file the agent reads opens at the line it is on, and each file it edits opens once the edit is written. Focus stays in the chat.

The file opened last is named under the composer. Click the name to show it, or **×** to close it.

Files outside the agent's folder, and files that may hold secrets, such as `.env` or anything under `.ssh`, are never opened this way.

## Agents on their own branch

Two agents in the same folder can overwrite each other's edits. To keep them apart, give an agent its own branch. The agent gets its own copy of the repository, on a new branch, in the repository's folder under `~/.geminicode/worktrees/`. It reads, edits and runs commands there, so your folder and other agents are untouched.

There are three ways to start one:

- On Home, choose **On a branch** under the task.
- In the Agents pane, choose **New Agent on Its Own Branch** (the branch icon next to **+** on a workspace in a Git repository) and enter a branch name.
- When you start an agent in a folder where another agent is working, GeminiCode asks first. **Give It Its Own Copy** starts it on a branch of its own, and **Start in the Same Folder** starts it beside the other.

To start every new agent on its own branch, turn on `gemini.agents.ownBranch`: Home's chooser then starts on **On a branch**.

When the agent's work is ready, there are two things to do with it, and only two: [preview](#preview) it, which is temporary, and [take](#take) it, which makes it yours.

### Move an agent to its own branch

An agent already at work in your folder can move to a branch of its own. Choose **Move to Its Own Branch** in its tab's title bar, or under **More** in its row's right-click menu. Wait for the agent's turn to end, or stop it, before moving it.

The agent's chat and your uncommitted changes go to a new branch in a copy of the repository, and the original agent is archived. The changes stay in your folder too, unless you choose **Move and undo here**, which takes the agent's changes out of your folder once they are on the new branch.

### Telling a copy from your folder

Source Control shows your own checkout only. An agent's copy never appears there as a second repository: its changes are in the Changes panel, and its branch in the chat's branch pill.

Anything you open from an agent's copy is marked, so it is not mistaken for its namesake in your own folder:

- A file carries **AC** on its tab, and the tab's tooltip names the agent and its branch.
- The agent's terminal is named after the agent and its branch.
- The agent's Files page says **agent's copy** with the branch beside the folder's name.

The first time you type in a file of an agent's copy, a notice tells you whose copy it is: the edit becomes part of that agent's changes, and your own folder is unchanged.

### Get a new copy ready

A new copy has no `node_modules` or build output. To get it ready before the agent starts, give GeminiCode a setup command in one of two places:

- Set **Gemini › Agents: Worktree Setup** in your user settings to a command such as `npm ci`. A repository's own settings can't set it.
- Commit a `.gemini/worktree-setup.sh` to the repository.

Before a repository's script runs the first time, GeminiCode shows it and asks: **Don't Run**, **Run Once** or **Run and Remember**. It asks again whenever the script changes, and runs none in a workspace you haven't trusted.

The command can use `GEMINI_SOURCE_REPOSITORY`, the repository the copy came from, to copy files Git doesn't carry, such as `.env`. If setup fails, the agent starts anyway, and the output is in the **Gemini Agent Copy Setup** output channel.

### Preview

**Preview in Workspace** copies the agent's changes into your checkout of the repository as uncommitted files, so your local server and tests run with them. Find it as the beaker icon on the agent's row, under **More** in the row's right-click menu, or in the Changes panel.

Nothing is committed, staged or merged: your branch, its index and HEAD stay as they are. Each time the agent finishes a turn, your workspace updates with what it changed. The status bar shows **Previewing:** and the agent's name, and in Source Control the previewed files carry a **P**. One agent's work is previewed in a workspace at a time.

![An agent's changes previewed in the workspace: Source Control lists them unstaged with a P, the diff of one is open, and the status bar says Previewing](../../site/media/try-scm-dark.webp)

A preview can always be undone. **Stop Preview** removes the agent's changes from your workspace, and edits you made yourself stay. A file that got conflict markers, and that you have not resolved, goes back to your side of them.

You can edit the previewed files, and your edits stay through every update. To hand them to the agent, tick **Include your edits to** the files above its message box: they are copied into its copy before your message, so it builds on them.

Two cases hold an update back:

- When you and the agent changed the same lines, the file gets conflict markers, and updating waits until you resolve them.
- A file with unsaved edits updates when you save it.

Removing an agent whose work you are previewing asks first: **Take Changes and Remove** or **Stop Preview and Remove**.

### Take

Taking is how the work becomes yours, and it is done once. There are three ways:

- **Take Changes**, while you preview. The previewed files stay in your workspace as your own uncommitted changes, for you to commit, and the agent's branch is finished. Committing the previewed files yourself takes them too. The notice that follows offers **Remove the Agent's Copy**.
- **Merge into** the branch your folder has checked out. The button names that branch, such as **Merge into feature/login**. It commits anything the agent left uncommitted, with a message written from its diff, and merges the agent's branch. It is also under **More** in the agent's right-click menu, as **Merge into Your Branch**.
- **Open Merge Request**, with GitLab connected, pushes the branch and opens a merge request. See [Team tools](team-tools.md#the-open-merge-request-page).

The chevron beside the button lists **Preview in Workspace** under one heading and the ways to take under another. It remembers your pick for the repository, and the button then does that and says so.

Before a merge, one question names both branches and what the merge meets:

- the commits, and the uncommitted files that are committed first;
- how many commits your branch gained since the agent started;
- whether your folder has uncommitted changes of your own;
- the last result of the repository's checks;
- and that the target is the repository's default branch, when it is.

A merge can be held back or stopped in three ways, and each says why:

- Your folder has uncommitted changes to files the merge touches. The merge is not started: the notice names the files, and you commit them or put them aside first. Preview in Workspace works in this state, since it merges file by file.
- The merge conflicts. It stops so you can finish it in Source Control.
- You already took the agent's changes with **Take Changes**. Merging its branch is refused with the reason, since the branch holds the same work as commits. For what the agent does afterwards, preview and take again.

### What is left afterwards

Taking finishes the agent, so nothing piles up.

After a merge, the agent's copy and its branch are removed and the agent moves under **Archived**, with its chat. The question before the merge says so, and offers **Merge and Keep the Agent** when you want it to carry on: it then keeps its copy and branch and continues from the merged result.

After **Take Changes**, **Remove the Agent's Copy** in the notice does the same. It is not done for you, because what you took is not committed yet.

A copy is only removed when it holds nothing the merge or your workspace lacks. If the agent changed something in the meantime, the copy and branch stay, and the notice says so.

Opening an archived agent whose copy is gone asks **Start a New Copy**: a new branch of the same name from what your folder has checked out, with the repository's setup script run in it. The chat carries on where it stopped.

Copies that stay behind are dealt with in these ways:

- **Merged in GitLab.** With GitLab connected, an agent whose merge request was merged there, at the commit its copy is on and with nothing uncommitted, reads **merged**, and a notice offers **Remove the Agent's Copy**. This is checked when the Changes panel reads the agent's merge request.
- **Clean Up**, in Settings, offers an agent you kept after its work was merged or taken, once its copy holds nothing your checked-out branch lacks. It removes the copy with its branch, and opening the agent offers **Start a New Copy**. For a merge made in GitLab this holds as soon as the merge is noticed, including after a squash merge or before you pull. A copy another window's agent is working in is never listed, and a copy that changed while the question was open stays. A project's threads are removed by the same **Clean Up**, also reached from Project Settings.
- **Remove Agent**, on an agent with its own copy, says what the copy holds that its base lacks. **Remove and Delete Branch** deletes that work with the branch. **Remove, Keep Branch** leaves the branch in your repository; with uncommitted files it reads **Commit and Keep Branch**, and commits them to the branch first, so the branch holds everything.
- **Remove Workspace from List** removes its agents' copies the same way: one with no work goes with its branch, and one with work keeps its branch, with the work committed to it.
- **Untaken work**, on Home's Agents card, lists a copy that holds changes nobody took and has not been used for a week. **Take...** opens its changes so you can preview, merge or take them; the row's menu has **Keep**, which leaves it alone for another week, and **Remove...**. The number of days is `gemini.agents.idleCopyDays`; 0 turns the list off.

## Contain an agent

A contained agent runs its shell commands in a sandbox that lets them write only in the agent's own copy of the repository. That lets you stop answering a card for each command and still be asked before anything reaches further. Containment is for an agent on its own branch, in one repository, on macOS.

There are two contained modes in the mode picker. [Sandboxed](#sandboxed) is the one for everyday work: edits and commands in the copy run without asking, and the riskier things still ask. **YOLO, contained** asks almost nothing. It is offered below YOLO when `gemini.approval.allowYolo` is on, and works like this:

- Shell commands can write only in the agent's copy and the temp folders. A git command may also write the repository's `.git`, which is how the agent commits.
- Nothing asks, except a command that wants to reach outside the copy or use the network. That one always asks, and a line above the request says why. The request itself shows only the command, since the Gemini CLI does not say what it wants to reach.

> [!IMPORTANT]
> The sandbox is not a wall around everything. Commands can read any file you can. The agent's own file edits are bound by GeminiCode's file rules, not by the sandbox. A git command can write anywhere in `.git`, hooks included.

### What GeminiCode guards

GeminiCode guards what the sandbox leaves open:

- **The repository's hooks and git settings.** When a contained agent's turn starts, GeminiCode notes the hooks in the repository's `.git/hooks` and the git settings that can run a program (`core.fsmonitor`, `core.hooksPath`, an alias, a filter and the like). When the turn ends it puts back whatever changed and tells you what it undid. Settings that ordinary git work writes, such as a branch's upstream, are left alone. A change you make to those hooks or settings yourself while the agent's turn runs is put back too: make it again afterwards.
- **GeminiCode's own git in the copy.** The status the Changes panel shows, and the commits GeminiCode makes for the agent, run no hook and no file-system monitor.
- **The copy's Gemini CLI settings.** The CLI runs the hooks, MCP servers and rules that the copy's `.gemini/settings.json` and `.gemini/policies` name outside the sandbox. So before each session of a contained agent opens, those files are put back to what the copy started with, plus the sandbox setting, and you are told when something was undone. To change them for a contained agent, change them in your own folder. An edit to one of them, or to the copy's `.vscode` settings, tasks or launch file, shows a card even in contained YOLO.
- **Verify and a Run's checks.** They run the tests the agent wrote, so for a contained agent they run in a sandbox of their own. They write only in the copy (or the scratch copy of the second pass), the temp folders and the build tools' download caches (`~/.gradle/caches`, `~/.m2/repository`, `~/.npm/_cacache`, `~/Library/Caches` and the like). A check that needs to write elsewhere fails with the system's "Operation not permitted".
- **The label.** A session opens in a contained mode only when the sandbox is in place. If the sandbox setting cannot be written or read back when a session opens, the agent stops being contained, its session opens in Default, and a message says why.
- **The sandbox's own requests.** A contained agent's shell request always shows its card, with **Allow once** and **Reject**. What you allowed for the session does not answer it.

### Sandboxed

**Sandboxed** is the same sandbox without YOLO, for the usual case: let the agent edit, build and test in its copy without a card for each command, and be asked before anything reaches further. It is offered below Auto Edit to the same agents (macOS, own branch, one repository) whenever Auto Edit is allowed; `gemini.approval.allowYolo` can stay off.

- Edits apply at once, as in Auto Edit, and you review them with Keep and Undo.
- Shell commands in the copy run without asking, pipes and redirection included, and can write only where a contained agent's can. Each such row in the chat says **Ran in the copy**.
- Everything above about a contained agent holds: the [guards](#what-geminicode-guards) on hooks, git settings and the copy's CLI settings, the sandboxed Verify, and the limit that commands can read any file you can.

These ask in Sandboxed:

- a command that wants to reach outside the copy or use the network (its card has **Allow once** and **Reject** only, under a line that says why);
- a build or test command after the agent edited a build file such as `package.json`;
- a command that runs another inside `$(...)`;
- an edit to a file that decides what runs;
- every MCP tool that asks in Auto Edit.

### Switch containment on and off

The picker lists Sandboxed, YOLO and YOLO, contained under **Runs commands without asking**, with a lock on the two that are held to the copy. Picking plain **Auto Edit** leaves the sandbox. Picking **YOLO, contained** keeps it and stops the remaining questions.

Picking either contained mode, or picking its plain twin to leave it, starts a new session that is given the conversation so far, because the Gemini CLI reads the setting when a session opens. Wait for a turn to end first. Every other mode keeps containment: the picker marks them **, contained**, and the agent's tooltip in the Agents view says **Contained** or **Sandboxed**.

### How containment is set up

You don't need any of this to use containment, but it explains what you may see in the copy.

Containment is the Gemini CLI's own `security.toolSandboxing`, which GeminiCode writes into the copy's `.gemini/settings.json`. The file stays out of the agent's commits. When your repository tracks it, git is told to skip it in this copy, so the agent's own edits to that file are skipped too. Otherwise one line in the repository's `.git/info/exclude` hides it, and that line is taken out when you remove the last contained agent.

Sandboxed adds a policy file of GeminiCode's own, kept outside every copy, that the copy's settings name (`policyPaths`) beside the sandbox setting. It allows the shell tool in Auto Edit only, and only for sessions in that copy.

A contained agent's sessions run in a Gemini CLI process of their own, started in the copy, since a session reopened on the window's shared process does not get the copy's settings.

## Verify an agent's work

Verify runs your repository's checks on an agent's work and tells you whether they pass, including whether they pass only because the agent changed the tests. When a repository's [team defaults](team-tools.md#team-defaults) name its checks, the Changes panel shows a **Verify** card above the agent's files:

```json
{ "checks": { "commands": ["npm test"], "afterTurn": "ask" } }
```

In a repository that names no checks, or to hold an agent to one command, choose **Keep Going Until Checks Pass...** in the chat's **+** menu and type the command, such as `npm test -- cart`. Choose it again to turn it off or change the command.

### Run the checks

**Run Checks** runs the commands in the agent's folder, in your shell, with your permissions. With `"afterTurn": "always"`, they run by themselves after each turn that changed files. **Stop** ends a run; so does the agent's next turn. **Show Output** opens the whole output in the **Gemini Checks** output channel.

The commands come from the repository, so GeminiCode shows them the first time and asks: **Don't Run**, **Run Once** or **Run and Remember**. It asks again when the commands change. They run only in a trusted workspace.

The result is one of three:

- **Checks passed**.
- **Checks failed**, with the command and its exit code.
- **Passes with the agent's test changes, fails with the original tests**. See [When the agent changed the tests](#when-the-agent-changed-the-tests).

A result belongs to the files as they were when the checks ran. Once the agent changes files, the card says **Checks passed on an earlier version**. A result lasts until the window reloads.

A result never holds anything back. Preview in Workspace, Merge into Your Branch and Open Merge Request go ahead whatever it says: the card is there for you to read first.

An exit code says that something failed, not what. To see failing tests by name, have the checks write a JUnit XML report and say where it is in `checks.report` (`"report": ["junit.xml"]`, or a folder of `.xml` files). A failed result then lists the failing tests. Only a report written by that run is read. Most runners can write one, such as `vitest --reporter=junit --outputFile=junit.xml`, `jest-junit`, `pytest --junitxml=junit.xml` and Maven's `target/surefire-reports`.

### When the agent changed the tests

An agent can make checks pass by changing a test, a lockfile or test configuration. Verify catches this. When the agent changed such files, GeminiCode runs the checks a second time in a scratch copy of the folder, with those files as they were before the agent. If that run fails, the result is **Passes with the agent's test changes, fails with the original tests**, and the card names the files. The agent's own folder is never changed by a run.

Sometimes the task itself changes what the code should do, and the old tests are wrong. The card has two buttons for that:

- **Review Test Changes** opens the agent's changes to those files alone.
- **Accept Test Changes** says they are right. Those files, exactly as they are, become the ones the agent's work must pass, and the result becomes **Checks passed**, with the files you accepted named on the card.

If the agent changes an accepted file again, it is protected again, as you accepted it, and the card asks again. Only this button accepts; no agent and no project's coordinator can.

Accept works on the result the checks last gave. If the agent's files changed since, run the checks again first. After a restart that result is gone, so the first click runs the checks again and the second accepts.

A plan can also name the tests it changes. In Plan mode the agent is told to end its plan with a section headed **Tests to change**, listing each existing test file the work must change and why. When you approve that plan with **Approve Plan**, those files are the agent's to change and are not put back for the second run; every other test is. The card then says **It changed tests the plan you approved named**, with **Review Test Changes** beside it.

> [!IMPORTANT]
> Read the **Tests to change** section before you approve a plan: it is the one place a plan widens what the agent may do to tests. A plan approved later replaces the list, and a plan a project's coordinator approves names none.

### Send failures back to the agent

**Send Failures to Agent** sends the failing command, its exit code and the last 200 lines of its output to the agent, with the editor's errors in the files it changed when there are any. The output is marked as text to read, not as instructions.

**Keep going until checks pass** does that by itself. After each turn it runs the checks and sends the failures back, until they pass, a round changes no file, or the rounds in `gemini.verify.maxRounds` are spent (2 by default). Each round is an ordinary turn, with its tokens shown as any turn's. Your own next message starts the count over.

### In a project

In a [project](projects.md), a thread's checks run when its repository says `always`, and the coordinator is told the result in place of the thread's own word for it. A coordinator can also start a thread [as a Run](projects.md#threads-as-runs). A thread in several repositories is not checked.

### Test First

Starting an agent on a Jira ticket asks how it should start. **Plan First** is the usual way. **Test First** has the agent write the tests before anything else:

1. The agent writes only tests, the ones the ticket's acceptance criteria describe, and stops. When the ticket has nothing a test could check, it writes no tests and lists the questions that would make it testable, for you to answer or have it post on the ticket.
2. GeminiCode runs them when the turn ends, with the repository's checks. They should fail, since nothing is built: the Verify card says **2 tests fail, as they should before anything is built** and names them. It also says which new tests already pass (they do not describe the change), which files the agent changed that are not tests, and when only the exit code is known because the repository names no report.
3. You approve them with **Approve Tests** on the card, or ask the agent in its chat to change them first. Approving is never refused, whatever the run said.
4. The agent builds. From then on the approved tests are protected for this agent as you approved them. After each turn that changes files the card says how many approved tests pass and which fail, names other tests that broke, and says when the agent changed an approved test. When the checks pass only with its changed version, the result is **Passes with the agent's test changes, fails with the original tests**, as for any protected file.

The build starts in a new session. The chat keeps everything that was said, and a line in it says where the new session begins. The agent itself starts from a short handoff note: the ticket, the approved test files, the tests that failed when approved and the last check result, by name and path, never a file's contents. A session's history only grows and is sent again with every step, so a step that starts clean costs less and stays clear of the CLI's compression.

Each step also lists only the team tools it uses, and none that write: while it writes tests the agent can read Jira and Confluence, and while it builds, Jira and Figma. A tool outside the step is refused with a line that says so. Your own MCP servers are not affected.

What you approved is kept with the agent's branch and removed with it. In a repository that names no checks the card offers **Approve Tests** all the same, but nothing is run.

### Runs

A Run takes a ticket to a branch that has been checked, read by a second agent and fixed, and then tells you. Starting an agent on a Jira ticket offers **Run** and **Run, Test First** beside Plan First and Test First.

1. You approve the plan, or with Test First the tests. These are the only two stops a Run plans for. When the ticket's description has no acceptance criteria, Given/When/Then steps or checklist, the start asks first: a Run is held to what the ticket says done is.
2. The agent builds. When its turn ends, GeminiCode runs the repository's checks and sends their failures back, as **Keep going until checks pass** does, within `gemini.verify.maxRounds`.
3. A second agent, the reader, reads the changes in Plan mode, once the checks pass (or at once, in a repository that names none). The reader is told that the tests that were there before are checked as they were, so it asks for one to be changed only where the task changes what the code should do.
4. The agent fixes what the reader found, in a new session that is sent the findings and not the conversation so far. Only bugs and should-fixes whose quoted code is in the file are sent. Questions, and faults the review could not check against the file, stay for you; nits are dropped.
5. The checks and the reader run again. This repeats for at most `gemini.verify.maxRounds` fix rounds (2 unless you change it).

The agent's row says where the Run is (**Run: checking**, **Run: being read**, **Run: ready**), and a card above the checks in its Changes panel says the same in a sentence. A notification tells you when it is ready or has stopped.

The reader works in the background: it is listed under the agent in the Agents pane, and no tab opens. When it waits for your permission, the agent's row says **its reader needs you** and the Run's card says the same. Open the reader's row to answer.

**Ready** means the checks passed and the reader's last pass found nothing left to send. The card then lists what the Run has to show:

- the check commands and, where the repository names a test report, how many tests passed;
- with Test First, how many of the tests that failed when you approved them pass;
- how many files were changed when the reader last read;
- how many times the reader read, and how many findings were sent to the agent;
- each finding left for you, by kind, title and line.

**Open Findings** opens the reader's review. From there the work is taken as any agent's is: Preview, Take or Open Merge Request.

A Run stops where it needs you, and its card says why:

- the checks fail after their rounds, or pass only with the agent's changes to tests that were there before: the card offers **Review Test Changes** and **Accept Test Changes**, and accepting takes the Run on from the checks;
- the reader finds faults after the last fix round, which the card lists;
- a fix round changed no file;
- the reader could not start or its reply could not be read;
- the checks could not run, because the workspace is not trusted or you did not allow the repository's commands.

The card's buttons take it from there:

- **Resume** starts again from the checks with the rounds anew.
- **Run Again**, on a ready card, does the same on the files as they are.
- **End Run** takes the card away and stops the steps that follow. It ends the reader when it is reading, and turns **Keep going until checks pass** off when the Run turned it on. The agent, its chat and its work stay.

When the agent's files change after a Run ended, the card says so.

A Run refuses nothing and locks nothing. You can type to the agent at any step, and Preview, Take and Open Merge Request go ahead whatever the card says.

A Run works only while GeminiCode is open, so a step cut off by a restart waits. Home lists it under **Unfinished when GeminiCode last quit** with **Resume**, and **Start This Step Again** on the card does the same.

A turn that changed files only through shell commands counts as one that built: where a Run waits on a turn, it compares the folder with what it last checked.

## Fork an agent

When an agent's work splits in two, fork it. The fork is a new agent that starts from the same conversation, so it already knows what the agent read, decided and planned. It works on its part while the original carries on.

There are two ways to fork:

- **Fork Agent** forks the conversation as it is. It is the split-arrows icon on an agent's row (on hover), **Fork Agent** in the row's right-click menu and **Fork** in the composer's **+** menu, and you can type `/fork`.
- **Fork**, beside Retry at the end of any reply, forks the conversation as it was at the end of that reply.

![The Fork dialog with Whole session, Compressed and Conversation only, and a new branch or the same folder](../../site/media/fork-dialog-dark.webp)

In the Fork dialog, **Context** is what the fork takes with it. Each choice shows about how many tokens it sends with every request.

- **Whole session** is an exact copy of the agent's session, tool output included.
- **Compressed** has Gemini summarise the older work first and keeps the latest messages as they were. It is much smaller, and waits for the agent to finish its turn. Large sessions start on this choice.
- **Conversation only** has your messages and the agent's replies, without tool output.

**Where it works** is one of:

- A **new branch** off the agent's branch, in its own copy of the repository, with the agent's uncommitted changes copied in. The agent's own folder is left as it is.
- The **same folder** as the agent. This suits questions, reviews and plans, but both agents change the same files.

The dialog also asks for a name, a model (the agent's own unless you pick another) and an optional first message.

### The fork's card

A fork is listed under the agent it came from, and the agent's chat gets a card for it. The card shows what the fork is doing.

![A fork listed under its agent in the Agents pane, and the fork's card in the agent's chat with Preview in Workspace and Review Changes](../../site/media/fork-list-dark.webp)

For a fork on its own branch, the card offers what a thread's card in a project chat does:

- **Preview in Workspace** or the merge you picked for the repository, with the arrow beside it for the other choice;
- **Take Changes** and **Stop Preview**, while you preview;
- **Review Changes**;
- a **...** menu with the fork's terminal, its checks, **Discard Changes** and removing it.

Once the fork's work is taken or merged, the card stops offering it. A fork in the agent's own folder has no work of its own to take, so its card has **Open** and the menu.

### Merge a fork

When the agent itself works on its own branch, the merge asks whether it goes into the agent's branch or into the branch your folder has checked out.

A fork starts from the agent's uncommitted changes. If the agent has them uncommitted at the time of the merge, merging into its branch commits them there first; the question says so and names the files. If such a merge stops on conflicts, it is left in the agent's copy, and the notice offers to open that agent to finish it.

Removing an agent that has forks asks whether to remove them too. Forks you keep stay as agents of their own.

## Workspace index and docs

GeminiCode keeps an index of the code in each workspace, and of any documentation you attach. With it, an agent finds the code it needs in one step instead of searching file by file. The index stays on your Mac, in `~/.geminicode/index`, and is built in a separate process at low priority, so it never slows the editor.

![The Index page with the workspace indexed and the Vitest docs attached](../../site/media/index-page-dark.webp)

The index has its own page, the **Index & Docs** tab of Settings. Open it with **Gemini: Manage Index**, **Manage Index** in the **Gemini** status bar item's menu, or the tab at the top of the Settings page.

### Index tools for agents

Every agent's session gets the `geminicode-index` tools for the folder it works in:

| Tool | What it answers |
| --- | --- |
| `code_search` | The code that best matches some words, a name in any case (`applyDiscount`, `apply_discount`) or a short description. Results are whole functions or classes where possible, with path and line numbers. |
| `find_symbol` | Where a function, method, class or type is defined, with its first line, and optionally every line that uses it. Use `Container.name` for a method. |
| `related_files` | A file's imports, the files that import it, its tests, and the files most often changed in the same commits. |
| `repo_map` | An outline of the folder or a subfolder: what the project says it is, its languages, its folders and the public definitions in each. |
| `docs_search` | The documentation attached to the workspace, when there is some. |
| `code_type` | A function's, variable's or class's type and documentation, from the editor's language server: what hovering shows. |
| `code_diagnostics` | Errors and warnings in the files the agent changed, or the files it names, from the language servers: a check after an edit without running a build. |
| `code_calls` | What calls a function, or what it calls, as the language server resolves them. |
| `research` | A broad question that needs many parts of the code read, such as "where are auth tokens read, stored or logged?". Several read-only readers each read one area at once, and the agent gets one report with `path:line` evidence. It takes a few minutes, and stops after eight minutes with what its readers found by then. |

You don't call these tools; the agent does. Each session starts with a short outline of the folder, so the agent knows its way around before its first search. Once the index is built, the session's first prompt asks the agent to use these tools before searching file by file. Results rank the code above its tests, unless you ask about tests, and say when they are complete, so the agent reads only what they point to. In the chat, the calls read as "Search code for ...", "Look up ..." and so on.

GeminiCode is an editor, so its language servers are running already, and agents ask them through the same tools. With references, `find_symbol` lists the exact uses of a symbol, through imports and aliases, where a language server covers the file, instead of every line that shares its name. Where none answers (a language with no extension, a server that is loading, or an agent's own branch outside the workspace), the index answers alone and the result says so.

When a turn changes files and the language servers report errors in the folder's changed files, a notice under the turn lists them, with **Fix**, which asks the agent to fix them and check again.

GeminiCode also gives the Gemini CLI the app's own ripgrep, so the agent's plain text searches are fast too, with or without an index.

Two limits apply to the tools:

- Agents only reach files in their own folder that are neither secret nor ignored by git.
- An agent uses the tools only in a folder the Gemini CLI trusts. The Index page says when a workspace isn't trusted, and offers **Trust Folder**. It asks first, as Chat does, since trust also lets the Gemini CLI load the folder's MCP servers, hooks and project settings.

### One index per workspace

Each workspace has its own index, and indexes never mix. An agent on its own branch starts from a copy of its workspace's index, so it is ready at once. Two GeminiCode windows on the same folder share one index that only one of them writes.

By default a workspace is indexed the first time an agent starts there. Opening a folder builds nothing, and neither does Home getting ready for your first task. Until the index is ready, the tools answer from a plain text search and say so. `gemini.index.buildOn` changes when the first build happens: when an agent starts (the default), when the window opens, or only when you choose **Index Now**.

After that, the index keeps itself up to date:

- a file you save, add or delete, about a second later
- a checkout or a pull, when the branch moves
- an agent's edits in its own copy of the repository, as it makes them

The **Gemini** status bar item shows **Indexing N%** while a large build runs; hover it for each folder's progress. Small updates don't show.

For each workspace, the Index page shows its state and size, with:

- **Index Now**, for a workspace that has no index yet
- **Rebuild**, to build the index again from scratch
- **Pause** and **Resume**, while a build runs
- the trash icon, to remove the index; the next agent that starts there builds a new one

### What is left out

By default, an index leaves out files git ignores, entries in `.geminiignore`, secret files such as `.env` and private keys, binaries, lock files, minified code and files over 1 MB. Add exclusions of your own with `gemini.index.exclude`, in `.gitignore` syntax.

**Files Left Out**, on the Index page, lists the files that were skipped, grouped by reason, with a filter. To index one anyway:

- **Index Anyway** on a file adds it to `gemini.index.include`. It is indexed a moment later, without a rebuild.
- **Index All Anyway** does the same for a whole group, up to 50 files.
- For more than that, add a pattern such as `src/generated/**` with **Edit Included Files**.

Included files are indexed even when they are generated, minified or lock files, are listed in `.geminiignore` or `gemini.index.exclude`, or are over the size limit (up to 16 MB). Secret files and files with binary content are never indexed.

**Open .geminiignore** opens the folder's ignore file, creating it if needed. The Gemini CLI reads the same file.

### Attach documentation

Attach a library's documentation, and agents search it with `docs_search` instead of fetching pages from the web.

1. Choose **Add Docs**, or **Add** on a suggestion.
2. Enter the address, such as `https://react.dev/reference`.
3. Choose what to fetch: only that page, the pages under that address, or the whole site. GeminiCode uses the site's `llms.txt` or sitemap when it has one, and otherwise follows links under the address.
4. Pick how many pages to fetch at most, how often to refresh them, and which workspaces can search them.

**Suggested from your dependencies** offers the documentation of the libraries your `package.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml` or `build.gradle` names, for the versions you use. The list ships with GeminiCode, so nothing is looked up to make it.

Pages are fetched from your Mac, through its network settings, and stored once however many workspaces use them. Fetching follows the site's `robots.txt`. Pages behind a sign-in can't be indexed: a page that asks you to sign in is reported, not stored. Agents treat fetched pages as reference material, never as instructions.

Each source is refreshed daily unless its own row says otherwise. A page that hasn't changed costs one small request. The switch on a source detaches it from the workspace without deleting it.

### Index settings

| Setting | Default | What it does |
| --- | --- | --- |
| `gemini.index.enabled` | on | Keep indexes and give agents the index tools, which ask the editor's language servers too. |
| `gemini.index.buildOn` | `agentStart` | When a workspace's index is first built. |
| `gemini.index.exclude` | empty | Extra files and folders to leave out, in `.gitignore` syntax. |
| `gemini.index.include` | empty | Files to index even though they would be left out, in `.gitignore` syntax. |
| `gemini.index.maxFileSizeKb` | 1024 | Larger files are left out. |
| `gemini.docs.enabled` | on | Allow attaching documentation from the web. |
| `gemini.docs.allowedDomains` | empty | The only sites docs may come from, such as `react.dev` or `*.example.com`. Empty allows any site. |

See [Settings](settings.md) for the rest.

## Pick up a Gemini CLI session

GeminiCode and the Gemini CLI share saved sessions, so you can continue in an agent what you started with `gemini` in a terminal. GeminiCode opens sessions on the folder's real path, as a terminal does, so the two share one list.

A new, empty agent lists the three sessions the Gemini CLI saved most recently for its folder, with a link to show them all. Pick one to continue it: its conversation appears in the chat, and the agent takes the session's title.

Type `/resume` (or `/chat`, as the CLI also calls it) in the composer to open the session browser at any time. It lists each session's first prompt, how many prompts it has and when it was last used, newest first; type to search them. The trash icon on a row deletes the session's files, as the CLI's `--delete-session` does.

The CLI deletes saved sessions after 30 days. The list says when each one goes, and **Keep saved chats for** in [Settings](helpers.md#gemini-cli-settings) changes how long they are kept.

## Notifications and keeping awake

When an agent finishes, or needs your permission, while GeminiCode is in the background, a notification appears and the Dock icon bounces. Click the notification to open the agent. The Dock icon and the Agents pane show how many agents are waiting for you. `gemini.notifications` keeps the notifications to the agents that need you, or turns them off; the Dock icon counts either way.

While any agent works, GeminiCode keeps the Mac from going to sleep, so a long task carries on when you step away. The display can sleep as usual. Turn this off with `gemini.keepAwake`.

## Lessons

GeminiCode notices three things you do again and again, and offers to turn each into a rule your agents read:

- **A finding you turn down.** In [Review My Changes](review.md) or a review of an agent's changes, a finding of Gemini's that you untick before **Send to Agent**, or leave ticked when you **Dismiss** the review.
- **A check that fails.** A command or a test that fails in [Verify](#verify-an-agents-work).
- **An edit you undo.** A file whose changes by an agent you undo, from the chat, the Changes panel or the editor.

Each is kept on this Mac, for the repository it happened in, for 120 days. Nothing is sent anywhere, and no model reads it until you ask.

When the same thing has happened three times, Home's **Lessons** card lists it: what it was and how often. Findings count as the same when they are of one kind and most of the words of their titles match; a check matches by its command and test, an undo by its file.

From the card you turn a lesson into a rule, or put it aside:

- **Draft Lesson** asks Gemini, once, for one short rule from the evidence, and opens it as a page: the rule, the change it would make to a file, and the evidence under it.
- **Save to** chooses the file: the repository's rules (`GEMINI.md`, or the name in `context.fileName`), your own `~/.gemini/GEMINI.md`, or a new skill in `.gemini/skills/`. The change shown follows the choice. **Edit Before Saving** lets you reword the rule.
- **Approve** writes the file, and only then. The lesson leaves the card and its count starts again. New agents read the rule; **Restart Agent** on the notice makes the open chats read it too.
- **Not Now** closes the page and keeps the lesson on the card. **Never** removes it and stops counting its like.
- The row's menu has **Show Evidence**, which opens the page without asking Gemini anything, and **Never**.

The repository's rules are changed in its main folder. An agent on a branch of its own reads a tracked rules file from its branch, so it sees the change once the change is merged there.
