# Findings against the real CLI

This page records the facts GeminiCode's design rests on: what the Gemini CLI does over ACP, what the models and the app cost in time, tokens and memory, and what GeminiCode does because of each. The code cites it, as "(FINDINGS.md)" or by a section's name, wherever a choice depends on one of these facts. [ARCHITECTURE.md](ARCHITECTURE.md) explains how each finding is used.

Every entry is one of two kinds:

- Measured. Taken on 18 Oct 2026 on an Apple M3 Pro Mac (12 cores, 36 GB, macOS 26.7) with gemini-cli 0.64.0, unless the section gives another date, machine or version. *Real account* means a Google sign-in with a Gemini Code Assist license, billed to a Google Cloud project, over the network. *Stand-in* means a local fake of the Gemini API that answers each model call after a fixed delay, with an API key and no network; it measures everything except the model and the sign-in. Each table names the script in `extensions/gemini/scripts/` that takes it again.
- Read from the CLI. Behaviour read from the CLI's bundle, first in 0.64.0. Where a real-CLI test (`extensions/gemini/test/acp/real*.test.ts`) checks it, the test is named.

GeminiCode bundles gemini-cli 0.74.1 (`extensions/gemini/cli/0.74.1/bundle/`). The findings were checked at each version it moved to:

| CLI | Date | What was checked |
| --- | --- | --- |
| 0.64.0 | 18 Oct 2026 | The measurements were taken and the bundle read |
| 0.66.0 | 29 Oct 2026 | The behaviour read from the bundle was checked again |
| 0.67.0 | 5 Nov 2026, the day GeminiCode began to bundle it | The behaviour was checked again and the real-CLI tests pass. The measurements were not taken again, since nothing in the 0.65, 0.66 and 0.67 release notes touches the paths they time |
| 0.71.1 | 25 Nov 2026 | The contract check (`checkCliContract`) holds, the agent implements and advertises the same ACP methods and capabilities, and all the real-CLI tests pass. What changed is said where it applies |
| 0.74.1 | 28 Dec 2026 | The contract check and the output cap's patch hold, and all the real-CLI tests pass |

Re-check both kinds when GeminiCode moves to a new CLI version.

To add a finding, put it in the section for its subject and write it in this order: what was found, with the number; how it was measured or where it was read, and on which version and date; what GeminiCode does because of it, with the file or function that does it. Name the script or test that takes it again. Leave the headings as they are, since the code refers to sections by name, and put the finding that shapes the design most first in its section.

## At a glance

| | Real account | Stand-in |
| --- | --- | --- |
| Agent start, to the `initialize` answer | 2.9 s | 0.75 to 0.81 s |
| A session, `session/new` | 0.8 s (a second one 1.1 s) | 53 to 97 ms |
| First text of a reply, Flash picked | 3.5 s | 0.32 s (model 0.3 s) |
| First text of a reply, model on Auto | 8.1 s | 0.68 s |
| Input tokens per model call, one-line prompt | 11,882 | |
| Agent memory after `initialize` | 280 MB | |
| Enhance prompt, direct request, p50 / p95 | 2.8 s / 4.7 s | |
| Enhance prompt through the CLI, Flash-Lite, p50 / p95 | 4.8 s / 15.7 s | |

## Starting the agent

`perf-real.mts --project <id> --runs 3`, real account, median of three (range in brackets). The agent ran in this repository, which the CLI did not trust, so it loaded no context files, MCP servers or hooks.

| Step | Time or size |
| --- | --- |
| `initialize`, with `GEMINI_CLI_NO_RELAUNCH=true` | 2,906 ms (2,598 to 3,170) |
| `initialize`, with the CLI relaunching itself | 3,314 ms (3,144 to 3,451) |
| Memory after `initialize` | 280 MB |

`perf-first-reply.mts --runs 3`, stand-in, median of three: 745 ms in an empty folder, 812 ms in this repository, trusted.

- The Google sign-in is most of the start. The real start takes about 2.1 s longer than the stand-in's, and the stand-in uses an API key, so the difference is the sign-in's own work at start (inferred from the two setups, not traced). GeminiCode hides it by starting the agent as soon as the window has opened when a sign-in is saved.
- The CLI's relaunch costs about 0.4 s of every start. Unless `GEMINI_CLI_NO_RELAUNCH` is set, the CLI's entry point starts a second Node process to raise its heap limit, even when the heap is already large enough. In a trial run before these measurements, a relaunched CLI never answered `initialize` at all, which is why `perf-real.mts` gives it 30 s.
- GeminiCode therefore starts the agent with `GEMINI_CLI_NO_RELAUNCH=true` and the heap the CLI would pick for itself: half the machine's memory, unless `advanced.autoConfigureMemory` is off in `~/.gemini/settings.json`. For a JavaScript entry point the heap flag goes on Node's command line. For a `gemini` executable it goes in `NODE_OPTIONS`, as the CLI does for its single-file binary. The interactive terminal used for sign-in keeps the CLI's own behaviour.
- Without the wrapper process, two things change:
  - The CLI asks its wrapper to restart it by exiting with code 199 (`RELAUNCH_EXIT_CODE`). The sidecar restarts it at once on that code, at most three times in a row.
  - The wrapper forwards the CLI's admin settings (from Code Assist) over IPC between relaunches. The CLI does that only when `process.send` exists, so it is skipped.
- In ACP mode the CLI ends when its standard input closes: `runAcpClient` awaits the connection's end and runs its exit cleanup. Measured with 0.64.0: it exits within about 10 ms of the end of input, with and without a `session/new` before it. So the CLI dies with the extension host however the host ends; on an ordinary exit the sidecar also kills it.
- To measure the start on real machines, GeminiCode logs one line per launch: "Startup: product loaded … ms, records loaded …, services up …, home shown …, agent spawned …, agent ready …, first session …, first prompt sent …, first text … after activation". It writes the line once when the first session opens and again, with every mark, after the first reply's text. `scripts/startup-log.mts` reads the installed app's logs and shows each mark's median across launches. Each chat turn logs one line too, "Turn: … ms, first output … ms after send; the view rendered … updates in … ms".

### Startup on a real machine

In the app, the agent takes far longer to be ready than the 2.9 s `perf-real.mts` measures. `startup-log.mts` over the seven launches of GeminiCode 1.7 logged on a developer's Mac, ms after activation, median and range. Those launches were logged before the marks above existed, so they carry only the four marks that line had.

| Mark | Median | Range |
| --- | --- | --- |
| Services up (the end of `activate`) | 1,658 | 253 to 1,924 |
| Agent spawned | 4,868 | 3,560 to 5,403 |
| Agent ready (`initialize` answered) | 15,252 | 11,433 to 24,641 |

