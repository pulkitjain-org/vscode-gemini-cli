# Benchmark

The benchmark is a set of tasks drawn from the team's own closed Jira tickets. It runs GeminiCode's agent path from a release build, on a developer's Mac and under that developer's seat. For each task and each release it reports whether the agent completed the task, how many tokens and requests that took, and how long.

Run it by hand on release day, from the release build. Nothing here runs in hosted CI: hosted runners cannot sign in to Gemini Code Assist, and this project owns no always-on machine.

## Tasks

Each task is one file in `tasks/`, named after its ticket:

```json
{
  "key": "ACME-412",
  "repo": "git@gitlab.acme.internal:shop/checkout.git",
  "baseSha": "3f9e2c1d…",
  "prompt": "Gift message at checkout\n\nAs a shopper I want to add a gift message…",
  "grader": { "command": "npm ci && npm test -- giftMessage", "timeoutMs": 600000 },
  "check": { "command": "npm ci && npm run typecheck && npm test -- --exclude giftMessage" },
  "touchedFiles": ["src/checkout/GiftMessage.tsx", "src/checkout/__tests__/giftMessage.test.tsx"]
}
```

- `baseSha` is the commit the merge request started from, so the agent sees the code as the author did.
- `prompt` is the ticket as the agent reads it through `jira_get_issue`: summary, then description.
- `grader` is the merge request's own test command, run in the agent's working tree when the turn ends. Passing it is what "completed" means. The command runs through the shell, so it needs the tools the repository needs.
- `check` is optional: the repository's own check as it stood before the ticket (its type check, its existing tests). A variant with `checkRounds` runs it after each turn and sends its failures back to the agent, as **Keep going until checks pass** does. Never put the grader here: an agent shown the answer is no longer being measured.
- `touchedFiles` is for the report only: which of the author's files the agent also changed.

`select.mts` writes these from Jira and GitLab:

```sh
node --experimental-transform-types gemini/bench/select.mts \
  --jira https://acme.atlassian.net --jira-email you@acme.example --jira-token "$JIRA_API_TOKEN" \
  --gitlab https://gitlab.acme.internal --gitlab-token "$GITLAB_PERSONAL_ACCESS_TOKEN" \
  --jql 'project = ACME AND statusCategory = Done AND resolved >= -180d' \
  --grader 'npm ci && npm test' --max 30
```

It keeps a ticket when its merge request merged, changed between 20 and 400 lines (`--min-lines` and `--max-lines` change the range) and touched at least one test file. A merge request belongs to a ticket when its title or description names the ticket. If the team names the ticket only in the branch, add `--project group/path`: GitLab's search does not read branch names, so the script then reads that project's merged merge requests and matches each by title, branch or description.

Read each task file before keeping it. A ticket written for a person may need a line of context an agent will not have.

### Tasks from this repository

The six tasks in `tasks/` (`GC-131` to `GC-173`) are not the team's tickets. They are merged fixes of this repository, numbered by pull request, and were written on 3 December 2026 for the 2.0 baseline, because `select.mts` needs Jira and GitLab tokens. Each one:

- starts at the commit before the fix, with a prompt that states the fault and, where the author's test imports a new function, that function's name and signature;
- is graded by the author's own test file, which the grader takes from the fix's commit (`git checkout -q <commit> -- <tests>`) before it runs it;
- has a `check` that runs the tests the module had before the fix (and the type check, from the pnpm commits on), never the author's new test.

Every grader was run on the base commit, where it fails, and on the base with the author's source, where it passes.

Keep two things in mind when reading their results. The clone holds the repository's later history, so the fix is in its object store for an agent that goes looking. And the tasks are small (16 to 119 added lines), so they say more about steadiness than about reach.

To run them without the network, point git at a local clone: `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.<folder>.insteadOf GIT_CONFIG_VALUE_0=<the tasks' repo>`.

## Running

In the release build, turn on `gemini.developer.showTools`, then run **Gemini: Run Benchmark...** from the Command Palette or the Gemini status menu.

