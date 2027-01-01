# Troubleshooting

When something doesn't work, look in two places first: the menu of the **Gemini** item in the status bar, and **Gemini: Troubleshoot...** in the Command Palette. Troubleshoot lists restarting the agent, signing in, finishing setup in a terminal, the project ID, the CLI version, a connection check, the log and a problem report.

## Common problems

| Symptom | What to do |
| --- | --- |
| "Gemini needs you to sign in" | Choose **Complete Setup in Terminal** in the message (it is also in **Gemini: Troubleshoot...**). Sign in and finish any account setup in the terminal that opens, then exit the CLI with `/quit`. The agent restarts on its own. |
| "is a project number" | You entered the project number, and the Gemini CLI needs the project ID. Choose **Set Project ID** in the message, or **Set Google Cloud project ID** in **Gemini: Troubleshoot...**, and enter the ID, such as `my-project-123`. |
| "The Gemini CLI was not found" | This shows only in a build without the bundled CLI. Choose **Install Gemini CLI** in the message, or **Set CLI Path** to point `gemini.cliPath` at a `gemini` you have. |
| A program the agent runs cannot find a token that is set in your shell (`GITHUB_TOKEN`, `NPM_TOKEN`) | Give the program its token another way, such as its own sign-in (`gh auth login`) or a file it reads. GeminiCode leaves credentials out of the agent's environment: every variable whose name looks like one (`TOKEN`, `SECRET`, `PASSWORD`, `PASS`, `PWD`, `_KEY`, `CREDENTIAL`, `_AUTH`, `_PAT`, `PRIVATE`) or whose value is a URL with a password in it (`postgres://user:secret@host`). Three kinds are passed on: the CLI's own `GEMINI_*` and `GOOGLE_*`, the ssh-agent's socket (`SSH_AUTH_SOCK`, so `git push` over SSH works with a key the ssh-agent holds; the key itself never leaves the ssh-agent) and the names of git settings passed in the environment (`GIT_CONFIG_KEY_n`). |
| "older than 0.66.0, the oldest version GeminiCode supports" | The CLI in use is too old. Choose **Install Latest**, or pick **Install or Change Gemini CLI Version...** from the **Gemini** status bar item's menu. |
| Not sure the CLI starts at all | Run **Gemini: Troubleshoot...** and choose **Check agent connection**. It starts the CLI on its own and reports its version and protocol, or the error. |
| The agent stops or misbehaves | Click the **Gemini** status bar item and choose **Restart Agent**. Open agents resume their sessions. |
| Auto Edit or YOLO is refused | The Gemini CLI won't use them in a folder it doesn't trust. Pick the mode again and trust the folder when asked. YOLO is offered only while `gemini.approval.allowYolo` is on. |
| An MCP server doesn't load | Check the warning and the server's mark in **Settings**, and choose **Show Log** in the **Gemini** status bar item's menu. A project's servers load only in a trusted folder. |
| Agents are slow on a big project | MCP servers with many tools, and long rules files, are sent with every step. Turn off the servers agents don't need, or trim their `includeTools`. To see what each part costs, turn on `gemini.developer.showTools` and choose **Measure** under **Context per model call** in **Settings**. |
| The workspace isn't indexed, or agents don't use the index | Open the **Index & Docs** tab of **Settings**, or **Manage Index** in the **Gemini** status bar item's menu. An untrusted folder gets no index tools: choose **Trust Folder** there. Check that `gemini.index.enabled` is on. |
| A file is missing from the index | **Files Left Out** on the Index & Docs page says why. **Index Anyway** adds it, unless it is a secret file or has binary content. |
| A docs source failed | The Index & Docs page names the reason. Pages behind a sign-in can't be indexed, and a site outside `gemini.docs.allowedDomains` can't be added. |
| A reply's commands have no **Run** | **Run** shows only on shell blocks (`bash`, `sh`, `zsh`, `fish`, `console`, PowerShell), and not when `gemini.chat.runCommands` is `off`. |
| Run doesn't show how a command ended, or **Send Last Command to Gemini** has nothing to send | The terminal's shell has no shell integration. Use zsh, bash, fish or PowerShell, or select the output and use **Send to Gemini**. See [Terminal](terminal.md#send-terminal-output-to-gemini). |
| "Gemini's context for this chat filled up" | A turn sent more than the model can read, usually one very large tool output. Send your message again: the chat carries on in a new session that is given the conversation without the tool outputs. Ask for big diffs or logs a few files at a time. |
| "Where is your copy of …?" when reviewing or fixing a merge request | GeminiCode found no clone of the repository among your folders. Choose **Choose Folder...** for a clone you have, whose remote is on your GitLab server, or **Clone It...** to clone it. GeminiCode remembers the clone for that project. |
| A thread's or agent's changes didn't update in your workspace | Updating pauses while a previewed file has conflict markers: resolve them, or use **Open the Conflict** on the thread's card. A file with unsaved edits updates when you save it. |
| Agents ignore a folder's MCP servers, hooks or settings | The folder isn't trusted. Choose **Trust...** on Home, or add it under **Trusted Folders** in **Settings**. See [Folder trust](review.md#folder-trust). |
| "Your Google Cloud project has reached its spending cap" | The project the Gemini CLI bills to has a spending cap in its Google Cloud billing settings, and has reached it. Switching models doesn't help, since every model bills to the same project. Raise the cap in the Google Cloud console, then choose **Retry**. |
| "Can't reach … Check that your VPN is on" | A team tool behind your VPN didn't answer. Connect the VPN; the other tools keep working. |
| The macOS build won't open | See the note under [Install](getting-started.md#install). |

## Record a performance trace

When a turn feels slow, record a trace:

1. Turn on `gemini.developer.showTools`.
2. Choose **Record Performance Trace...** in the **Gemini** status bar item's menu, or run **Gemini: Record or Stop Performance Trace**. The agent restarts with the Gemini CLI's own telemetry writing to `geminicode-trace-<date>.jsonl` in GeminiCode's own storage; the notification shows where.
3. Use the agent as usual.
4. Run the command again, or choose **Stop Recording**. Once the agent is idle it restarts without telemetry, and a summary opens.

For each turn, the summary shows the routing call if the model was on Auto, the first model reply, the model and tool time, and the input tokens with how many were cached.

The file stays on your Mac. It holds timings, token counts, and the CLI's own system prompt and tool declarations, but none of your prompts or Gemini's replies. Attach the `.md` summary to an issue; keep the `.jsonl` unless someone asks for it.

## Report a problem

Run **Gemini: Report a Problem** from the Command Palette, or choose it in **Gemini: Troubleshoot...** or the **Gemini** status bar item's menu. The report opens as a document. It holds the GeminiCode, VS Code, Gemini CLI and OS versions, the last failed turn in the chat in front, and the last 300 lines of the Gemini log. Your email address, account and project names, your home folder and anything that looks like a key or token are replaced before you see it. Read it over, then choose **Copy** in the notification and paste it into a GitHub issue or a message to the maintainers.

GeminiCode's error messages have a **Show Log** button, and each error is written to the log first. **Gemini CLI Docs** in the status bar item's menu opens the CLI's own documentation.

Report security problems privately through [GitHub's vulnerability reporting](https://github.com/pulkitjain-org/vscode-gemini-cli/security/advisories/new), never in a public issue.
