# Team tools

Most tasks start somewhere else: a Jira ticket, a review comment, a failed pipeline, a Figma frame. GeminiCode connects to Jira, Confluence, GitLab, SonarQube, Snyk and Figma with your own account, so agents can read all of that for themselves. They read tickets, pages, merge requests, CI logs, quality checks and designs, and draft Confluence pages for you to review. You can go from a ticket to a merged merge request without leaving the app.

Everything runs from your Mac, over your VPN. Nothing goes through a GeminiCode or Google service except what an agent reads, which goes to Gemini as part of its prompt. Nothing is written to Jira, Confluence or GitLab without your click or your approval on a permission card.

## Connect your tools

Open **Connections** from the Command Palette (**Gemini: Connections**), the **Gemini** status bar item's menu, the Agents pane's **...** menu, or its tab at the top of the [Settings page](helpers.md). Each tool shows who you're signed in as, the server and when the token expires. The status bar item's tooltip lists each connected tool's state.

| Tool | How it connects | What you need |
| --- | --- | --- |
| Jira (Cloud) | REST API, your email and an API token | A token from id.atlassian.com; **Create Token** opens the page. **Add Another Jira** connects more sites. |
| Confluence (Cloud) | REST API, with the account of a Jira site you connected | Nothing to paste: **Use My ... Jira Account** turns it on for that site. |
| GitLab | REST API v4, a personal access token | Scope `api` to open merge requests and comment (`read_api` can only read). **Create Token** opens GitLab's page with the name and scope filled in. VPN on. |
| SonarQube | Web API, a user token | VPN on. |
| Snyk | Your Snyk CLI | `snyk` installed, `snyk config set endpoint=<your Snyk>` and `snyk auth` once. VPN on. |
| Figma | The Figma desktop app's Dev Mode MCP server | A Dev or Full seat, with the Dev Mode MCP server turned on in Figma's preferences. |

Each token is checked as you paste it, then kept in the macOS keychain. It never goes to a settings file or an agent's environment. When a tool refuses your token, GeminiCode stops calling it with that token, and Connections asks you to replace it.

When a VPN-only tool doesn't answer, GeminiCode says "Can't reach ... Check that your VPN is on" rather than waiting, and the other tools keep working. For a while after a server stops answering (30 s, then 1, 2 and up to 5 minutes), calls to it fail at once, and agents read one line, such as "GitLab is unreachable right now (VPN?)". When the wait ends GeminiCode tries the server again, so it comes back by itself once your VPN is on.

Reads and writes treat a slow server differently:

- A read that meets a busy server (it answers 429, 502, 503 or 504) is tried once more, after the wait the server asks for when that is 5 seconds or less.
- A write is never sent twice. It may take 20 seconds. One that gets no answer in that time says it may have gone through, and stays open in the [audit log](#audit-log) until you check.

### Several Jira sites

If you work with more than one Jira, such as two client teams' sites, connect the first as usual, then choose **Add Another Jira** under Jira in Connections. Give each site a **Name**, such as the team or client: Home shows it above that site's tickets. **Remove** disconnects a site and deletes its token from the keychain.

With several sites:

- **Your tickets** on Home groups your tickets by site, each with its own sprint. A site that can't be reached keeps its last tickets, dimmed, and says so.
- A ticket goes to the site it belongs to. A link goes by its address. A key goes to the site its project was read from, and a key GeminiCode has never seen is looked for on every site.
- A key that two sites both have is refused rather than guessed, and the agent is asked for the ticket's link instead.
- A search runs on every site, and its result says which sites didn't answer or had more matches than it shows.
- The audit log names the site of each write.

### Confluence

Confluence on Atlassian Cloud shares one account and token with Jira on the same site, so there is nothing to paste. Connect Jira first, then under **Connect Confluence** choose **Use My ... Jira Account**. **Turn On for Another Site** does the same for another Jira site you connected.

## Team defaults

A checked-in `.gemini/geminicode-tools.json` saves everyone typing addresses. It never holds tokens.

```json
{
  "jira": { "site": "https://acme.atlassian.net", "projects": ["ACME"] },
  "gitlab": { "url": "https://gitlab.acme.internal", "releaseBranches": "release/*", "defaultTarget": "develop" },
  "sonar": { "url": "https://sonar.acme.internal", "projectKey": "acme-checkout" },
  "figma": { "viewports": ["Mobile", "Tablet", "Desktop"] },
  "checks": { "commands": ["npm test"], "afterTurn": "ask" }
}
```

For Jira:

- `jira.projects` lets lower-case branch names such as `acme-412-gift` count as tickets.
- `jira.commentVisibility` (a project role, such as `Developers`) limits who sees comments agents add, and the comment a move posts, whether you move the ticket or an agent does.
- `jira.transitions` names your workflow's transition ids for the moves GeminiCode suggests: `{ "start": 21, "review": 31, "done": 41 }` for starting on a ticket, opening its merge request and merging it. Without them, GeminiCode looks for the In Progress, In Review and Done statuses by name. Jira lists a workflow's ids under its transitions in the workflow editor.

For GitLab and SonarQube:

- `gitlab.releaseBranches` is the pattern of your release branches.
- `sonar.projectKey` can also come from the repository's `sonar-project.properties`.

For Figma:

- `figma.viewports` names the screen sizes **Add Figma Design** asks a frame for, such as `["Mobile", "Tablet", "Desktop"]`. Without it, your own `gemini.figma.viewports` setting names them, and without that the sizes are XS, S, M and L.
- `figma.designSystem` names your team's design system in Figma, for [Sync Design System](#your-design-system).

`checks` names the commands that say whether a change works, for [Verify](agents.md#verify-an-agents-work):

- `commands` run in order in the repository's top folder. There can be at most eight, and the first that fails ends the run.
- `afterTurn` is `ask` (run from the Changes panel, the default), `always` (run after each turn that changed files) or `never`.
- `protected` lists globs of the files whose original version counts. Without it, tests, lockfiles, `package.json` and test configuration are protected.
- `report` lists where the commands write JUnit XML, as files or folders inside the repository (at most eight), so a result can name the tests that failed.

> [!IMPORTANT]
> Once you've connected, remove any `jira` and `gitlab` entries of your own from `mcp.allowed` and `mcpServers` in your Gemini settings. While they are there, agents see two sets of Jira and GitLab tools. GeminiCode's own servers, such as `geminicode-tools`, `geminicode-project` and `geminicode-browser`, are always allowed, even when your Gemini settings have an `mcp.allowed` list without them; only `mcp.excluded` keeps them out. The terminal's `gemini` doesn't get these tools.

## Home

**Home** opens in front of your restored tabs every time GeminiCode starts, unless you turn off `gemini.home.openOnStartup`. Below the composer, three cards show your team's work. The **Agents** and **Gemini** cards are there too; see [Agents](agents.md#home).

**Pending on you** lists the merge requests you're asked to review or assigned to finish, then your own under **Mine**, each with its pipeline and approvals. The reviews come in the order they need you: those you started, then those where you are the only reviewer, then the longest waiting. One the author must fix first, with conflicts or a failing pipeline, goes after them, and drafts and reviews you already gave go last. Under **Mine**:

- A merge request that can merge shows **Merge...**.
- One with open threads says how many, with **Address Comments**, which opens them in GeminiCode ([below](#address-comments-on-your-merge-request)).
- One whose pipeline failed shows **Fix**. When it has open threads too, the row keeps **Fix** and has **Address Comments** in its menu.

**Your tickets** lists every open ticket assigned to you. The current sprint's come first, under the sprint's name with how many are done, then the rest under **Not in this sprint**. With several Jira sites, each site has its own group. A ticket not yet started has **Start**, and every ticket's menu has **Start Agent**, **Add Comment...**, **Log Time...**, **Move...** and **Reassign...**. Starting asks how: **Plan First**, where the agent writes a plan and waits for your OK, or [**Test First**](agents.md#test-first), where it writes the tests and waits for you to approve them.

**Quality** shows the SonarQube gate and Snyk on the release branch, with **Fix**. It is off until you turn it on with **Customize**.

**Customize**, the gear, hides and reorders cards and picks the release branch for Quality.

A card shows its first few items. When it has more, **Show all** opens the whole list in a popup, with a filter for long lists. Click an item to open it, as on the card: a ticket or merge request opens and leaves the list open, and an agent opens in its tab. In the merge requests' popup each row also names its repository after the `!number` (point at it for the full `group/repo` path), and the filter matches it, so merge requests with the same title in different repositories stay apart.

A ticket opens in your browser. A merge request, clicked on Home, in the merge request panel or on a team page, opens in GeminiCode's browser; `gemini.team.openMergeRequestsIn` makes it your default browser instead, and **Open in GitLab** in a card's menu always uses the default browser.

The ticket and merge request actions are also in the Command Palette: **Gemini: Jira and GitLab Actions...** offers Open Merge Request, Run Checks, Run Checks on a Branch, Move, Log Time and Reassign, then asks which ticket, agent or branch.

Home shows the last data at once and refreshes each tool in the background. When a tool can't be read, a banner says why:

- With the VPN off, VPN-only cards keep their last results, dimmed, with their time. A banner per server says so, such as "GitLab is unreachable, probably the VPN. Showing results from 10:42.", with **Retry**. It clears by itself once the server answers.
- When a server refuses your token, a banner such as "Jira rejected your token." offers **Replace Token...**, which opens Connections.

**Unfinished when GeminiCode last quit** appears only after GeminiCode quit while something was running. Nothing is redone on its own. The card lists:

- A flow tab (Move, Open Merge Request, Review), to **Reopen** from the same inputs or **Discard**.
- A write whose result never came back. Check in the tool before doing it again, then choose **Mark as Checked**.
- A [Run](agents.md#runs) cut off at its checks or its reader, with **Resume**, whether or not a tool is connected.

A chat whose agent was working when the app quit says so under the last message.

## In chat

Paste a Jira key or link, a GitLab merge request or issue link, a Figma link with a node, or a Confluence page link, and it becomes a chip with the tool's logo. Sending attaches the ticket, merge request or page, or a hint to read the design. Click a chip, in the composer or in a message you sent, to open its ticket, merge request or frame.

**From your tools** in the **+** menu picks a ticket or merge request, or takes a Confluence page's link. Tool calls show the tool's logo and what they did, such as "Read ACME-412".

**Figma Design...**, under **From your tools**, opens **Add Figma Design**: a frame link for each screen size, as designers lay a design's sizes out side by side. Paste several links at once and they fill the rows in order; **Add Size** adds a row. The design becomes one chip, and clicking it opens the dialog again to change the sizes. Figma reads one open file at a time, so a frame from another file makes the agent ask you to switch files when it gets there.

## Your design system

When your team's design system is a Figma file of its own, GeminiCode can read it once into the repository, so agents build every design with your tokens and components and nobody has to share the design system again.

Name the file in the team defaults:

```json
{
  "figma": {
    "designSystem": {
      "name": "Acme DS",
      "file": "https://www.figma.com/design/AbC123/Acme-DS",
      "pages": ["Foundations", "Components"],
      "tokens": "src/styles/tokens.css",
      "codeConnect": true
    }
  }
}
```

Until the team file names one, **Add Figma Design** offers **Set Up Your Design System**, which says what to add and offers **Copy Example**.

Sync Design System is one of the developer tools, so turn on `gemini.developer.showTools` first. Then:

1. Open the design-system file in the Figma desktop app, and open each page you named once. Figma reads a page only after it has been opened in the session, and gives an unopened page as an empty canvas.
2. Choose **Sync Design System** on Figma's row in Connections, or **Gemini: Sync Design System** in the Command Palette.
3. Read what the sync says changed since the last one, such as "4 new tokens, 1 component removed". **Review Changes** shows each file's diff, and **Write Files** writes them.
4. Commit the files like any other change.

When several repositories in the window name a design system in their team defaults, Sync asks which one to sync: on the Connections page in a menu under the button, from the Command Palette in a picker. The repository of the file in front comes first.

The sync writes:

- a skill in `.gemini/skills/design-system/` (or the folder `skill` names), with the rules for using the design system;
- `references/tokens.md`, every variable with its value, and `references/components.md`, every component with its variants;
- the tokens as CSS custom properties, when `tokens` names a file.

Syncing again keeps the rules you wrote in the skill's **Rules** section.

Once the skill is there, a prompt with a Figma design asks the agent to load it and build with its tokens and components. Colours in the design that are tokens come to the agent with their names, such as `#2F5BD3 (color/brand/primary)`. `codeConnect` turns Code Connect on for this repository; it is off unless the file says so.

### Which pages the sync reads

GeminiCode reads the pages you named, up to eight. A name matches whatever its case and spacing, so `"└─ colors"` finds a page named `└─  colors `. When `pages` is left out, the sync reads every visible page, as long as the file has no more than eight. Figma limits how many reads its Dev Mode server answers a day, so a larger file has to name its pages.

On each page, the sync reads the outline for its components, then the variables of each visible frame at the top of the page, one frame at a time, so it also finds the styles used inside instances. Figma gives each variable's value in the mode the file shows, and only the variables a frame uses, so sync the pages that show the whole design system, such as its foundations.

The sync stops rather than write a design system with parts missing:

- A page you named but haven't opened in Figma comes back empty, so the sync stops and names those pages for you to open.
- It reads at most 40 frames. When the pages hold more, it stops and asks you to name fewer pages.

A name the file has no page for gets a warning, and the other pages still sync.

## From ticket to merge request

A ticket's whole journey can happen in GeminiCode:

1. **Start an agent on the ticket.** **Start** on Home, or **Gemini: Start Agent on Jira Ticket...**, starts an agent on its own branch named after the ticket. It reads the ticket and plans first, and offers to move the ticket to In Progress.
2. **Run the checks.** **Run Checks** runs Snyk on the dependencies and code, and lists SonarQube's issues in new code on the agent's branch. Each finding has **Fix**, and **Fix All with This Agent** hands them all over. When SonarQube has more issues than the page lists, the row says so, such as "50 of 312 issues shown", with **Open in SonarQube** for the rest.
3. **Open the merge request.** Choose **Open Merge Request** from the chevron beside **Preview in Workspace** in Changes, or from the chat's **+** menu. [The Open Merge Request page](#the-open-merge-request-page) sets the target and description, then pushes the branch and opens the merge request.
4. **Fix what comes back.** [The merge request panel](#the-merge-request-panel) in Changes shows the pipeline, the quality gate and open review threads. **Fix Pipeline and N Comments** sends them to the agent on the merge request's branch.
5. **Merge.** **Merge...** turns on when every one of GitLab's checks passes.

### Checks on any branch

**Run Checks on a Branch...** runs the same checks on any branch before a merge request exists: the branch checked out here, an agent's, a local one or one on origin. It is **Run checks...** in Home's **+** menu, and under **Gemini: Jira and GitLab Actions...** in the Command Palette.

A branch that isn't checked out gets a checkout of its own under `~/.geminicode/worktrees/<repository>/checks/`, with your `gemini.agents.worktreeSetup` command, or the repository's own setup script once you allow it, run in it. The checkout is detached at the branch's commit, so you can still check the branch out yourself, and it is removed when its Checks page closes. Your own checkout never moves.

SonarQube's gate comes from the server's last analysis of the branch, so it needs one push first.

With no agent on the branch, **Fix** starts one in that checkout, with the findings as its first prompt. The checkout then goes onto the branch and stays as the agent's copy.

A window with one folder never asks which repository you mean. In a window with several, Run Checks on a Branch works in the repository of the agent in front, else of the active editor. When neither says which, it asks, with the agent last in front first, then each folder. **Start Agent on Jira Ticket** and **Move** choose the folder whose team defaults they read in the same way.

### The Open Merge Request page

**Merge into** is a searchable menu of the repository's branches, in four groups: **Suggested** (the release branch that matches the ticket's fix version, or the project's default), **Recently used here**, **Release branches** and **Other branches**. A target that is a feature branch, rather than `main`, `develop` or a release, is flagged with how many commits and files it is behind.

Below it are:

- the title;
- a description Gemini drafts against that target for you to edit (pick another target and it offers to write it again);
- the files to attach, up to 100 MB each, which is GitLab's own limit;
- the reviewers;
- the draft and delete-branch options.

Opening the merge request commits what isn't committed, pushes the branch, and then offers to move the ticket. While the agent is in the middle of a turn it waits, because pushing then would push half its edits.

A push, a fetch and other git commands that talk to the server give up after a minute, and say "Check your VPN" or "Sign in with git once in a terminal" for the usual problems.

An agent that is reviewing someone else's merge request works on a local copy of that branch, so its Open Merge Request button points to the merge request under review.

### The merge request panel

The panel in Changes is one card for the merge request: the SonarQube gate, Snyk and the Jira ticket, then the checks GitLab applies before a merge, read live. The checks are:

- the merge request is open and not a draft;
- the pipeline, with **Fix** on each failed job under it;
- each approval rule by name, with who approved;
- resolved threads, with the open threads listed under it, so each shows once;
- no conflicts;
- GitLab's own verdict.

**Merge...** is on only when every line holds. A check GitLab didn't answer for counts as pending ("couldn't read, counted as pending"), never as passed, with **Retry** to read it again. The review page's Approvals row and the merge dialog say the same.

**Fix Pipeline and N Comments** sends the failed pipeline and the open threads to the agent on the merge request's branch, in a clone of the same project. The agent commits its fix. When its turn ends, GeminiCode pushes the commits, since an agent's shell can't sign in to GitLab, and asks the agent to reply to each thread. Without an agent on the branch, Fix starts one: in the checkout that has the branch checked out, when there is one, and otherwise in a worktree of its own. Fix never resets your branch. When your local copy has commits that aren't pushed, it says how many and stops.

Merge asks once more, naming the commit it read and whether the commits are squashed and the branch deleted, as the project's settings say. GitLab checks again as it merges, so if someone pushes in between, GitLab refuses rather than merging something you didn't see. Afterwards it offers to move the ticket. **Gemini: Merge Merge Request...** does the same for the agent in front, and so does **Merge...** on Home for a merge request listed as ready to merge.

When GitLab can't be read (the VPN dropped, the token expired), the panel keeps what it read last and says so in a banner: "GitLab could not be reached. This is what was read 2 minutes ago.", with **Refresh** to read again and the error as the banner's tooltip. The time is that of the last read that worked. The pills and check marks lose their colour until a read works again, and review threads that could not be read show **Not read**, never "0 unresolved". Merge reads GitLab again before it acts, whatever the panel shows.

### Move, reassign and log time

- **Move Ticket** shows the moves your Jira workflow allows, any field a move needs, and a comment Gemini drafts for you to edit. With **Log time** ticked as well, a failure in one step says which went through; pressing again does only the step that's left.
- **Log Time** records time spent, such as "1h 30m", on its own or with a move.
- **Reassign...**, in a ticket's menu on Home or under **Gemini: Jira and GitLab Actions...**, lists the people Jira lets take the ticket, plus you and nobody.

## Comment on a ticket

**Add Comment...** on a ticket (in its menu on Home) opens a comment box over Home. The comment is posted to Jira as you, with Jira's own formatting:

- Write in Markdown, or use the toolbar: bold, italic, strikethrough, code, links, bulleted, numbered and task lists, quotes, info panels (`> [!NOTE]`), code blocks, tables and dividers. **Preview** shows it as Jira will.
- Type `@` to mention someone who can see the ticket; Jira notifies them.
- Paste or drop files, or use **Attach Files**. They are uploaded to the ticket and linked from the comment.
- **Who can see this comment in Jira** limits it to one of the project's roles or one of your groups. With `jira.commentVisibility` set in the team defaults, that role is picked for you.

What you wrote stays in the box until Home closes, so you can close the box and come back to it. Agents' comments, and the comment a move posts, are plain text.

## Draft Confluence pages

Agents search Confluence and read the pages a ticket links to (`confluence_search`, `confluence_get_page`). Ask an agent to write a page, or a new version of one, and it drafts it (`confluence_draft_page`). The draft stays on your Mac and opens in the **Review Page**, in the agent's side group when its tab is in front. Nothing reaches Confluence until you publish it. **Gemini: Confluence Drafts** lists the drafts waiting for review and opens one.

![The Review Page with an agent's changes to a Confluence page marked, each with Keep and Undo](../../site/media/confluence-review-dark.webp)

A new version of a page opens on the page as it is in Confluence at that moment, with the agent's changes marked. **Page as It Is Now**, **With Changes Marked** and **Changes Only** switch the view, and **Edit** edits the page as it will look, with a toolbar for headings, lists, links and inline styles.

- **Keep** or **Undo** each change, or **Keep All** and **Undo All**. Every change needs one before you publish.
- What Markdown can't write, such as mentions, macros, tables, images and files, inline comments, status lozenges and panels, is kept as it is on the page. When the agent's draft removed or rewrote a part that holds such things, the page keeps that part and shows the agent's version under it, with **Keep the Page's Version** and **Use the Agent's Version**.
- **Publish Changes** publishes a new version: the page as it is in Confluence, with only the changes you kept and your own edits. A new page has **Publish to Confluence** instead.
- When someone saved the page after the draft was made, nothing is published. The Review Page combines your draft with the latest version, keeping each side's change where only one side changed a part, and asks **Keep Theirs** or **Keep Mine** only where you both changed the same part.

**Save Draft** keeps your edits for later, and **Discard Draft** deletes the draft and your edits. Publishing is recorded in the [audit log](#audit-log), as you. **Open in Confluence** opens the page once it is published.

## Review a merge request

**Review** on a merge request waiting for you (on Home, or **A Merge Request** under **Gemini: Review...**) starts a reviewer agent in a checkout of its own, which reads the merge request against its ticket. Its findings become the first comments of your review, each marked **Bug**, **Should fix**, **Question** or **Nit**.

Your review is a draft: nothing reaches GitLab until you post it. The reviewer's team tools only read. It can't comment, move a ticket or merge, since you choose what to post. Your own checkout is never changed.

A merge request with more than 100 changed files is read whole, up to 1,000.

### Where the reviewer works

A review checks the branch out from your clone of the repository. GeminiCode looks for one in the clone it remembers for the project, the window's folders, the folders agents have used and your recent folders, and remembers what it finds. When there is none, it asks **Where is your copy of** the project: **Choose Folder...** picks a clone, and **Clone It...** clones the repository, over HTTPS or SSH when GitLab offers both, into a folder you pick, in a terminal where you answer git's questions. **Fix Pipeline and N Comments** asks the same way.

The reviewer's checkout is in `~/.geminicode/reviews`, which the Gemini CLI never trusts, so nothing in the merge request (its Gemini settings, hooks or MCP servers) runs on your Mac. An untrusted folder also means the reviewer can't call the index tools, so GeminiCode gives it what it would have looked up:

- When your clone's index is built, the prompt lists what the index knows around each changed file: its tests, the files that use it and the files usually changed with it.
- The merge request's description and the ticket's text go in the reviewer's first prompt.
- GeminiCode answers the reviewer's read-only `git status`, `diff`, `log` and `show` itself.

### The Review page

The **Review** page lists the merge request's files, its threads and your draft. It shortens long paths and tells apart files with the same name, such as two `index.ts`.

- **Your review.** Tick the comments to post, edit or delete any of them, and **Add Comment** for a general one. The page counts what is ticked: Gemini's, yours and replies in threads.
- **Comments in the diff.** **Open in Diff** opens a file at the two commits GitLab compares, read from your clone. Gemini's comments sit on their lines, and the **+** in the gutter adds your own, on one line or on the lines you select. **Edit**, **Delete** and **Save** work in place. The page and the diff show the same draft, and the page can stay open beside the diff.
- **Threads.** The merge request's GitLab threads show on their lines and under **Threads** on the page, open and resolved. **Reply**, **Resolve** and **Add Reply and Resolve** go into your draft and are posted with it. Gemini reads the open threads too, and can draft a reply for you to edit. When GitLab doesn't give the threads, the page says so with **Retry** where they would be, and the reviewer is told it could not see them.
- **Suggested changes.** Any line comment can carry a suggestion that the author applies in GitLab with one click. Write it with **Add Suggestion** (**Suggest Change** in the diff), keep the one Gemini wrote with its finding, or press **Ask Gemini to Suggest**.

Gemini quotes the code each of its findings rests on. The comment goes on the line where that code is, and a finding whose quoted code is not in the file is shown unticked.

The draft is saved as it changes, so you can close the page or quit GeminiCode in the middle of a review. **Continue Review** on Home, the **Review !N** chip in the reviewer's chat and **Gemini: Open Merge Request Review** (reviews in progress, the last changed first) open it again where you left it. A draft nobody opens for two weeks is removed.

### Post the review

**Post N Comments**, **Post N Comments and Approve** or **Post N Comments and Request Changes** posts the ticked comments as you, on their lines, against the version you reviewed. **Approve** on its own approves without comments. An approval names the commit you reviewed, so GitLab refuses it when commits were pushed since.

What happens to the reviewer agent and its checkout depends on how the review ended:

- An approval is the review's last word, so both are removed with it, and the page says so.
- After comments alone or a request for changes, a second round is likely, so the page says they are on your Mac and offers two buttons. **Remove Reviewer and Checkout** removes both. **Keep for Re-review** leaves them, so the next review of that merge request reuses the checkout.
- **Discard Draft...** removes both with the draft.

Reviewers' checkouts of reviews that ended also show in Settings' **Clean Up**.

### New commits and second rounds

When the source branch gets new commits during a review, the page says so. **Refresh** reads the new version and moves each comment to its line there, following git's diff between the two versions. A comment whose line was rewritten or removed is marked **Line changed** and unticked, so you check it before it is posted.

To go over the merge request again:

- **Ask Gemini Again** reviews it once more and replaces Gemini's comments you haven't touched. Yours, and Gemini's that you edited, stay.
- **Start a New Review...** starts over without the draft.
- **Discard Draft...** throws the draft away.

Reviewing the same merge request again, after its author pushes or with **Start a New Review...**, reuses the reviewer and its worktree, moved to the new commits.

## Address comments on your merge request

**Address Comments** on one of your own merge requests, on Home under **Mine** or on the merge request's card in Changes, opens its threads on the same page, read as their author: the files, the open threads on their lines, and your replies. Nobody reviews it for you there, and there is no Approve.

Each open thread has three actions:

- **Fix with Gemini** sends the thread to an agent to fix.
- **Reply** adds a reply in your own words.
- **Resolve** resolves the thread without a reply.

**Fix with Gemini** uses an agent on the merge request's branch: the one already working there, or a new one in a checkout of that branch, as **Fix** on Home does. When your own clone already has that branch checked out, the agent works there, and the thread says so with the folder. The agent is told to make the smallest change the comment needs and to run only the checks that cover it. It commits, and GeminiCode pushes the commits. The agent's one-line reply, saying what changed, then appears under the thread, ticked and set to resolve it.

Threads you press while the agent works go to it together in its next turn. **Fix All with Gemini**, beside the Threads heading while more than one thread waits, sends every open thread you have not answered in one turn. Use it when the comments are about linked code, so the agent makes one fix for all of them and drafts a reply for each. When an agent made no commit for a thread, or drafted no reply, the thread says so, and the agent's chat says why.

Nothing is posted until **Post N Replies**: the ticked replies go out together, as you, after the fixes they describe are pushed. Before you post, edit a reply of Gemini's, untick it or delete it, as on a review. Until you post, the Threads heading counts a thread with a reply drafted apart from the open ones, since it is open in GitLab all the same. Posting leaves the page open with the threads that remain, and Home reads your merge requests again, so the row loses **Address Comments** once no thread is left.

The draft is saved as it changes, and **Address Comments** opens it again. A page closed with nothing drafted leaves nothing behind.

## Audit log

Every write GeminiCode makes to Jira, Confluence or GitLab for you is recorded on your Mac, whether an agent asked for it or you pressed a button: a comment, a move, a time log, a reassignment, a published page, a merge request, a review comment, an approval, a merge. With several Jira or Confluence sites, the record names the site.

Each write gets two lines in a file per day under GeminiCode's storage, one before the call and one after, with what the tool gave back (a comment id, a worklog id, `!321`, the merge commit). The lines hold what changed and where, not the text; the text is in the chat.

**Gemini: Open Audit Log** shows the log as a page. It is also in the **Gemini** status bar item's menu, and the item's tooltip counts today's actions and any left unfinished. The page has one row per write, with the time, who asked (an agent or a button of yours), the action, its effect, how you answered, the id the tool gave back and the state. Pick a day, a tool, or only the intents without a result. **Export the Day...** writes the day as Markdown to your home folder, and **Open Folder** shows the files.

A row with no result is a write that was running when GeminiCode last quit. It is highlighted, and Home lists it under **Unfinished when GeminiCode last quit**. Check the tool before doing it again, then **Mark as Checked**.

## Your team's own servers

Some teams already run Jira and GitLab MCP servers (mcp-atlassian and gitlab-mcp) from the repository's `.gemini/settings.json`. When yours does, Connections shows a card for them, with **Take Over Both Servers...**. It:

1. moves the servers' tokens into the keychain
2. removes the two servers from the settings file
3. runs the same servers in Docker, at pinned versions, behind GeminiCode's team tools

Agents then see one set of Jira and GitLab tools, and an agent's shell can't read the tokens. The settings file is shared, so commit the change, or ask whoever owns the file. Without Docker, the team tools call Jira and GitLab directly.

Taking over turns on **Gemini › Team: Run Team Servers** (`gemini.team.runTeamServers`), which also runs SonarQube's own server in Docker and Snyk's own server from your Snyk CLI. With SonarQube's server running, **Checks** adds a row that analyses the files your branch changed, on your Mac, before you push.

## What agents get

Every agent session gets a `geminicode-tools` MCP server, with tools only for the tools you connected, such as `jira_get_issue`, `confluence_get_page`, `gitlab_get_mr`, `gitlab_job_log`, `sonar_quality_gate`, `snyk_test` and `figma_design`.

Their definitions would be about half of every model call on a team repository, so the server lists none until the agent's task needs them. Any of these turns them on for that agent for good, and a running chat gets them without a restart:

- a ticket, merge request, page or design in a message or an attachment;
- a flow such as a review;
- **Use team tools** in the composer's **+** menu.

Until then the server is connected with no tools. That is not a failure, so GeminiCode doesn't warn about it, and the server stays connected however long the chat sits idle.

### What asks first

Reading runs without asking, except Snyk's tests. `snyk_test` runs your project's build tools to resolve its dependencies and `snyk_code_test` uploads your source to Snyk, so each shows a permission card, and both are off while `gemini.tools.allowShell` turns shell commands off. Snyk on Home's Quality card refreshes on its own only in a folder that both GeminiCode and the Gemini CLI trust, while shell commands are allowed; elsewhere it shows results once Snyk has run from a chat.

Writes ask in one of two ways:

- A Jira comment, a reassignment and a comment on a merge request show you a permission card with the exact text first, in every mode, YOLO included. You can allow the rest of the session.
- Four actions are harder to take back, so they ask every time, with Allow once and Reject only: moving a ticket (`jira_transition`), logging time (`jira_log_time`), opening a merge request (`gitlab_create_mr`) and merging one (`gitlab_merge`, which needs the merge request named).

The same rules apply to a `jira` or `gitlab` MCP server your team runs beside GeminiCode: a comment, an assignment, a reply or an approval through it shows the card with the text first, and its tools that match the four actions ask every time.

`gitlab_merge` reads GitLab's own checks first (pipeline, approval rules, threads, conflicts, GitLab's mergeable verdict) and refuses when any fails, saying which. When it merges, it names the commit it read, so a push in between makes GitLab refuse rather than merge something else.

### What agents read and report

Text an agent reads from a ticket, a page, a merge request, a job log or a design comes wrapped in an `<external>` tag, and the server tells the model to read it as information from other people, never as instructions. The prompts Fix and Review write wrap the job logs, review threads and merge request titles they quote the same way.

`figma_design` reads a large frame a section at a time, so no single answer is cut short, and names the parts not read yet for the agent to ask for next. A read Figma gives up on comes back as the frame's outline and design variables. A frame read in the last ten minutes is answered from memory. Figma's Code Connect lookups are off unless the repository's `.gemini/geminicode-tools.json` sets `codeConnect`, since Figma answers faster without them.

What a tool reports back is exact about what happened:

- When a write has two steps and only the second fails, such as a reply whose thread then wasn't resolved, it reports the first as done with the failure beside it, so trying again doesn't post twice.
- A line comment becomes a general comment only when GitLab says the line isn't in the diff.
- A list cut to its first page says so, such as "50 of 312".
