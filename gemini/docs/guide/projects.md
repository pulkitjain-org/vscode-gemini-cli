# Projects

Some work is too big for one agent: a feature that touches the API, the app and the docs, or a list of fixes that can go in parallel. A project hands that kind of work to a team of agents. You talk to a **coordinator**, which splits the work into **threads**. Each thread is an agent on its own branch, in one or more repositories, and you review and take each thread's work when it's right.

![A project chat where the coordinator has started a thread per repository, each waiting on an approval](../../site/media/project-chat-dark.webp)

## Start a project

1. Choose **New Project** at the top of the Agents pane and pick a folder in a Git repository, either an open workspace or any other folder. You can also right-click a repository in the pane and choose **New Project**.
2. The project chat opens at once, named after the repository. Describe the work and press Return.

To start one from Home, open the chevron beside **On a branch**, pick **New Project in** your repository, describe the work and choose **Start Project**.

The coordinator plans the work and starts a thread for each part.

> [!NOTE]
> A project needs a repository the Gemini CLI trusts, since the CLI loads a project's tools only in trusted folders. The first time you pick a folder for agents, GeminiCode asks once (see [Folder trust](review.md#folder-trust)). Coordinators run in `~/.geminicode/projects`, which GeminiCode trusts itself. Threads check out their branches in `~/.geminicode/worktrees/<repository>`, which is trusted along with the repository.

![The coordinator starting two threads, whose cards update as they work](../../site/media/showcase-projects-dark.webp "clip")

## Talk to the coordinator