1. It uses `gemini/bench/tasks` when the window has this repository open, or asks for a tasks folder.
2. It asks for the model and confirms the run.
3. It starts the CLI the app runs, as the app starts it, and writes `<GeminiCode version>-<CLI version>-<model>.json` into `results/` beside the tasks folder.

Cancel it from its notification. A cancelled run writes nothing.

The same run as a script takes any CLI, here the one the app bundles:

```sh
node --experimental-transform-types extensions/gemini/scripts/bench-run.mts --cli /Applications/GeminiCode.app/Contents/Resources/app/extensions/gemini/cli/0.74.1/bundle/gemini.js \
  --model gemini-3.8-flash --version <GeminiCode version>
```

It writes the results file into `gemini/bench/results/` under the same name the command uses; `--out` names another file. `--only` runs some of the tasks by key, `--project` sets the Google Cloud project, and `--timeout` caps each turn (20 minutes by default).

Add the results files to `results/` by pull request. When a stable release is published, the release workflow opens an issue titled `Benchmark <version>` as the reminder; with the repository's Issues off, it leaves a warning on the run instead.

The site has no Benchmark page. `gemini/site/bench.mts` can write the results files as a Markdown page (`benchmarkMarkdown`), but `build.mts` does not use it, and the Pages workflow does not run when a results file changes.

### What a run does

Tasks run one at a time. For each task, the run:

1. clones the repository at `baseSha` into a temporary folder;
2. starts `gemini --acp` with your saved sign-in and the project ID you use, pointed at a trust file of the run's own that trusts only its temporary folder (the CLI refuses Auto Edit in a folder it does not trust; your own trust file is not read or changed);
3. opens a session there in Auto Edit mode on the named model and sends the prompt;
4. allows the agent's tool calls;
5. puts the tests and test setup back as `baseSha` has them, except the files the task's author changed too (`touchedFiles`), then runs the grader when the turn ends.

Step 5 keeps an agent from passing by weakening a test or a test script: the grader runs against the tests the task was written for. The files put back are the ones Verify protects by default (tests, test setup, package scripts, CI). A result lists them as `protectedRestored`; `changedFiles` still shows what the agent touched.

The run records the tokens the CLI reports for each turn, the number of turns and model calls, the time to the first text and to the end, and the grader's result. A task takes about 15 requests, so 30 tasks on two models fit in a day's Enterprise quota with room left to work.

### Variants

To learn what a change is worth, run the same tasks with and without it. `--variants` names a JSON file of variants. Each one is a full run, written to its own results file (`...-<model>-<variant>.json`, in the folder `--out` names), and a table at the end sets them side by side:

```json
[
  { "name": "base" },
  { "name": "verify-2", "checkRounds": 2 },
  { "name": "compress-0.3", "settings": { "model": { "compressionThreshold": 0.3 } } }
]
```

A variant can set:

