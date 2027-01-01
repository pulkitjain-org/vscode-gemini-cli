# Getting started

GeminiCode is a code editor with Gemini agents built in. You describe a task, an agent reads your code and does the work, and you approve and review what it changes. This page takes you from the download to your first agent. The Gemini CLI comes with the app, so there is nothing else to install.

![An agent at work on a task in the Agents layout, with the links to its changes, browser, terminal and files beside the chat](../../site/media/showcase-work-dark.webp "clip")

## What you need

- A Mac with Apple silicon, on macOS 26 or later. macOS refuses to open GeminiCode on an Intel Mac or an older macOS.
- A Google account with a **Gemini Code Assist** license.
- A **Google Cloud project** to bill usage to. Your organisation may set it for you.

## Install

1. Download GeminiCode from the [download page](https://pulkitjain-org.github.io/vscode-gemini-cli/).
2. Open the `.dmg` and drag GeminiCode to Applications.
3. Open GeminiCode. It opens on **Home**, whose **Get started** card lists the setup steps.

> [!NOTE]
> Releases are signed and notarized, so macOS opens them as it would any app. A prerelease or test build may be unsigned, and macOS blocks it the first time. Open it once and choose **Done**, then open **System Settings › Privacy & Security** and choose **Open Anyway** next to GeminiCode. Or run `xattr -dr com.apple.quarantine /Applications/GeminiCode.app` in Terminal.

## Set up

The **Get started** card on Home has four steps. Each shows a button until you have done it.

1. **Sign in.** Choose **Sign In**. If your account needs a one-time step the editor can't show, GeminiCode offers **Complete Setup in Terminal**: finish the step there, then exit the CLI with `/quit`.
2. **Google Cloud Project ID.** Choose **Set Project ID** and enter the project ID, such as `my-project-123`. The project number won't do.
3. **Team tools.** **Connect** opens Connections, where you add Jira, GitLab, SonarQube, Snyk and Figma, each with your own account. You can skip this step and come back to it; the card stays on Home until you connect a team tool. See [Team tools](team-tools.md).
4. **A folder.** **Open Folder** opens the repository agents will work in.

You don't need to set up the Gemini CLI. GeminiCode picks the copy to run in this order:

- the CLI at `gemini.cliPath`, if you set one;
- the newest copy you installed from GeminiCode, or the bundled copy when that is newer;
- `gemini` on your `PATH`, only when there is neither.

### The Gemini status bar item

The **Gemini** item at the right of the status bar shows the agent's state. Hover over it for the account, project and CLI version. Click it for a menu to start or restart the agent, change the project or CLI version, sign in, start a new agent, open Settings, Connections, the index or the audit log, show the log, open the Gemini CLI's documentation, or report a problem.

If you need a setup step again, this menu has it: signing in, finishing setup in a terminal and the project ID are here, and in **Gemini: Troubleshoot...** in the Command Palette.

While you preview an agent's work in your workspace, a **Previewing** item shows at the left of the status bar.

## Your first agent

Describe a task on **Home** and press Return. The agent opens in a tab of its own: it reads your code, asks before each edit and command, and shows every file it changes in the **Changes** panel on the right. When it's done, keep or undo each change.

A few things to know as you start:

- The first time you pick a folder for agents, GeminiCode asks whether to trust it. See [Folder trust](review.md#folder-trust).
- To give the agent its own branch, choose **On a branch** under the task before you press Return. See [Agents on their own branch](agents.md#agents-on-their-own-branch).
- To start more agents, choose **New Agent** (the **+**) in the Agents pane, or press <kbd>⌥⌘N</kbd>.
- Your terminal's `gemini` and GeminiCode share settings, sign-in and saved chats.

Read [Agents](agents.md) for the layout, and [Review and safety](review.md) for how approvals work.

## Make it yours

Run **Gemini: Appearance: Theme, Font and Icons** from the Command Palette. It opens a page where you pick:

- **A theme.** GeminiCode's **Dark** or **Light**, or any other installed theme with **More Themes...**.
- **A code font.** JetBrains Mono (the default) and Geist Mono ship with GeminiCode, and Menlo comes with macOS. SF Mono is offered when it is installed on your Mac.
- **File icons.** GeminiCode's own (the default), Seti, or none.

Each choice applies at once, and the page shows what is set. If the window follows the system's light or dark setting (`window.autoDetectColorScheme`), picking a theme turns that off, so your pick holds.

## Updates

GeminiCode doesn't update itself. Every six hours it checks for a newer version and, when there is one, offers to open the download in your browser; it never downloads anything. **Gemini: Check for Updates...** (also in the GeminiCode menu, under About GeminiCode) checks at once and says whether you are up to date. Turn the automatic check off with `gemini.app.checkForUpdates`.

The Gemini CLI updates separately. Once a day GeminiCode checks for a newer CLI and offers to install it (`gemini.cli.checkForUpdates`). **Install or Change Gemini CLI Version...** in the **Gemini** status bar item's menu installs, updates and switches between CLI versions in GeminiCode's own storage, without touching your system.