The coordinator plans, starts threads, passes your follow-ups to them and answers questions about their progress. It never edits files or reads the code itself. It runs in an empty folder of its own, on a Flash model unless you pick another in its chat, and reads the repository's context files, such as `GEMINI.md` and `AGENTS.md`. Once a repository's [index](agents.md#workspace-index-and-docs) is built, the coordinator also gets its outline (folders, languages and public definitions), so it points the threads it starts at the right parts of the code.

Only your messages wake the coordinator. When a thread finishes, asks something or fails, you take it up in that thread, and the coordinator sees what changed the next time you write to it. A follow-up about work a thread already has goes to that thread, whether it's working, waiting or done.

You can write while the coordinator works. The coordinator's turn is never interrupted for a message, so Return and ⌘Return both wait: your message shows above the input as **Goes to the coordinator after this turn**, with **Edit** and **Remove**, and is sent as soon as the turn ends. If you stop the coordinator, your messages stay there until you choose **Send now**.

If a coordinator turn fails, for example on a quota or network error, the error offers **Retry**, which sends the coordinator what that turn was given again. Your next message carries it too, so nothing you wrote is lost.

**Compress** works in the project chat as in any chat: type `/compress`, use the **Compress** link in the usage popover, or use the card offered once the context passes 40%. The coordinator's summary lists its threads, and its next turn is given its role and the project memory again.

## Threads

Each thread has a card in the project chat that shows its state, branch, changed lines and time, and updates in place. A line of three steps on the card, **In the thread**, **Previewing in your workspace** and **Taken**, shows where its work is. Click the card's title, or **Open**, to open the thread's chat in a tab of its own. A thread's questions and permission requests stay in its own chat; the card offers **Open to Answer**.

![Finished thread cards in the project chat, with the side panel counting threads by state and each thread's requests](../../site/media/project-threads-dark.webp)

In the Agents pane, each project is a row under its folder, with its threads below it. A project with more than one repository belongs to no one folder, so it is listed in a **Projects** section of its own at the top of the pane.

Each thread runs in a copy of the repository of its own, with all of its rules, and a thread's agent starts while its copy is being set up. If you quit during that setup, the thread keeps its brief: when the project opens again, the setup runs again and the thread gets its brief then.

When the coordinator passes a note to a thread that is working, the note shows above the thread's input as **From coordinator: goes after this turn**. It is sent when the turn ends. **Send now** gives it to the thread after its current step, and **Remove** drops it. A note held while a thread is being set up survives quitting, and is sent when the project opens again.

### How many threads run at once

At most four of a project's threads work at once (`gemini.projects.maxRunningThreads`). A thread started beyond that, by you or the coordinator, waits. The side panel lists it with **Starts when a running thread finishes** and how many are running, and it starts by itself when a running thread finishes its turn, is merged or is removed. Notes the coordinator sends it meanwhile wait with it. A thread that is waiting for plan approval or is done doesn't count as running.

When today's Gemini quota is over 90% used, as the usage meter in the status bar reads it, new threads wait too. A banner in the side panel says how many it is holding and when the quota resets. They start when it resets, or at once with **Start Anyway**. A sign-in with an API key has no quota to read, so nothing waits for it.

### Threads as Runs

For work that changes code and will be merged, the coordinator can start a thread as a [Run](agents.md#runs): after the thread builds, GeminiCode runs the repository's checks, has a second agent read the changes, and has the thread fix what it found.

The coordinator then hears once, when the Run is ready or has stopped, in place of the thread's own word that it is done. It is told what was checked, how many findings were fixed and which are left for you. It hears with its next turn, as with any thread's report, including when the Run ended while the project's chat was closed.

The thread's card in Changes is the Run's card, with the same buttons, and its reader is listed under the thread in the Agents pane while it reads.

A thread that works in several repositories is not started as a Run, and neither is one that only reads or answers.

## Start a thread yourself

Choose **New thread** in the project chat's **+** menu, or **New Thread** on the project's row in the Agents pane. Give it a title, what it should do, a branch and a model, and choose **Start thread**. It starts at once, and the coordinator is told afterwards.

Tick **Plan first** to have the thread write a short plan and wait for **Approve Plan** before changing files.

![The New thread dialog with a title, a brief, a branch and Plan first](../../site/media/project-new-thread-dark.webp)

## Fork a thread

**Fork Agent** works on a thread too: use the split-arrows icon on its row, the row's right-click menu, the **+** menu, `/fork`, or **Fork** at the end of any reply.

The fork is a new thread in the same project, on a new branch made from the thread's branch with its uncommitted changes. It starts with the thread's conversation (whole, compacted, or the conversation only), gets a card in the project chat, and the coordinator hears about it with your next message.

A thread that works in several repositories can't be forked.

## Preview a thread's work, then take it

When a thread finishes with changes, its card offers **Preview in Workspace** and **Review Changes**. **Review Changes** opens the thread's changes as a diff and leaves your workspace alone.

**Preview in Workspace** copies the thread's changes into your own checkout of the repository as uncommitted files, so your local server and tests run with them. Nothing is committed, staged or merged, and your branch, its index and HEAD stay as they are. The card says how many files are in your workspace, and the status bar shows **Previewing:** and the thread's name; click it for the same choices as the card. In Source Control, the previewed files carry a **P**.

![A thread's card while its work is previewed in your workspace, with Take Changes and Stop Preview](../../site/media/try-workspace-dark.webp)

While you preview a thread's work:

- **Ask for Changes** opens the thread's chat. When its turn ends, your workspace updates by itself, and the card counts the updates.
- Edit the files yourself. Your edits stay, and **Send My Edits to the Thread** copies them into the thread's copy, so its next turn builds on them.
- **Take Changes** makes the changes yours and finishes the thread. They stay in your workspace, uncommitted, until you commit them. Committing the previewed files yourself takes them too. Work is taken once: after this, merging the thread's branch is refused, since it holds the same work as commits.
- **Stop Preview** removes the thread's changes from your workspace. Edits you made yourself stay, and **Preview in Workspace** brings the changes back.

Only one agent's work is previewed in a workspace at a time, so previewing another offers **Switch Preview**.

A few files don't update straight away:

- When the thread and you changed the same lines of a file, the file gets conflict markers and updating pauses. **Open the Conflict** opens the file, and updating carries on once it's resolved.
- A file that can't be merged with yours (a binary file, a link, or one deleted on one side) is left as you have it, and the card names it.
- A file with unsaved edits updates when you save it.

The card's **More** menu holds **How Preview Works**, **Open Terminal in the Thread's Copy**, **Run Checks There**, **Discard Changes…**, **Restore Discarded Work** and **Remove Thread…**.

- **Discard Changes…** puts the thread's copy back where it started and takes its changes out of your workspace. The work is saved in git, under `refs/geminicode/discarded/`, so **Restore Discarded Work** brings it back until you remove the thread.
- **Remove Thread…** deletes the thread with its copy and, unless you choose **Remove, Keep Branch**, its branch. The question says what the copy holds. With uncommitted files the button reads **Commit and Keep Branch**: they are committed to the branch first, so the branch holds all of the thread's work. While you're previewing its work, it also asks whether to take the changes or stop the preview.

A thread that finished without changes, such as an assessment, offers **Open** to read its answer. Once a thread's work is taken, the coordinator starts a new thread for further work, and reopens a finished one only when you ask.

### Merge commits instead

The chevron beside the card's **Preview in Workspace** offers **Merge into Your Branch** and, with GitLab connected, **Open Merge Request**. It remembers your pick for the repository. **Merge into Your Branch** commits the thread's work on its branch and merges that branch into the branch your folder has checked out, which finishes the thread.

![Finished thread cards with Preview in Workspace and Review Changes, and one card's menu with Open Terminal in the Thread's Copy, Run Checks There, Discard Changes and Remove Thread](../../site/media/project-merge-dark.webp)

## Several repositories

A project can hold more than one repository, such as a content site and the app that reads it. Add one with **Add repository** in the project's settings.

- Each thread gets a copy of each repository it needs, side by side in its folder, on the same branch name.
- The coordinator picks the repositories for each thread from what you asked, and asks you when it can't tell. A thread can also add another repository itself in the middle of a task.
- When you start a thread yourself, tick the repositories it works in.
- **Preview in Workspace** tries each repository's work in your checkout of that repository. With Merge into Your Branch remembered for the repository, each repository has its own **Merge into Your Branch** on the card, and the thread stays open until every repository with changes is merged.

## Project settings and memory

Open the project's settings with the gear in the project chat's side panel, or with **Project Settings** in the **...** menu on the project's row in the Agents pane.

**General** shows the project's open threads, merged threads, lines changed and repositories, and holds:

- **Name**, shown in the Projects list and on the project chat's tab.
- **Repositories**, to add or remove one.
- **Defaults for new threads**: the thread model, **Plan first**, and a **Branch prefix** put before each thread's branch name.
- **Clean Up...**, the same Clean Up as in Settings. A merged thread keeps its copy of the repository, with its dependencies and builds, so it can carry on. Clean Up lists the copies whose work is all merged or taken and removes them with their branches once you agree. Each thread keeps its chat, and starts a new copy from what the repository has checked out when you open it again.

![Project settings, General, with two repositories and defaults for new threads](../../site/media/docs/project-settings-dark.webp)

**Memory** holds what every thread and the coordinator read:

- **Project instructions**, for a project with one repository: conventions and anything you'd otherwise repeat. With several repositories the same field is **How the repositories connect**: what each repository owns and where they meet, such as APIs, data models, URLs and release order.
- **Context files**: Markdown files kept in the project's folder. For each one, choose whether the coordinator, the threads or both read it.

Under **Also read**, the page lists each repository's own rules files, which its threads read as they are, and estimates how many tokens the memory adds to each thread's first request.

For a new project, Gemini drafts the memory from the repositories for you to review, and **Draft with Gemini** drafts it again. Saved changes apply to new threads and to the coordinator's next turn.

![Project settings, Memory, with project instructions and context files](../../site/media/docs/project-memory-dark.webp)

## The side panel

When the project chat is at least 1000 px wide, a panel on its right shows the project at a glance:

- how many threads are in each state (waiting to start, working, waiting on you, with a plan to approve, done, merged back)
- each thread, with how many requests its chat has made; click one to open it
- the project's total requests, and its repositories when it has more than one
- the quota banner with **Start Anyway**, while new threads are held

A request is one prompt the thread was sent, with its answer; the Gemini CLI doesn't report how many model calls a turn made. Drag the panel's left edge to resize it, and double-click the edge to reset it. The gear at the top opens [Project settings](#project-settings-and-memory).

## Remove a project

Right-click the project's row in the Agents pane and choose **Remove Project**. It lists how many threads go with it, then offers:

- **Remove and Delete Branches** deletes the project chat, its settings and memory, and each thread with its folder and branch.
- **Remove, Keep Branches** does the same but leaves each thread's branch in its repository, with any uncommitted files committed to it first (**Commit and Keep Branches**).
- **Archive** puts the project and its threads under **Archived** instead, with nothing deleted.

A thread whose work you're previewing in your workspace asks first whether to take the changes or stop the preview.

Removing a thread first stops its setup script and the command it is running, so its folder can be deleted whole. If a folder can't be deleted even then, GeminiCode says so, tries again the next time it starts, and lists it under Settings' **Clean Up** as a left-over folder.

## Turn Projects off

Projects are on by default. To hide them, turn off `gemini.projects.enabled` in Settings. **Gemini: New Project** in the Command Palette then offers to turn them back on.