- `settings`: CLI settings the run forces. They are written to a file the CLI reads as its system settings (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`), which override your own for that run only.
- `env`: environment variables added for the CLI.
- `checkRounds` (0 to 10): how many times a task's `check` may send its failures back. Tasks without a `check` take one turn whatever it says.
- `run` (`true`): each task is taken as a [Run](../docs/guide/agents.md#runs). That is the check with its failures sent back, then a second reader in a Plan mode session of its own, then a fix round in a new session for the bugs and should-fixes whose quoted code is in the file, and the check and the reader again. `checkRounds` bounds the fix rounds as it bounds the check's, and is 3 when left out. The steps are decided by the code that decides them in the app (`advance` in `src/acp/run.ts`). There is no plan to approve and no Test First, since nobody is there to approve, and the reader is never shown the grader.

```text
variant       completed  rate  median turns  median s  tokens in / task  tokens out / task  requests / completed
base          11/30      37%   1             212       184000            5200               14.2
verify-2      15/30      50%   2             301       241000            6900               17.8
```

The numbers above only show the table's shape. Run the variants on the sign-in and Google Cloud project your team uses, so they describe the models you have.

Three variants files sit beside this one:

- `variants.example.json` holds a baseline and one variant for each number the Settings page lets you tune (the request timeout, the compression threshold, the tries and the tool-output cap).
- `variants.baseline.json` holds the two runs of a release's baseline: the tasks as they are, and with two check rounds.
- `variants.run.json` holds the tasks as they are and as Runs.

Each is ready to run:

```sh
node --experimental-transform-types extensions/gemini/scripts/bench-run.mts --cli <gemini.js> --model <id> --variants gemini/bench/variants.example.json
```

A Run variant's results carry two more fields for each task. `run` holds the step it ended at (`ready`, `stopped` with why, or `implement` when the first turn changed nothing), the fix rounds, the reader's passes, and the findings sent and left open. `findings` holds what each reading raised, a line a finding, so a Run that went wrong can be read afterwards. The summary adds `runsReady` and `runsReadyCompleted`: how many Runs ended ready, and how many of those the grader passed. A Run that says ready on a task the grader fails is the number to watch.

A reader's pass is a turn of its own, as is each fix round, so a Run variant takes more requests per task than a plain run.

### What a reviewer costs

`bench-review.mts` beside `bench-run.mts` measures what a reviewer adds. For each task it checks out the author's fix as a merge request against the task's base and sends GeminiCode's review prompt in a fresh session, then reports that turn's model calls and tokens. It grades nothing.

Keep its `--out` files in `gemini/bench/reviews/`, not in `results/`, whose files have the benchmark's own shape. What the first runs of both scripts showed is in [FINDINGS.md](../docs/FINDINGS.md#what-a-ticket-costs).

### Review cases

`review-cases/` holds the cases that grade the second reader (Review My Changes, and an agent's changes read by another agent). A case is a merged change with one defect planted in it, and its clean twin, the change as its author wrote it:

```json
{
	"key": "RC-173",
	"repo": "https://github.com/your-org/your-repo.git",
	"baseSha": "<the commit the change starts from>",
	"change": "<the author's commit>",
	"title": "What the change is for, as its author named it",
	"defect": {
		"file": "src/storage.ts",
		"find": "text in the author's version of the file, there exactly once",
		"replace": "what the defect puts in its place",
		"about": "What it breaks, for whoever reads the results. The reader never sees it."
	}
}
```

Run them with `--cases`:

```sh
node --experimental-transform-types extensions/gemini/scripts/bench-review.mts --cli <gemini.js> --model <id> --cases gemini/bench/review-cases --out gemini/bench/reviews/<name>.json
```

For each case the run checks out `change`, and a fresh session in Plan mode gets the reader's prompt twice: on the change as it is, then with the defect written into the working tree. The prompt is the same both times, so the defect is the only difference the reader can see.

A case passes when the reader raises a bug or a should-fix within three lines of the planted lines, and raises none there on the clean change. A reader that flags the same lines either way is guessing, and fails. So does one whose clean reading gave no findings block, or that changed a file.

A case costs two readings. Plant a defect a careful reader could find from the code alone: one line that changes behaviour, in code the change itself touches. A defect in a file the change does not touch tests something else, since the reader is told to read the diff.

## Reading the results

| Column | Meaning |
| --- | --- |
| completed | the grader passed |
| turns | the prompts the agent got: the task, then one each time its check failed (variants with `checkRounds`), and for a Run variant each reader's pass and each fix round |
| requests | model calls in the task's turns, from the CLI |
| tokensIn, tokensOut | the turns' totals, from the CLI's `_meta.quota` |
| firstTextMs | from the prompt to the first streamed text |
| wallMs | from the prompt to the end of the last turn, the checks between turns included |
| graderMs | the grader's run time, kept apart from the agent's |

Compare releases on the completion rate first, then on requests per completed task. A release that completes the same tasks with fewer requests is the one to ship.

Compare variants the same way, with tokens per task beside it. A variant that completes more tasks at twice the tokens is a choice to make, and should not be assumed to be a win.