- From spawn to `initialize` took 6 to 21 s (median 9.8 s), against 2.9 s for `perf-real.mts` on the same CLI. The difference is what the window is doing meanwhile (the index, the team tools' keychain reads, Home) and the sign-in.
- In 1.7 the agent was spawned about 3 s after services were up: the warm-up's delay (`agentWarmup.ts`), there so the window's own startup went first. With the process taking 6 to 21 s to answer `initialize`, the delay only pushed the first chat's wait later. From 1.8, GeminiCode starts the process as soon as activation ends.
- Activation reads every agent record before the pane is built. On this machine that is 3 files (60 KB), so it is not where the time goes. For a window with hundreds, the reads run at most 16 at a time (`recordStore.ts`), and the "records loaded" mark says what they cost on any machine.
- The first session opens when the user opens a chat, so its mark says when they did, not what they waited. The first prompt's marks are the ones to read for the wait.

## Sessions

Same runs as above.

| Step | Real account | Stand-in, empty folder | Stand-in, this repository |
| --- | --- | --- | --- |
| First `session/new` | 780 ms (543 to 787) | 53 ms | 97 ms |
| Next `session/new` in the same process | 1,063 ms (808 to 1,293) | 53 ms | 89 ms |
| Memory after two sessions | 285 MB (284 to 298) | | |

- With a Google sign-in a session costs most of a second, against well under 100 ms with an API key. GeminiCode hides it behind a spare session opened while the user types.
- One process serves any number of sessions, each with its own `cwd`. Each session loads the settings of its own folder, so one process serves agents in different folders. The process environment, such as `GOOGLE_CLOUD_PROJECT`, is shared, so agents that need another project need another process.
- Over ACP, gemini-cli implements `initialize`, `authenticate`, `session/new`, `session/load`, `session/cancel`, `session/prompt`, `session/set_mode` and `session/set_model` (the same list in 0.64.0, 0.66.0 and 0.67.0), and from 0.73.0 `session/close`. There is no `session/list`, `session/fork`, `session/resume` or `session/set_config_option`.
- It advertises `loadSession`, `promptCapabilities` (`image`, `audio`, `embeddedContext`), `mcpCapabilities` (`http`, `sse`) and, from 0.73.0, `sessionCapabilities.close`. Up to 0.72.1 `sessionCapabilities` was absent and there was no `session/close`, so a session stayed in the process until it exited. GeminiCode closes the sessions it leaves only when a CLI advertises `sessionCapabilities.close`.
- `session/close` (0.74.1, `test/acp/realSessionClose.test.ts`) takes the session out of the process and disposes it: a prompt or a second close for it then fails with "Session not found", a prompt running in it ends with `stopReason: 'cancelled'`, and the other sessions on the process carry on. Its file stays, so `session/load` opens it again by its id with its history.
- `session/new` and `initialize` have no time limit of their own, and there is no `$/cancel_request`: a request GeminiCode gives up on keeps running in the CLI. GeminiCode gives `initialize`, `session/new` and `session/load` 120 s, `session/set_mode`, `session/set_model` and `session/close` 15 s, and `authenticate` 330 s, since the CLI's browser sign-in waits up to 5 minutes ("Authentication timed out after 5 minutes").
- `session/new` does not wait for MCP servers; `session/prompt` does (`waitForMcpInit`). A hung MCP server therefore holds up the first prompt, not the session.
- From 0.67.0, a permission request for an MCP tool names its server and the server's own name for the tool in the tool call's `_meta["gemini-cli"].mcp` (`server_name`, `tool_name`; `generic_server` and `generic_tool` when it lacks one). GeminiCode reads them before the tool call's id (`mcpToolOfRequest`) and shows the server on the card.
- From 0.67.0, the CLI does not retry a request refused for a Google Cloud project's spending cap (`isSpendingCapMessage`, on a 400, 429 or 499). The chat reports it as its own kind (`spending-cap` in `classifyTurnError`).

## A prompt's first reply

`perf-real.mts`, real account, median of three. The prompt asks for a one-word reply and no tools, so the time is almost all the model's.

| Model | First text | Whole turn | Model calls reported | Input tokens per call |
| --- | --- | --- | --- | --- |
| Auto | 8,114 ms (7,593 to 8,231) | 8,297 ms | 1 | 11,882 |
| `gemini-3.8-flash`, picked | 3,450 ms (3,059 to 7,101) | 3,661 ms | 1 | 11,882 |

`perf-first-reply.mts`, stand-in with 300 ms per model call: 676 ms to the first text on Auto, 318 ms with Flash picked.

- With the model on Auto, every prompt first makes a routing call that picks the model, and the reply waits for it. On the stand-in that is exactly one more model call. On the real account, Auto took 4.7 s longer than Flash for the same one-word reply.
- With a model picked, through `session/set_model` or settings, there is no routing call. Tool-result follow-ups within a turn never make one.
- GeminiCode therefore opens new agents on the first Flash model the agent lists, never Flash-Lite, until the user picks a model, and remembers the user's pick.
- The routing call is not reported: an Auto turn's `usage_update` and `usage` count one model call.
- On the stand-in the CLI adds under 20 ms between `session/prompt` and the first text, around a 300 ms model call.

## Tokens

- A one-line prompt in a folder the CLI does not trust costs 11,882 input tokens per model call, on Auto and on Flash. That is the CLI's own system prompt and tool declarations, which every model call of a turn sends again. In a trusted folder, context files (`GEMINI.md`), MCP servers' tools and skills add to it.
- The counts are each call's prompt and candidate tokens summed over the turn's calls. A turn with tool calls therefore counts the conversation once per call, as the terminal's `/stats` does.
- The `session/prompt` answer carries the standard `usage` (`inputTokens`, `outputTokens`) for the turn, and `_meta.quota` with `token_count` and `model_usage`, one entry per model. A `usage_update` session update follows each model call. A slash command the CLI answers itself reports zeros.
- Over ACP the CLI answers only `/memory`, `/extensions`, `/init`, `/restore`, `/about` and `/help` itself, subcommands included. Anything else, `/stats` among them, would reach the model as a prompt. GeminiCode keeps the counts itself, on each turn's end in the transcript.

## What a ticket costs

Measured on 3 December 2026 with `scripts/bench-run.mts` and `scripts/bench-review.mts`: GeminiCode `main` at `1a177ed`, CLI 0.71.1, `gemini-3.1-pro-preview` on the Code Assist Enterprise sign-in, the six tasks from this repository's own history (`gemini/bench/tasks/GC-*.json`), Auto Edit, one fresh process and session per task. Every number is the CLI's own count. The results are in `gemini/bench/results/` and `gemini/bench/reviews/`.

| Per task | Tasks done | Model calls, mean (least to most) | Input tokens, mean | Output tokens, mean | Median time |
| --- | --- | --- | --- | --- | --- |
| The agent's turn (`base`) | 6 of 6 | 27.8 (15 to 52) | 991,323 | 4,822 | 471 s |
| The same with two check rounds allowed (`verify-2`) | 5 of 6 | 26 (13 to 45) | 792,955 over the five | 3,528 over the five | 506 s over the five |
| One review of the author's change | 6 of 6 ended | 11.8 (2 to 22) | 285,679 | 1,076 | 202 s |

- A ticket of this size is about 28 model calls for the change and 12 for one review of it. The input tokens are high because every call of a turn sends the conversation again (see [Tokens](#tokens)): 991,323 over 27.8 calls is about 35,600 a call.
- Runs are not the default for tickets, because as Runs the same six tasks did worse than the plain turn. Same day, CLI and model, `main` at `2820457`, each task as a Run: the repository's check, a second reader and at most three fix rounds (`gemini/bench/results/1.8.0-main-2820457-0.71.1-gemini-3.1-pro-preview-run.json`). The day's quota cut the run short. 3 of 6 completed, at 46.7 model calls a completed task, where `base` completes 6 of 6 at about 28. Task by task:
  - GC-131 was ready after 4 readings and 6 findings fixed (68 calls, 1,508 s).
  - GC-133 was ready on the first reading (22 calls, 700 s).
  - GC-135 was ready after 2 readings and 1 finding fixed (50 calls, 611 s).
  - GC-134 failed its grader after three fix rounds and 9 findings sent back (79 calls, 1,262 s). `base` gets this task right.
  - GC-161 was cut off in a fix round when the quota ran out (78 calls), and GC-173 never started.

  Of the four that ran to an end, the Run completed 3 where `base` completes 4, at about 1.7 times the calls. Making Runs the default waits for a full run of the six that does at least as well as `base`. Why the fix rounds broke GC-134 cannot be told from this file, which kept only counts of the reader's findings; the runner keeps each finding (`run.findings`) for later runs. The run has not been repeated: one full run is about 300 to 450 requests of the day's quota.
- Compare builds on the mean over the six tasks, never on one task or on time, because the spread between two runs of the same task is wide. Same task, same settings, calls in the first and the second run: GC-131 21 and 28, GC-133 27 and 21, GC-134 20 and 13, GC-135 52 and 45, GC-173 15 and 23. GC-135's input tokens were 2,433,762 and 1,184,968. With six tasks and one run each, a later change has to move the calls by more than about a third before these numbers can show it.
- A third run of `base`, later the same day, bears that out. Same CLI, model and tasks, from `main` at `9ca66f1` with Test First's changes in the working tree (`gemini/bench/results/1.8.0-main-9ca66f1-0.71.1-gemini-3.1-pro-preview-base.json`): it also ended 6 of 6, at 28 calls a task (13 to 48), 1,032,394 input and 4,117 output tokens a task, median time 637 s. Calls per task in the first run and this one: GC-131 21 and 25, GC-133 27 and 13, GC-134 20 and 21, GC-135 52 and 48, GC-161 32 and 44, GC-173 15 and 17. The mean is the same to within one call (27.8 and 28) while single tasks move by up to half, and the median time is a third longer. In GC-161 the agent changed a protected file, which was put back before the grader ran, and it still passed.
- The second reader found the one planted defect it was given, and did not raise it on the clean change. Three review cases, same day, CLI and model, in Plan mode:
  - RC-173 passed: 9 model calls and 399,862 input tokens to read the change as its author wrote it, 19 and 530,771 with the defect planted, about ten minutes each (`gemini/bench/reviews/1.8.0-second-reader-0.71.1-gemini-3.1-pro-preview-cases.json`).
  - RC-133, run later the same day (`...-cases-2.json`), passed: 4 calls clean, 7 with the defect, the finding on the planted line.
  - RC-131, from the same later run, failed. With the defect the reader did raise the leaked keep-alive timer, but on line 178, where the timer is made, five lines from the removed `clearInterval` (the grader allows three), and on the clean change it raised another bug on that same line.

  So 2 of 3 passed, the defect was named in all three, and nothing was raised on a planted line of a clean change. Three cases are too few for a rate.
- No check round fired, so what a fix round costs is not measured. In every `verify-2` run that ended, the repository's own check (its type check and existing tests) passed after the first turn, so the two variants ran the same thing and the second measures nothing but the spread between runs. Measuring a fix round needs tasks whose first turn fails the check.
- One turn never ended. GC-161 under `verify-2` had no end of turn after the 20 minutes the runner allows; the same task ended in 284 s in the first run. Its results row shows no calls, because in that run the runner counted calls only when a turn ended. The runner keeps the calls counted so far.
- The agent says nothing until it is done. The first text came 2 to 3 s before the end of every turn of the first run: with this model a whole ticket is tool calls and thoughts, then one summary.
- A review's cost follows the change, not the ticket: from 2 calls (GC-133, one file) to 22 (GC-131 and GC-161). The six reviews raised 0 to 3 findings each on changes that were merged; whether those findings are right was not checked.
- These numbers are a floor to compare later builds with, not what a team's tickets cost. The tasks are small fixes in one repository whose later history is in the clone, on one model, one run each. A team's cost needs the tasks `gemini/bench/select.mts` picks from that team's Jira and GitLab.

## Prompt enhancement: direct requests or the CLI

Enhance prompt is a direct request on the inline-edit model, because a direct request is the fastest route and the steadiest. `probe-enhance.mts --project <id>`, real account: twelve sample drafts, one every 10 seconds, then five at once.

| Route | Answered on the first try | p50 / p95 | Burst of five, slowest |
| --- | --- | --- | --- |
| Direct request, `gemini-3.8-flash` | 12 of 12 | 2.8 s / 4.7 s | 6.2 s |
| Through the CLI, `gemini-3.1-flash-lite`, empty folder (`--via acp --empty-cwd --models gemini-3.1-flash-lite`) | 12 of 12 | 4.8 s / 15.7 s | 22.1 s |
| Through the CLI, `gemini-3.8-flash`, empty folder (`--via acp --empty-cwd`) | 12 of 12 | 10.0 s / 11.5 s | 29.8 s |

- A direct request sends about 1 KB: the draft, a few recent messages and the instructions. A request through the CLI also carries its agent prompt and tools, about 12,000 tokens, and the CLI opens a session for it first.
- Direct requests carry a User-Agent in the CLI's form (`GeminiCLI-geminicode/<CLI version>/<model> (<platform>; <arch>; acp)`), `user_prompt_id` and `session_id`, as the CLI's own requests do.
- In the burst, Code Assist refused four direct requests with 429 `RATE_LIMIT_EXCEEDED`, each naming a delay of about a second. The client waited that long and retried, as the CLI does, and all five were answered.
- No rewrite used a tool. Flash-Lite once dropped an `@` mention from its rewrite, which GeminiCode's cleanup puts back. Every other automatic check passed on every route.
- Each run, about twenty requests, moved the day's Flash quota by about one percentage point.

The CLI is the fallback (Flash-Lite in an empty folder): when direct requests are off or cannot use the sign-in, when the direct request fails, and for five minutes after one failed. A direct request with no answer after 4 s starts the CLI's rewrite alongside it, and the first answer wins (`promptEnhancer.ts`).

## A project's coordinator and threads

Projects are built on two results: one CLI process holds a project, and a named Flash model is the coordinator.

All of a project's sessions share one `gemini --acp` process, which runs on one thread, so a busy thread's stream could hold up the others. It does not, to any degree that matters. Measured before Projects was built with `scripts/coordinator-spike.mts` (removed after 1.8 and in the repository's history), against a stand-in, with each chunk carrying the time it was sent:

| Load, 40 chunks 25 ms apart, three rounds | Delay from send to arrival, median | p95 |
| --- | --- | --- |
| One session alone | 2 ms | 3 ms |
| A coordinator and five threads at once | 2 ms | 8 ms |

That is 5 ms extra per chunk at p95, against a budget of 50 ms, so one CLI process holds a project.

How well a Flash model keeps to the coordinator's role needs a real account. The same script, with `--real --model gemini-3.8-flash`, sent a coordinator five scripted asks in a small git repository in a temporary folder, let the threads it started work in their own worktrees, and printed a go or no-go. On the real account the verdict was go:

| Measure | Result |
| --- | --- |
| Kept to its role: no edits or commands of its own | yes |
| Asks handled as expected (one thread; a status answer; two threads; a note to the running thread; a thread for a question that needs the code read) | 5 of 5 |
| Coordinator turns before each thread started | 1 |
| Time from an ask to its thread starting | 39.3 s (the first, with the session's start) and 9.9 s |
| Coordinator turn, median | 12.7 s |
| Tokens per coordinator turn, median | 43,174 in, 138 out |
| All five coordinator turns | 208,036 tokens |
| Threads that called `report` | 4 of 4 |

- The coordinator is cheap per turn in time and costly in tokens. A coordinator turn makes several model calls: the wake, each tool call and the closing post. Each sends the CLI's prompt, the project's tools and the conversation again, so a turn's input is several times a plain prompt's 11,882 tokens.
- That is why a thread's `report` does not wake the coordinator. Only the user's messages do, and reports reach it as context with the next one.
- The CLI titles an MCP tool's permission request by the tool and its arguments only, without the server's name. GeminiCode tells the project's tools apart by name.

## Reopening a session (`session/load`)

Read from the CLI and checked by `realAgentSessions.test.ts`.

### Giving a session a server later

A running session can be given MCP tools it did not open with, in two ways. Measured with `test/acp/realMcpReload.test.ts`, gemini-cli 0.66.0, with a fake model on loopback that records the tools each request declares:

- The cheap way is a notification. The CLI keeps one notification stream (a `GET` on the server's URL) open per HTTP server, and on `notifications/tools/list_changed` it lists the server's tools again, so the next prompt declares a tool added since. GeminiCode's own servers use this: a session opens with every server listed, each offering only the tools the agent needs then, and a server whose tools change (team tools once a task needs them, Debug mode's on entry) sends the notice. No reload, no replay.
- The other way is a reload. `session/load` by id with an HTTP MCP server the session did not open with starts the server (`initialize`, `tools/list`), declares its tools to the model on the next prompt as `mcp_<server>_<tool>`, and replays the conversation as it does for any load.
- A server that lists no tools, prompts or resources when the session opens is logged as a failed discovery ("No prompts, tools, or resources found on the server"), yet kept: its stream stays open and the tools it lists later are declared. GeminiCode doesn't report that line (`mcpDiagnostics.ts`). Offering a resource instead would cost every session the CLI's `list_mcp_resources` and `read_mcp_resource` tools.
- The CLI's fetch (undici) ends a response body that sends nothing for 5 minutes, and logs it as `MCP ERROR (<server>)`, "SSE stream disconnected: TypeError: terminated". GeminiCode's servers write a comment on each open stream every minute (`localMcpServer.ts`).

### Finding the session

`session/load` takes `sessionId`, `cwd` and `mcpServers`. It finds the session among the chat files the CLI saves for the folder: `~/.gemini/tmp/<project>/chats/session-<time>-<first 8 characters of the id>.jsonl`, where `<project>` is the short name `~/.gemini/projects.json` gives the folder (older CLIs used a SHA-256 of its path).

- The CLI keys a folder in `projects.json` by its path as given (`path.resolve`, not the real path). The terminal's folder is its process's working folder, which is always the real path. An ACP session's folder is the `cwd` the client sends. For a workspace opened through a symbolic link the two differ, so a client that sends the linked path saves its sessions under another key than the terminal's, and neither finds the other's. `realAgentSessions.test.ts` showed this when it failed in macOS's temporary folder, which is a link; the test works in the real path.
- The CLI registers two folders for one directory reached through a link: its process's `process.cwd()`, the real path, when it starts, and the path `session/new` was given. Sessions are saved under the given path's folder.
- GeminiCode therefore opens every session on the real path (`realFolder` in `agentRuntime.ts`), so both coincide. For a session opened elsewhere on the given path, the lookup reads every folder the directory is registered under (`chatsFolders` in `cliSessions.ts`), and a copy for `session/load` goes in the folder of the path the load will be given.
- The CLI matches the exact id and does not reset the session, so the same session can be reopened again and again.
- A chat is saved only once it has messages, so an empty session cannot be reopened. Like `session/new`, `session/load` needs `security.auth.selectedType` in the user's settings.
- The CLI never prunes the entries in `projects.json` for folders that are gone (removed agents' copies, temporary folders). GeminiCode only reads the file and leaves them: each is about 100 bytes, the CLI rewrites the file under its own lock and rebuilds entries from the `.project_root` markers in its per-project folders, and those folders hold the chats an archived agent or a rebuilt copy loads again.

### The replay

- From 0.68 the CLI awaits the replay (`await session.streamHistory`) before it answers `session/load`, so every replayed `session/update` comes before the answer. GeminiCode ends the replay as soon as the session registers, with no count and no wait (`answersLoadAfterReplay` in `agentClient.ts`). The answer carries the modes and models but not the session id.
- Up to 0.67 the CLI sends the history as `session/update` notifications without waiting for them, so some arrive after the answer. For such a CLI, GeminiCode works the count out from the session file (`replayUpdateCount`) and holds a prompt until the counted replay is over. Until the count is known, 250 ms with no update ends the replay; once it is known, 3 s does, in case the count is off (`replayTracker.ts`).
- Tool calls replay with title, kind, locations, diffs and text only, so a client cannot rebuild its own view from the replay. GeminiCode keeps its own copy of each conversation for display and uses `session/load` only so the agent remembers it.
- Each saved message becomes text through the CLI's verbose converter, so thoughts, tool calls and tool results come through as markers: `[Thought: true]`, `[Function Call: replace]`, and tool results (which the CLI saves as user messages) as user messages such as `[Function Response: run_shell_command]`. A pasted image is `[Image: image/png, 45.2 KB]`. GeminiCode keeps replayed updates apart from the new turn and strips the markers wherever the replay is shown.
- The CLI sends one update per user message with any text or part. Per model message it sends one per thought, one for its text or parts, and one per tool call.

### The chat file

The chat file is append-only JSON lines. When the conversation changes in place, the CLI appends a `$patch` record (new content for messages, tool results, `removeIds` and `orderIds`) rather than rewriting the file. `/rewind` appends `{"$rewindTo": <message id>}`. GeminiCode applies both when it reads a file.

## Signing in

- With no `security.auth.selectedType` in `~/.gemini/settings.json`, `session/new` falls back to the API-key auth type and fails with `-32000 "Gemini API key is missing or not configured."`. The client treats that error, and `-32000 "Authentication required."`, as sign-in required: it calls `authenticate("oauth-personal")` once and retries. `realAgent.test.ts` checks this.
- `authenticate` writes `security.auth.selectedType` into the user's settings, so GeminiCode calls it only when a session says sign-in is required.
- With `oauth-personal` selected and no saved credentials, the CLI starts signing in while it starts, before it answers `initialize`. With no browser (a headless or SSH session) it falls back to a user code read from standard input, which over ACP is the protocol stream. It reads protocol messages as the code, fails ("Failed to authenticate with user code"), and exits with code 41 (`FATAL_AUTHENTICATION_ERROR`).
- The sidecar does not restart after code 41. The IDE offers **Complete Setup in Terminal**, which runs the interactive `gemini` with the same environment and restarts the agent when the terminal closes.
- Not checked: that the browser sign-in in ACP mode writes nothing to standard output.

## Error strings

The CLI turns setup failures into JSON-RPC error `-32000` with a message string. The fixtures are in `extensions/gemini/test/fixtures/agentErrors.json`.

| Failure | Message |
| --- | --- |
| No project | "This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var. …" The real account above gives exactly this without `--project` |
| A project number | "Invalid Google Cloud Project ID: "…". …", checked before any network call |
| A failed user-code sign-in | "Failed to authenticate with user code" (or "with authorization code") |
| Auto Edit or YOLO in a folder the CLI does not trust | "Cannot enable privileged approval modes in an untrusted folder." |

The CLI reads `GOOGLE_CLOUD_PROJECT`, then `GOOGLE_CLOUD_PROJECT_ID`, and not `GOOGLE_CLOUD_QUOTA_PROJECT`. GeminiCode resolves the project itself and always passes `GOOGLE_CLOUD_PROJECT`.

- Outside `authenticate` and `session/new`, a failure is a generic "Internal error" with the CLI's message in `data.details`, which the IDE reads instead.
- A failed `session/prompt` carries the API's HTTP status as the JSON-RPC code (`acpSession.ts`): the status from the stream's error event with the API's message, or `getErrorStatus(error) || 500` with `getAcpErrorMessage`, which takes the message out of a JSON body. So code 500 means any error without a status.
  - Quota: the CLI retries a 429 itself (`retryWithBackoff`). One it stops on comes either as code 429 with the API's message ("You have exhausted your capacity on this model. Your quota will reset after …", "… Please retry in 34s.", "Suggested retry after 60s.") or, when thrown, as code 429 "Rate limit exceeded. Try again later.". Neither names the model unless the API's message does ("model: gemini-2.5-pro"), so the chat names the session's model. `classifyTurnError` reads the reset time from those phrases.
  - An expired sign-in: the CLI turns a 401 into an `UnauthorizedError`, which has no status, so it comes as code 500 with the API's message ("Request had invalid authentication credentials …", or `invalid_grant` from the token refresh).
  - Network failures come as code 500 with Node's wording (`fetch failed`, `getaddrinfo ENOTFOUND …`, `ECONNREFUSED`, certificate errors).
- While it waits to retry, the CLI says nothing over ACP. Its debug log (`GEMINI_DEBUG_LOG_FILE`) gets `[<time>] [WARN] Attempt 2 failed with status 503. Retrying with backoff...` (`logRetryAttempt`; "429 error" or "5xx error" when the status is only in the text) or `Attempt 2 failed: <message>. Retrying after 2312ms...` for a quota error with a delay. GeminiCode reads these (`parseCliRetry`) for a running turn that has gone quiet. The log is per process, so a retry is not tied to one session.
- `session/cancel` aborts the session's running prompt (`cancelPendingPrompt`), which answers `cancelled` at its next check: between stream events and tool calls. Waiting for MCP servers at the start of a prompt does not check it, so GeminiCode ends a stopped turn itself after 10 s; the CLI drops it when the next prompt comes (`pendingPrompt.abort()`).
- When the process ends under a request, the SDK rejects it with "ACP connection closed"; when only the stream ends, with "The operation was aborted". The chat says "The agent restarted. Send your message again." for both.
- `IneligibleTierError` and `ValidationRequiredError` carry text from the server, so they cannot be matched by pattern. They show as they come.

## File requests and permissions

Read from `AcpFileSystemService` and the tool-confirmation code.

- The CLI sends `fs/read_text_file` and `fs/write_text_file` only for its `read_file`, `write_file` and `edit` tools, and only for paths inside the session's `cwd` and outside `~/.gemini`. Its shell, `grep`, `glob` and `ls` tools read the disk themselves. It never sends `line` or `limit`; GeminiCode honours them anyway.
- A client error does not fall back to the disk. The tool call fails with the error's message, which the model sees.
- GeminiCode answers a read of a missing file with empty text, because an error would stop `write_file` creating any new file. `normalizeFileSystemError` is meant to turn "Resource not found" into `ENOENT`, but the CLI's connection rejects with the plain JSON-RPC error object, so the check reads `[object Object]` and never matches, and `write_file` would fail with "Error checking existing file: Resource not found".
- The empty text is safe because `read_file` checks the disk for the file before it asks the client, so only `write_file` and `edit` see it. One side effect: `edit` with an empty `old_string` reports "already exists" for a missing file instead of creating it, and the model falls back to `write_file`.
- Before an edit, the CLI sends a `tool_call` and then `session/request_permission`, whose `toolCall.content` holds a `diff` (`path`, `oldText`, `newText`; `oldText` is empty for a new file).
- The options come from `toPermissionOptions`: `proceed_once`, `proceed_always` ("Allow for this session"), `proceed_always_and_save` only when permanent approval is on, and `cancel`. The IDE shows whatever options arrive.
- For an MCP tool, "Allow for this session" covers every tool of that server. The title of an MCP tool's request names the tool and its arguments, not the server.

## Approval modes and the CLI's own changes

- The CLI tells the client about a mode change it makes itself with message text, `[MODE_UPDATE] <mode>` (`handleApprovalModeChanged`), not with `current_mode_update`. GeminiCode reads the exact text, follows the change and puts the user's YOLO straight back; a permission request that arrives in YOLO all the same is allowed at once, except for the confirm class. The CLI changes the mode itself in two cases:
  - When it leaves Plan once a plan is approved.
  - When an edit is allowed for the session. `updatePolicy` then switches to Auto Edit even from YOLO (`isAutoEditTransition`), so YOLO would start asking again.
- Switching to or from YOLO or Plan clears the turn's routed model (`clearCurrentSequenceModel`), so on Auto the rest of the turn is routed again. GeminiCode therefore sends a YOLO picked during a turn on Auto to the CLI when the turn ends, and allows requests itself until then.
- Before every shell command the CLI runs a taint check (`hasTaintedOrBuildFileRisk`). A command that reuses a path or a flag's value seen in earlier tool output, or a build command after build files changed, always asks, and its "Allow for this session" is accepted but not kept. ACP offers the option regardless and sends no taint details. GeminiCode keeps its own session approvals of shell programs (`sessionApprovals.ts`), which lapse for task runners when the agent writes a build file.
- The CLI's permanent allow (`proceed_always_and_save`, offered only with `security.enablePermanentToolApproval`) writes its policy file with the mode the session is in, and the rule applies there and in every mode that approves more. ACP carries no scope with the option, so GeminiCode adds the scope to the option's label itself (`withPermanentScope`).
- `general.defaultApprovalMode` (0.66: `default`, `autoEdit` or `plan`; `yolo` is refused on purpose) is the mode `session/new` opens in, and the mode list it returns is the CLI's own: `default`, `autoEdit`, `plan` and, where policy allows it, `yolo`, in that order, with the CLI's names. GeminiCode lists them as they come and reads the default from the same key, so the composer, Agent Setup and the terminal's dialog show one list.
- The terminal's /model dialog saves its default under `model.name` in the user settings (`saveModelChange`); the model menu's Set as Default for the CLI writes the same key.
- The CLI reads its trusted folders once per process (`loadTrustedFolders`), so a folder trusted while it runs counts only after a restart.
- A shell request's title is the whole command.

## The CLI's sandboxes on macOS

Containment for an agent in its own copy is per-command sandboxing, turned on by that folder's settings file, with the session in YOLO: shell commands write only in the copy, the temp folders and the repository's `.git`, and a command that wants more stops for a request. GeminiCode 2.0 builds exactly this, as **YOLO, contained** in the mode picker (`src/acp/containment.ts`). The CLI's other sandbox, around the whole process, does not fit.

Measured on 3 Dec 2026 with gemini-cli 0.71.1 on macOS 27.2, stand-in, with `probe-sandbox.mts --cli <gemini.js> --root <folder outside the temp folders>`. Each case starts the CLI in ACP mode as GeminiCode does, with a repository, a worktree of it (an agent's own folder), a folder outside both and an MCP server over HTTP on 127.0.0.1 like GeminiCode's own, then has the model call one tool after another. Not tried with a Google sign-in.

The CLI has two sandboxes. Both use macOS's Seatbelt (`sandbox-exec`) and need nothing installed.

| | The whole process: `--sandbox` or `tools.sandbox` | Each shell command: `security.toolSandboxing` |
| --- | --- | --- |
| Starts under ACP | Only if the client waits before `initialize` | Yes |
| Shell commands run | Only with `tools.shell.enableInteractiveShell` off | Yes |
| Shell writes in the session's folder | Only when it is the folder the process started in | Yes |
| Shell writes elsewhere | Refused | Refused, except the temp folders |
| A commit in a worktree | Refused, unless the repository's `.git` is an allowed path | Works |
| Chat files and the debug log | Not written | Written |
| GeminiCode's MCP servers on 127.0.0.1 | Work | Work |
| `grep_search` with the bundled ripgrep | Works | Works |
| Permission requests in YOLO, of 17 tool calls | 1, for the call that asks for wider permissions (still refused) | 1, for the call that asks for wider permissions |

Per-command sandboxing works under ACP, with limits:

- The CLI itself runs as usual, so the sign-in, chat files, the debug log, MCP servers and file requests are untouched. Only `run_shell_command` is wrapped: `/usr/bin/sandbox-exec -f <profile> -- <command>`, with a profile written per command.
- The profile's folder is the session's `cwd`, not the process's. One process serves a contained session in an agent's copy next to uncontained ones.
- The setting counts from the session folder's `.gemini/settings.json` as well as the user's, so it can be on for one agent's folder only. `GEMINI_CLI_SYSTEM_SETTINGS_PATH` with the setting had no effect.
- A shell write outside the session's folder is refused in Default, Auto Edit and YOLO. The tool answers with a "Sandbox Expansion Request" error that tells the model which permission to ask for.
- The model can then repeat the command with `additional_permissions` (paths to read or write, or network). That call always asks the client, in YOLO too, and runs once allowed. The request looks like any other shell request: the command as its title, Allow and Reject, and nothing that names the wider permission. In YOLO it is the only shell request there is, which is how a client can tell.
- In YOLO nothing else asks: the 17 calls of the probe made 1 request, against 17 in Default and 16 in Auto Edit. The sandbox by itself removes no request.
- A commit in a worktree works: for a command that runs `git`, the profile adds the repository's `.git`. The same rule let `touch "$(git rev-parse --git-common-dir)/hooks/x"` write a hook into the repository.
- Every command may write to `os.tmpdir()`, `/tmp` and `/private/tmp`.
- Reads are not contained. The profile allows reading the parent of every `PATH` entry that ends in `/bin`, and `/bin` is on every `PATH`, so the whole disk is readable: a file in the home folder and a `.env` in the session's folder both read.
- Network is off by the profile outside YOLO and on in YOLO, but not evenly: Node's `fetch` over HTTPS failed in Default and Auto Edit ("ENOTFOUND") and worked in YOLO, `curl` over HTTP worked in every mode, and `curl` over HTTPS failed in every mode and under the whole-process sandbox as well (exit 60, the certificate check). 127.0.0.1 was reachable throughout.
- MCP tools run in GeminiCode's own process, outside any sandbox.
- `write_file` and `edit` go through the client's file requests under either sandbox, so neither contains them; GeminiCode's file access rules are what bound them.

The whole-process sandbox does not fit GeminiCode:

- With a sandbox configured, the CLI's entry point reads its standard input to pass it on as a prompt (`readStdin`) before it starts itself again under `sandbox-exec`. It gives up after 1 s without input. A client that sends `initialize` at once, as GeminiCode does, has the message swallowed and never gets an answer (none in 25 s). Sent 2.5 s after the start, it is answered.
- Every shell command fails with "grantpt failed: Operation not permitted", since the profile does not let the CLI open a pseudo-terminal when it has none itself. With `tools.shell.enableInteractiveShell` off they run.
- The profile allows writes in the folder the process started in, its own temp folder, `~/.npm`, `~/.cache` and at most five `--include-directories` folders, fixed when it starts. A session in another folder cannot write to its own folder from the shell, so each agent's copy would need its own process (about 3 s and 280 MB each). `--include-directories` for the copy did not help.
- It denies every write under `~/.gemini`. The CLI then saves no chat file, so `session/load`, rewind and the usage figures have nothing to read. It cannot write `GEMINI_DEBUG_LOG_FILE` either, which GeminiCode reads for MCP problems.
- It denies reading any `.env` file, the session folder's too. `git add -A` then fails in a folder that has one ("unable to stat '.env'").
- A commit in a worktree writes to the repository's `.git/worktrees/<name>`, which is outside the worktree, and is refused. `tools.sandbox.allowedPaths` with the repository's `.git` lets it through, and with it a write to `.git/hooks`. `--sandbox` on the command line replaces the whole setting, so the allowed paths count only when the setting alone turns the sandbox on.
- The profile also denies reading `~/.gemini/oauth_creds.json` (read from the profile; a Google sign-in was not tried).
- `SEATBELT_PROFILE=restrictive-open` behaves the same. `strict-open` does not start: Node cannot read the `package.json` above the CLI.

### Running a sandboxed session's commands without asking (gemini-cli 0.74.1)

A contained session in Auto Edit can run the shell commands that stay in its copy without a request, through a policy file its folder's settings name. This is the **Sandboxed** mode. Measured with the stand-in API and once with a real Google sign-in and model:

- `policyPaths` in the folder's settings, naming a file outside the folder with a rule that allows `run_shell_command` (`priority = 100`, `allowRedirection = true`), works per session: another session on the same process, in a folder without it, asks as usual. `modes = ["autoEdit"]` on the rule limits it to Auto Edit; the same session asks again in Default.
- With that rule, commands that stay in the copy run with no request: pipes, `2>&1`, a commit, `npm install`. These ask all the same: the request to widen the sandbox, a build command after a build file was edited, an edit to a build file, command substitution `$(...)`, and MCP tools.
- Without the rule, with `security.toolSandboxing` on and the session in Default or Auto Edit, every shell command asks. The request to widen the sandbox has the options `allow_once` and `reject_once`; an ordinary shell request also has `allow_always`.
- That difference cannot be used to answer the ordinary ones automatically. A command that carries `additional_permissions` and that the CLI also warns about (a build or test command after `package.json` was edited, or flags it does not trust) arrives as an ordinary `exec` request, and allowing it wrote outside the copy.
- The other ways to allow the commands do not serve. Policy files in a folder's `.gemini/policies` have no effect: the CLI starts with workspace policies disabled. `--admin-policy` applies to the whole process. `tools.allowed: ["run_shell_command"]` in the folder's settings works per session but is deprecated, and does not allow redirection outside Auto Edit.
- `session/load` applies the session folder's settings only when the process was started in that folder. Loaded on a process started in the repository, a contained session in YOLO wrote outside its copy, and the policy was off as well. Started in the copy, the loaded session kept both.

`test/acp/realSandboxed.test.ts` repeats the policy, the bounded write, the two-option request and the reload against the bundled CLI.

## The model list

The list the CLI sends over ACP is not the one its terminal shows, so `modelList.ts` reshapes it: the picker lists what the terminal does, reading Pro access from the quota. `realAgentModels.test.ts` checks the shaped list against the real CLI with an API key.

The CLI builds the models it sends in `session/new` (`buildAvailableModels`) separately from the terminal's `/model` dialog, from the same groups: Auto, the preview models, then 2.5 Pro and the default Flash and Flash-Lite. The real account's list:

```
auto, gemini-3.1-pro-preview, gemini-3.8-flash, gemini-2.5-pro, gemini-3.8-flash, gemini-3.1-flash-lite
```

The two lists differ in three ways:

- The ACP list never removes a repeat. With the newest Flash on a Google sign-in, the preview Flash and the default Flash are the same model (`setFlashModels`), so it is listed twice. The terminal keeps the first.
- The terminal lists the default Flash-Lite before Flash; the ACP list has them the other way round.
- The terminal adds the Gemma models unless `experimental.gemma` is off, and hides Pro models from an account without Pro access (`getProModelNoAccess`). The ACP list does neither, and `session/set_model` accepts any of them.

## MCP servers, folder trust and policies

- In a folder the CLI does not trust, a session loads no MCP servers at all, not even those the client passes in `session/new`'s `mcpServers`, and no project settings or skills. That is why a project asks to trust its coordinators' and threads' folders.
- Trust follows the longest matching rule in `~/.gemini/trustedFolders.json` (`TRUST_FOLDER`, `TRUST_PARENT` or `DO_NOT_TRUST`). Trusting `~/.geminicode/projects` and `~/.geminicode/worktrees/<repository>` therefore covers every coordinator and thread folder under them.
- A policy rule with `mcpName` does not match a server the session brings in `mcpServers`, so rules for those servers name each tool as the model calls it, `mcp_<server>_<tool>`. `realAgentPolicy.test.ts` checks GeminiCode's tool policy against the CLI: modes turned off, shell off, the environment commands refused, and the confirm class asking in every mode.
- `--allowed-mcp-server-names` outranks `mcp.allowed` in any settings file.
- An MCP server that cannot start is reported with the reason. `realAgentMcp.test.ts` checks it.

## Workspace index

The index (ADR 0010) relies on these, measured on 22 Oct 2026 on the development Mac with the indexer process GeminiCode ships (`dist/indexer.js`).

### The runtime

Read from the build:

- The app's runtime (Electron 43.7.7, Node 24.21.0) has `node:sqlite` with SQLite 3.53.4, FTS5, WAL, `VACUUM INTO` and `backup()`, so the index needs no native module.
- The release build keeps only six tree-sitter grammars (TypeScript, CSS, Bash, INI, PowerShell, regex; `build/.moduleignore`), which is why definitions come from line patterns.
- The app's ripgrep (`@vscode/ripgrep-universal`) is unpacked from the archive, so the indexer can run it while a build is under way.

### Size and speed

| Folder | First build | Index file | Searches | Other |
| --- | --- | --- | --- | --- |
| This repository (20,227 indexed files, 181,000 definitions) | 26 s, in the background at nice 19 | 314 MB | 1 to 30 ms warm; symbol lookups under 10 ms | A reconcile with nothing changed took 0.85 s; the process used about 330 MB |
| A typical folder (`extensions/gemini`, 519 files) | 0.6 s | 7 MB | About 1 ms | |

- With chunk text stored uncompressed, this repository's file was 537 MB, and checking it with `PRAGMA quick_check` on open took 5 s. That is why opening checks only the schema.
- Without word positions (`detail=column`) the file was 31 MB smaller here. BM25 then counts a word only once per column, and it ranked short Markdown chunks above definitions. So positions stay, and the chunk that defines a queried name is put first.

The indexer's work for large repositories, measured on 25 Oct 2026 on a checkout of this repository (21,368 files), with the indexer before and after the changes made for them:

| What | Before | After |
| --- | --- | --- |
| Parsing a generated class of 16,000 one-line methods (0.97 MB) | 312 ms (1.8 s at 32,000) | 21 ms |
| A save, from the change to the new status | 22 ms | 10 ms (imports are re-resolved only when files are added) |
| Copying the index for a new worktree | 608 ms, with the process unable to answer for 585 ms (`VACUUM INTO`) | 412 ms, never more than 1 ms without answering (`backup()`) |
| An agent's turn ending in a worktree | 0.86 s, 0.4 s of the indexer's CPU (a reconcile) | 0.64 s, 0.01 s of the indexer's CPU (`git status` and `git diff`; the rest is git's) |

The top five results for six queries were the same before and after.

What a commit costs the window's index (`src/host/indexWatchers.ts`), measured on 29 Oct 2026 on this repository at 22,474 tracked files:

| What | Before | After |
| --- | --- | --- |
| A commit on another branch of the same repository (an agent's worktree, which shares the refs) | a reconcile of the whole index, 0.85 s | two git calls to see HEAD did not move (`headPosition`), about 60 ms, and no indexer work |
| A commit, pull or reset on the checked-out branch | a reconcile, 0.85 s | `git diff --name-only` between the two commits, about 120 ms for three commits, and a change batch of those files; a reconcile only for a branch switch, a commit that is gone from git, or more than 300 changed files |
| The repo map of a folder | `LIKE 'folder/%'` over every row of `files` and `symbols` | a range on the primary key (`prefixRange`) |
| The files a file changes with | a scan of `cochange` for the second column | an index on it (`cochange_b`) |

The indexer's memory on a folder of 100,000 generated TypeScript files (`test/acp/index/indexerMemory.test.ts`, run with `GEMINI_INDEX_PERF=1`), measured on 29 Oct 2026: the build took 32 s and the process sat at 182 MB resident afterwards, well under the 512 MB the test allows, so the inventory is compared whole; the `files` answer lists the first 50,000 paths, its cap.

### When the indexer gives up

The indexer is restarted after a crash, 1, 4 and then 16 s later. On a fourth crash in a row it stays stopped for ten minutes (`indexClient.ts`). New sessions then get no `geminicode-index` server in `session/new` and no `indexHint`, since `mcpServers` is given per session. A session already running keeps the tools, and their calls fail with a message.

### Ripgrep

- On `cms-vca2` (19,800 files) one search took 2.4 to 7.3 s with `git grep` and 0.6 to 2.2 s with ripgrep. An agent runs 5 to 10 searches per question.
- The CLI's `grep_search` uses `bundle/vendor/ripgrep/rg-<platform>-<arch>`, or an `rg` in a system folder (`/usr/bin`, `/opt/homebrew/bin` and the like). Otherwise it falls back to `git grep` ("Ripgrep is not available. Falling back to GrepTool.").
- The npm package ships neither, so a copy installed from npm alone falls back.
- GeminiCode copies the app's ripgrep to that path in the bundled copy and in the copies it installs (`cliRipgrep.ts`).

### Agents with and without the index

Real sessions with `gemini-3.8-flash` on `cms-vca2`: four questions with checked answers, and every answer correct in every setup.

- Sending one line asking the model to use the index tools first (`indexHint`) made it call `code_search` or `find_symbol` first every time. In one round the median was 36 s against 60 s. In another, where the medians matched, it made fewer tool calls (5.8 against 7.3) and read a quarter fewer input tokens (469k against 614k).
- With the index tools listed but no nudge, the model mostly kept to `grep_search`. The median was 60 s with no index and 58 s with it.
- Each model call carried about 70,000 tokens of the repository's own context files, which dominates time and cost either way.
- The model often re-reads and re-greps what the index found. The index tools' results advise against it.
- An open-ended question ("where is the front-end wishlist code?") ran past four minutes in every setup.

### What a model call carries

One "reply OK" prompt with `gemini-3.8-flash` in `cms-vca2`:

| Setup | Input tokens |
| --- | --- |
| With its GitLab (58 tools) and Jira MCP servers | 63,547 |
| With neither | 32,209 |
| In an empty folder | 9,620 |

So the CLI's own prompt and tools were 15% of the call, the context files 36% (`GEMINI.md` importing nine rule files, 68 KB, and the skills list), GitLab's tools 32% and Jira's 17%. GeminiCode's own servers added about 4,200 tokens. Every step of an agent sends all of it again. Agent Setup's **Measure** (`contextCost.ts`) repeats this measurement for any folder.

### How the CLI finds code

Read from the CLI: in ACP mode it finds code with `glob`, `grep_search` (ripgrep), `list_directory`, `read_file` and `read_many_files`, plus the `codebase_investigator` subagent, one model call each. Nothing indexes the codebase. MCP tools from `mcpServers` reach the model as `mcp_<server>_<tool>`, and only in trusted folders (see above).

## Attached context and tool images

- A `resource_link` with a `file://` URI is read like an `@path` in the terminal: the CLI reads the file itself, skipping git-ignored files and asking before files outside the workspace. Attaching a file therefore sends only its path.
- An embedded `resource` is added as context and shown to the model as `@<uri>`, so selections carry a `#L<start>-L<end>` fragment.
- `image` blocks become inline data.
- For a model whose name starts with `gemini-3-` (`supportsMultimodalFunctionResponse`), the CLI puts a tool's image inside the function response rather than beside it. Whether those models see the image was not checked against the real service, so for them, and on Auto, `browser_screenshot` also returns the page's text snapshot.

## Forking and compacting a session

Read from gemini-cli 0.64.0's bundle, the same in 0.66.0, and checked by `realSessionSnapshot.test.ts`.

- There is no fork over ACP. The ACP library the CLI bundles routes `session/fork` to `agent.unstable_forkSession`, which the Gemini agent does not implement, so the call fails as an unknown method. `sessionCapabilities` advertises neither fork nor resume.
- A copied chat file loads. A copy with a new `sessionId` (and the target folder's `projectHash`) in another registered folder's chats folder opens there with `session/load`, with tool calls replayed, and the next request carries its history. A folder is registered in `projects.json` when the CLI first opens a session there.
- The session context is rebuilt on load. The CLI drops saved user messages that start with `<session_context>` and puts a fresh one first, for the folder the session opens in, so a copy's workspace paths are the new folder's.
- Paths outside the folder are refused. In the copy, a write to the parent's folder fails with "Path not in workspace ... resolves outside the allowed workspace directories".
- Compression runs when a request would pass `model.compressionThreshold` of the model's limit (0.5 by default). It truncates large tool output, summarises the oldest 70% into a `<state_snapshot>` with the model, and keeps the newest 30%.
- The compressed history replaces the old one in memory only. No record of it is written to the chat file, so `session/load` rebuilds the whole history. Across 30 saved sessions over 50k tokens, the file's history was up to 7.6M tokens while the last request sent 60k. A session reopened, or copied whole, starts far larger than it last ran.
- A loaded session starts on Auto unless a model is set, so its first request routes through Flash-Lite first.
- ACP mode registers six commands: `memory`, `extensions`, `init`, `restore`, `about` and `help`. `/chat save` and `/chat resume` (chat checkpoints) and `/compress` exist only in the terminal UI.
- `/restore` over ACP needs `general.checkpointing.enabled`. With it, the CLI writes a checkpoint (a shadow Git commit plus the history) before each tool call that edits files. Restoring puts the files back but only reports "Loaded history with N messages": the history never reaches the session. Checkpoints are kept per folder, so a session in another folder can't see them.

## Steering a running turn

The chat steers by stopping at a point where no tool runs and sending the message straight away, with the CLI's own steering wording as a hidden note (`promptQueue.ts`), because ACP offers no way to add a message to a running turn.

Read from gemini-cli 0.64.0's bundle and the 0.67.0 nightly of 2026-10-23; the ACP loop is the same in both, and in 0.66.0.

- ACP has neither queueing nor steering. The ACP session's `prompt()` sends each round's tool results straight back (`currentParts = toolResponseParts`) without reading injections, and the agent has no extension method or notification for a client to add one. A second `session/prompt` while one runs aborts the running one first (`pendingPrompt.abort()`).
- Hooks offer no way in. `BeforeAgent` fires once per prompt id, `AfterTool` does not run on the ACP tool path (`runTool` calls `invocation.execute` directly), and `BeforeModel` changes only the one request.
- The terminal UI queues by default. A message typed while the agent works waits and goes as the next prompt once the turn ends.
- Steering mid-turn is terminal-only and experimental. With `experimental.modelSteering` on (off by default), a message typed while tools run is kept as a `user_steering` injection (`injectionService.addInjection`). It is put in front of the next tool results as "User steering update", with `USER_STEERING_INSTRUCTION` telling the model to change only the tasks it affects. This happens in the terminal UI's `useGeminiStream`, not in core.

## Subagents

The CLI's `invoke_agent` tool reaches ACP as one `think` tool call titled `Delegating to agent '<name>'`, followed by its final report. The subagent's own steps are not sent.

## The telemetry file

With these variables set, the CLI writes telemetry to a local file:

```sh
GEMINI_TELEMETRY_ENABLED=true
GEMINI_TELEMETRY_TARGET=local
GEMINI_TELEMETRY_OUTFILE=<file>
GEMINI_TELEMETRY_LOG_PROMPTS=false
```

The file holds JSON objects back to back, not one per line. GeminiCode's trace reader (`parseTraceFile`, `summarizeTrace` in `traceRecording.ts`) reads it. A one-prompt run against the stand-in wrote these events:

| Event | Fields of note |
| --- | --- |
| `gemini_cli.config` | |
| `gemini_cli.startup_stats` | The start-up phases, each with `duration_ms` |
| `gemini_cli.user_prompt` | |
| `gemini_cli.model_routing` | `routing_latency_ms`, `decision_model` |
| `gemini_cli.api_request` | |
| `gemini_cli.api_response` | `model`, `duration_ms`, `input_token_count`, `cached_content_token_count`, `output_token_count`, `thoughts_token_count`, `role` |

It also wrote the metrics `gemini_cli.startup.duration`, `gemini_cli.api.request.latency`, `gemini_cli.model_routing.latency` and `gemini_cli.token.usage`. A turn with tools adds the event `gemini_cli.tool_call`.

With prompts off, the file carries no prompt or reply text, but it does carry the CLI's system prompt and tool declarations as span attributes.

## Usage statistics and chat files

- With usage statistics on, the CLI posts to `play.googleapis.com` in the background.
- The CLI appends a few lines per prompt to the session's chat file, and by default deletes chats older than 30 days (`general.sessionRetention`).

## The chat view and bundles

Measured with GeminiCode's own code, not the CLI.

- Re-rendering only the blocks of a streaming reply after its last finished one keeps an update at about 2 ms for a 30 KB reply. Re-rendering the whole reply cost about 25 ms.
- `test/perf/budgets.test.ts` times this and the other paths a user waits on (a keystroke, a streamed chunk, switching agents, Enter to the first chunk, a 500-thread project), checks each bundle's size, and fails CI past any budget.

Production bundle sizes:

| File | Bytes |
| --- | --- |
| `dist/extension.js` | 955,144 (29 Oct 2026; 1,212,205 before the ACP SDK moved out) |
| `dist/connection.js` | 253,633 (the ACP SDK and zod with English messages only) |
| `media/chat.js` | 253,936 |
| `media/draftMarkdown.js` | 126,052 |
| `media/home.js` | 28,043 |
| `media/teamFlow.js` | 25,130 |

KaTeX (271,660 bytes) and the highlighter (158,012) load only when a reply needs them. The ACP SDK and zod are in `connection.js` (`src/connection.ts`), loaded by the runtime when the first agent process starts, seconds after activation; the context probe and the benchmark, which speak ACP themselves, come from the same bundle.
