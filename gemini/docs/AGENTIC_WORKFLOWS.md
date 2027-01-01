# Agentic development workflows: proposal

GeminiCode gathers context well: Jira, Confluence, GitLab, SonarQube, Snyk, Figma, the browser and the workspace index all reach the agent. This page is the design for the other half, closing the loop around the agent's work, so that what it produces is checked, reviewed and fixed before a person spends time on it. It also records what the APAC Agentic Toolkit (`apac-agentic-toolkit` and its acceptance repository `apac-agentic-toolkit-test`) contributed to that design.

The design has six phases. In GeminiCode 2.0:

| Phase | State | Described in |
| --- | --- | --- |
| 1: Verify | Built | [Verify an agent's work](guide/agents.md#verify-an-agents-work), [ARCHITECTURE.md](ARCHITECTURE.md#verify) |
| 2: A second reader for an agent's changes | Built | [A second reader](guide/review.md#a-second-reader) |
| 3: Test-first tickets | Built | [Test First](guide/agents.md#test-first) |
| 4: Security audit and fix | Not built | [What is not built](#what-is-not-built) |
| 5: Red main on Home | Not built | [What is not built](#what-is-not-built) |
| 6: Best of N | Not built | [What is not built](#what-is-not-built) |

2.0 also joins the first three into one sequence, a Run, and adds containment and Lessons. [GeminiCode 2.0](#geminicode-20) says how the release took this design in. Where a built phase's section here and the guide disagree on a detail, the guide and ARCHITECTURE.md are right: this page gives the reasoning, and they describe the behaviour.

## What is missing today

GeminiCode can start an agent on a ticket, give it its own branch, preview its work in your checkout, open a merge request and fix a red pipeline. The design starts from what sits between "the agent finished its turn" and "a person reviews the merge request". Without the work on this page, all of that is left to the person. There are six gaps, and 2.0 closes four of them.

| Gap | What it means | In 2.0 |
| --- | --- | --- |
| Nothing verifies an agent's change | No checks run when a turn ends, and Preview in Workspace, Merge into Your Branch and Open Merge Request don't know whether the tests pass. A thread's "Done, tests pass" is free text | Closed by Verify (phase 1) |
| Nothing notices weakened tests | An agent that edits a failing test until it passes looks the same as one that fixed the code | Closed by Verify's second run with the original tests |
| An agent's changes get no second reader | A review that opens the diff only, or answers in chat, leaves no findings on lines | Closed: **Review > An Agent's Changes** and **Review My Changes** both start a second reader (phase 2) |
| Tickets aren't checked for readiness | An agent starts on a ticket with no acceptance criteria as readily as on one with them | Closed for Test First and Runs, which ask first (phase 3) |
| There is no security audit flow | Snyk and SonarQube cover dependencies and known rules. A question such as "do these handlers check authorisation?" has only the general `research` tool | Open (phase 4) |
| A red main branch is invisible | Pipelines are read for merge requests only | Open (phase 5) |

## The APAC Agentic Toolkit, assessed

The toolkit runs the Cursor CLI inside GitHub Actions. It turns an issue labelled `agent:ready` into a draft pull request, reviews pull requests, audits chosen folders for security defects, fixes one verified finding, and repairs a failed default-branch CI run. Each task is generated in a locked-down container, validated on a separate VM and published by a third job. The test repository holds planted-defect fixtures and an independent verifier that checks every release against them.

Every file in both repositories was read for this assessment. Most of the code exists because three CI jobs with different permissions must prove to each other that they saw the same artifact. A desktop app with one process and local git has no such boundary. A few mechanisms are small, well tested and carry over directly.

### Worth taking

| Toolkit mechanism | Where it lives | What it becomes in GeminiCode |
| --- | --- | --- |
| **Protected-baseline overlay.** After the candidate's own checks pass, the repository's original tests and test configuration are written back over the candidate, and the acceptance checks run again. A change that only passed by editing tests fails. | `src/validation.mjs` (`executeValidation`), `src/preflight.mjs` | The core of **Verify** (phase 1). |
| **Regression contract.** A task names the tests that must fail before and pass after; anything else failing, or zero tests running, doesn't count. | `scripts/acceptance-outcome.mjs`, the fixture policies in `-test/.github/*.json` | **Test-first tickets** (phase 3). |
| **Published bytes equal tested bytes.** The verifier compares each pushed blob with the bytes that passed validation. | `scripts/acceptance-outcome.mjs` | Checks bind to a git tree. The Verify card says when the tree changed since checks last passed (phase 1). |
| **Findings schema, re-checked against the file.** Each finding has a path, a line, a severity, a title and evidence with a concrete trigger. Before anything is shown, the line must exist in the file read back from git, and findings on unchanged lines go to the summary. | `src/policy.mjs` (`validateFindings`), `src/review-lines.mjs` | Review of an agent's changes with findings on lines (phase 2), and the audit report (phase 4). |
| **Coverage stated, never implied.** A review that left files out lists them with the reason, and the prompt forbids claiming the whole change is clean. | `src/review.mjs`, `src/runtime/instructions.mjs` | The same line in every review and audit GeminiCode writes, including merge request reviews. |
| **Procedures that ask for evidence.** Four short prompts: name the trigger, the impact and the line; prefer a few supported findings to guesses; "suspected from inspection, not reproduced"; never weaken tests. | `procedures/*.md` | The wording of the reviewer, auditor and fixer prompts in phases 1 to 4. |
| **Audit, then fix one verified finding.** Audit never edits; remediation takes one finding, first checks it applies, and must keep a regression test. | `procedures/audit.md`, `procedures/remediate.md`, the audit and remediation fixtures | **Security audit** (phase 4). |
| **Repair a red default branch,** only for the latest commit, with a bounded tail of each failed job's log. | `src/events.mjs` (`ciTask`), `src/github.mjs` | **Red main on Home** (phase 5), for GitLab pipelines. |
| **Planted-defect fixtures with a clean control.** A defect file and a behaviour-preserving twin; a false positive fails the case as much as a miss; expected severities are a set, declared before the run. | `-test/acceptance/review/`, `-test/src/query.mjs` and `safe-query.mjs` | The review cases in `gemini/bench/review-cases`, run when a prompt or the CLI changes (phase 2). |

### Already covered in GeminiCode

- **Untrusted text framed as data.** The toolkit puts task text and diffs in a file the model is told to treat as data. GeminiCode wraps everything from Jira, GitLab, Confluence and Figma in `<external>` and says so in the server's instructions.
- **A branch's own agent configuration can't run.** The toolkit hides `.cursor/`, `AGENTS.md` and `.mcp.json` from the model. GeminiCode reviews merge requests in `~/.geminicode/reviews`, which the CLI never trusts, so a branch's settings, hooks and MCP servers never load.
- **Idempotent, audited writes.** The toolkit reuses its branch and edits one status comment per request. GeminiCode records an intent before every team write, reports a half-done two-step write as such, and keeps review drafts until you post them.
- **The toolkit's own skill.** Its `.agents/skills/apac-agent-toolkit` skill loads in GeminiCode as it is, since GeminiCode reads `.agents/skills`. A repository that installed the toolkit can start its hosted tasks from a GeminiCode chat with nothing built.

### Left out, and why

- **Event-triggered and background runs** (labels, pull request events, failed CI starting work by themselves). ADR 0009 keeps GeminiCode desktop-only: nothing runs while the app is closed. Home can show what is ready or red; a person starts the work.
- **GitHub.** The toolkit is built on GitHub; GeminiCode's teams use GitLab and have no GitHub integration. Adding one is a project of its own and belongs only on a team's request.
- **The container, the receipt chain and the release-evidence gate.** They prove one CI job's output to another and replace a cross-repository token. Locally, one tree hash does the job.
- **The xAI gateway and request recorder.** They exist because Cursor can't report usage for a key brought from elsewhere. The Gemini CLI reports usage itself, and GeminiCode shows only what it reports.
- **Delivery declarations** (`owner`, `providerApproval`, `data: synthetic`). These are organisational controls for a hosted bot, and GeminiCode has no admin policy.
- **Path allow-lists for the model.** GeminiCode limits an agent to its folder and keeps secrets and ignored files out. Prefix-only read and write lists would add a second, weaker policy.

## Proposed work

Six phases, in the order that gives each one the most to build on. Phase 1 is the foundation the others use. Phases 1 to 3 are built and described here as they work; phases 4 to 6 are designs.

### Phase 1: Verify

**What.** GeminiCode runs the repository's checks in the agent's folder and shows the result on a card in the Changes panel, above Preview in Workspace, Merge into Your Branch and Open Merge Request, so you read it before you use them.

- **Checks** come from the team defaults, `.gemini/geminicode-tools.json`, in a `checks` section: the commands (such as `npm test`), the paths whose original version counts (`protected`; by default test folders and files, `package.json`, the lockfile and test configuration), where a JUnit report is written (`report`), and when to run (`afterTurn`: `always`, `ask` or `never`; default `ask`). With `ask` the card offers **Run Checks** and nothing asks after each turn; with `always` the checks run after each turn that changed files. A repository's commands are shown and asked for once, **Don't Run**, **Run Once** or **Run and Remember**, as the worktree setup script is, and run only in a trusted folder.
- **Two runs.** First the commands run on the agent's work as it is. When those pass and the agent changed a protected file, they run again in a scratch copy with the protected files put back as they were at the agent's base commit. The scratch copy is a clone of the agent's whole folder, ignored files included, since checks need what git does not carry (`node_modules`, a build folder). The card then says, for example, **Passes with the agent's test changes, fails with the original tests**, and lists the test files the agent changed.
- **Bound to a tree.** A result records the git tree it ran on (`snapshotTree` in `src/acp/worktreeApply.ts` makes one without touching the index). When the agent edits files after it, the card says so, such as **Checks passed on an earlier version**. A result is kept for the window, not across a restart. Nothing is ever refused on a result: the person decides.
- **Fix failures.** A failed run offers **Send Failures to Agent**: the command, its exit code and the last 200 lines, wrapped as external data, as **Send Output to Gemini** does. The opt-in **Keep going until checks pass** sends them by itself, at most `gemini.verify.maxRounds` times (default 2), and stops early when a round changes nothing. Each round is an ordinary turn, so its tokens show as any turn's do. The chat's **+** menu offers the same with a command of your own, for a repository that names no checks.
- **Projects.** A thread's checks run when its repository says `always`, and the coordinator's next wake carries the result in place of the thread's own word for it.

**Where.** The decisions (which run, what counts as protected, how a result relates to a tree, the round limit) are in the editor-free `src/acp/verify.ts`. Running the commands is on the host side (`src/acp/verifyRun.ts`, `src/host/agents/agentVerify.ts`), loaded on demand in `dist/agentWork.js`. The result shows in the Changes panel (`src/host/changesPanel.ts`, `webview-src/changes.ts`), beside the merge request card, not in a view of its own. The `checks` section is read by `src/acp/checksConfig.ts`, with the team defaults reader `src/acp/teamDefaults.ts`. The file is a versioned contract under ADR 0008, so a change to the section needs its version and migration noted.

**Why first.** It answers the most common question about an agent's work, is the cheapest to build on existing parts, and every later phase relies on it.

**Risks.** Checks run with your permissions, as the agent's commands do; the trust prompt and the same risky-command rules apply. For long test suites: runs never block the chat, start only after the turn ends, and a new turn cancels a run that hasn't finished.

### Phase 2: A second reader for an agent's changes

**What.** **Review > An Agent's Changes** and **Review My Changes** start a reviewer agent in Plan mode, in a fresh session that didn't write the code, and turn its findings into comments on the lines of the diff: Bug, Should fix, Question or Nit, each with a trigger and evidence. Instead of **Post**, the actions are **Send to Agent** (the ticked findings go to the agent that wrote the change, or to a new agent for your own changes) and **Dismiss**.

- Findings follow the toolkit's schema and are checked against the file read back from git. A finding moves to the line its quoted code is on; one whose code is not in the file is shown unticked and says so.
- When the reader left changed files unread, the review names them.
- Phase 1's check results go in the reviewer's prompt, so it doesn't spend findings on what a test already caught.

**Where.** The merge request review turns a JSON findings block into a draft with comments on lines (`src/acp/reviewDraft.ts`, `src/host/reviewComments.ts`, `src/acp/contextPack.ts`). The second reader points the same draft at a local diff and replaces the GitLab post with a prompt to an agent (`src/host/reviews.ts`, `src/host/reviewSession.ts`). Its prompts use the procedures' wording.

**Bench.** `gemini/bench/review-cases` holds the cases that grade the reader: each a planted defect with a clean twin, an expected path and line, and a set of accepted severities, run by hand when a reviewer prompt or the CLI version changes. A false positive on the clean twin fails the case. The bench's grader runs in the agent's tree with the protected-file overlay from phase 1, so a task the agent "completed" by editing its tests isn't counted, and a variant with `checkRounds` runs the Keep going loop.

### Phase 3: Test-first tickets

**What.** Starting an agent on a Jira ticket offers **Test First**:

1. The agent reads the ticket and writes the tests its acceptance criteria describe, and nothing else, then stops.
2. GeminiCode runs them on the base commit. They must fail, and the run lists which. Tests that already pass are reported, since they don't describe the change.
3. You approve the tests (or ask for changes), and they become protected for this agent.
4. The agent implements. Phase 1's two runs then show whether the named tests pass, whether anything else broke, and whether the agent touched the approved tests.

Step 1 includes a **readiness check**. When the ticket has no testable acceptance criteria, the agent writes no tests and drafts the questions instead, for you to answer yourself or to have posted as a Jira comment through the usual permission card.

**Where.** A start option beside Plan First in **Start Agent on Jira Ticket** (`gemini.team.startOnTicket`; the ticket prompts are in `src/acp/teamFlowLogic.ts`). The contract (named tests, before and after) is in `src/acp/testFirst.ts` and `src/acp/verify.ts`. Telling which named tests failed needs a test report: `src/acp/testReport.ts` reads JUnit XML where the repository's runner writes it and `checks.report` names it, and the card falls back to exit codes only, saying so.

### Phase 4: Security audit and fix

Not built, and not in 2.0. This is the design.

**What.** **Review > Security Audit...** asks for a scope and a question, such as "the API handlers: missing authorisation and injection". Read-only workers, the same as the `research` tool's, read the scope; a verifier rereads each finding; the result is a findings report with path, line, severity, trigger and impact, each marked "suspected from reading the code, not reproduced". Snyk's and SonarQube's open issues in the same paths can be included.

The report stays on your Mac, like a review draft. Each finding has **Dismiss**, **Mark Verified** and **Fix**. Fix starts an agent on its own branch with that one finding. The agent first checks that the finding applies, then makes a focused change with a regression test, and phase 1 verifies it.

**Where.** `src/acp/research.ts` plans slices, runs read-only workers four at a time and verifies. This phase gives it the audit procedure and the second reader's findings schema, and stores the report as review drafts are stored (`src/acp/reviewStore.ts`). Entry is one more choice in `Gemini: Review...`, so the command palette budget in `test/perf/surface.test.ts` doesn't grow.

### Phase 5: Red main on Home

Not built. This is the design.

**What.** When the latest pipeline on the default branch, or the release branch Quality watches, has failed, Home says so with the failed jobs and **Fix**. Fix starts an agent on its own branch named after the pipeline, with the failed jobs' names and a bounded tail of each log as its first prompt. Phase 1 verifies the fix, and Open Merge Request links the pipeline. A pipeline that isn't on the branch's latest commit isn't offered, since it may already be fixed.

**Where.** `gitlab_job_log` and the pipeline reads exist for merge requests (`src/acp/gitlab.ts`); the MR panel's **Fix Pipeline** prompt is the model. Home's card shows only while a pipeline is red, so it adds nothing to Home's controls the rest of the time.

### Phase 6, later: Best of N

Not built. This is the design.

**What.** For a ticket where the approach is open, **Try Two Ways** forks the agent after its plan into two threads on their own branches, optionally on different models. When both finish, a comparison card shows each one's phase 1 result, phase 2 findings and diff size, with **Keep This One**. It is built entirely from Fork, Projects and the earlier phases.

**Why later.** It doubles the quota a ticket uses, and is worth building only once phases 1 and 2 make the two attempts comparable without reading both diffs.

## Cross-cutting rules

- **Performance first.** Nothing runs in the chat's path: checks start after a turn ends, reviews and audits in their own sessions. New code loads on demand (`dist/onDemand.js`, `dist/pages.js`), and the `dist/extension.js` budget doesn't grow.
- **One place per job.** Check results live in the Changes panel, reviews and audits under **Review**, red pipelines on Home. Any new command or setting raises a budget in `test/perf/surface.test.ts` on purpose.
- **Only the CLI's numbers.** Token and time figures come from what the Gemini CLI reports. Check results are counts GeminiCode observed, such as exit codes and named tests.
- **Nothing is refused for you.** Verify, review and audit inform Preview in Workspace, Merge into Your Branch and Open Merge Request; they never block them. The confirm class is unchanged.
- **Testable logic in `src/acp`.** Each phase's decisions live in editor-free modules with Vitest tests, against the fake agent; the real app is checked with the `geminicode-real-app` skill.
- **Docs in the same pull request.** `guide/review.md`, `guide/agents.md`, `guide/projects.md` and `guide/team-tools.md` describe each phase as it lands, and `ARCHITECTURE.md` gets its module notes.

## Decisions needed

The design raised three questions. All three are settled, and none is open.

1. **Which phases the feature freeze of 31 October 2026 is lifted for.** Every phase: the freeze ended on 1 December 2026.
2. **Whether checks after a turn default to Ask or Always.** `ask`, which offers **Run Checks** on the card.
3. **Whether Keep going until checks pass belongs in phase 1, or waits until phase 1 has been used for a while.** It is part of phase 1.

## GeminiCode 2.0

On 1 December 2026 the feature freeze ended and this design became part of the plan for GeminiCode 2.0. There is no 1.9: everything merged after 1.8, Verify and the model-results work included, ships in 2.0.

2.0 lets a team member hand over a ticket and get back a branch that has been checked, read by a second agent and fixed. The stretch between "the agent's turn ended" and "the merge request is open" becomes one object, a **Run**: readiness check, plan, optional tests first, implementation, checks, a second reader, bounded fix rounds, then a card with the evidence. Ahead of that, 2.0 removes two things that confuse a team: agents' folders showing as repositories in Source Control, and comments on your own merge request that can only be answered in GitLab.

The models are fixed by the Gemini Code Assist Enterprise licence, so the gain has to come from the harness around them. Most of its parts are in place: Verify, the project coordinator, the research workers, merge request reviews with findings on lines, agents on their own branches and the benchmark. 2.0 joins them.

The plan has six phases, numbered 0 to 5, merged to `main` one pull request at a time and shipped together as one release. Its phase numbers are not this page's; the table names this page's phases where the plan takes them in.

| Phase | What it does | State |
| --- | --- | --- |
| **0: Decisions, a spike and a baseline** | Nothing ships from it; it settles what the later phases depend on. The freeze decision, the move to upstream VS Code 1.148.0, a spike of the CLI's `--sandbox` under ACP (Phase 3's containment depends on it), a `gemini/bench` baseline on the enterprise sign-in, the quota a ticket uses, and a question to the team about the mistakes they make with agents' folders. | Done, except the question to the team, which has not been asked. The freeze decision is made and upstream 1.148.0 is merged (pull request #155). The spike passed for the CLI's per-command sandbox only, not for `--sandbox` ([FINDINGS.md](FINDINGS.md#the-clis-sandboxes-on-macos)). The baseline and the quota figures are measured on six tasks from this repository's own history ([FINDINGS.md](FINDINGS.md#what-a-ticket-costs)); a baseline on a team's tickets was left out by decision. |
| **1: One checkout in view** | Source Control shows only your own checkout. An agent's work is previewed or taken, two verbs in place of about ten actions, and the merge button names its branch. Files, terminals and the Files page of an agent's copy are marked as such. An agent's copy, its branch and its row leave when the work does, so copies do not pile up. | Built and merged, in pull requests #156 to #167, with fixes in #172 and #173. |
| **2: Review both ways** | **Address Comments** on your own merge request: the Review page in an author's mode, with fix with Gemini, reply or resolve per thread, so no thread needs GitLab in the browser. And the second reader for an agent's changes, this page's phase 2, with its review cases in `gemini/bench`. | Built: Address Comments, the second reader (Review My Changes, and An Agent's Changes in the Review picker), three review cases and the grader's protected tests. |
| **3: The loop's parts** | Three parts a Run needs. Test-first tickets, this page's phase 3. A fresh CLI session for each step of a Run, with a short handoff note and only that step's tools. Containment: a Run's own copy runs under the CLI's sandbox, so commands there need no card each. | Built and merged (pull requests #179 to #181). Containment is built on what the spike passed, the per-command sandbox, as two modes an agent on its own branch can be put in: **YOLO, contained** and **Sandboxed**, which is the same sandbox in Auto Edit ([Contain an agent](guide/agents.md#contain-an-agent)). In both, commands write only in the agent's copy. A Run does not turn either on by itself. |
| **4: Runs** | A Run takes a ticket through readiness, plan, optional tests first, implementation, Verify, the second reader and fix rounds, to a ready card with the evidence. It stops at your gates (the plan, and the tests with Test First), is bounded by Verify's round limit, and is recorded as it goes, so Home lists it with **Resume** after a restart. It works only while the app is open. | Built and merged (pull requests #182 to #184), for a Jira ticket and for a project's threads ([Runs](guide/agents.md#runs)). A Run is a start option, not the default for tickets: the benchmark run as Runs completed 3 of 6 tasks where the plain turn completes 6 of 6, on a run the day's quota cut short ([FINDINGS.md](FINDINGS.md#what-a-ticket-costs)). |
| **5: Learning and measurement** | Lessons: findings, failed checks and undone edits that recur become a proposed edit to the rules or a skill, shown as a diff you approve. Repository evals: the benchmark run on a repository's own merged merge requests, to compare models and settings there. Then the smaller items: Debug mode on by default, red main on Home (this page's phase 5) and Try Two Ways (phase 6), which comes last. | Lessons is built ([Lessons](guide/agents.md#lessons)). The rest is not started. |

Left out of 2.0 by decision: this page's phase 4, the security audit and fix, which follows 2.0 on the second reader's findings schema; cloud, scheduled or event-started agents (ADR 0009); a second backend or newer models; admin policy or locked settings; auto-update; estimated figures anywhere in the app; and a GitHub integration.

Six decisions were made on 1 December 2026:

- **The feature freeze** ends, for every phase of the plan.
- **No 1.9.** Verify and everything else ship in 2.0.
- **Keep Changes** goes as a separate ending. Taking work is one act and never leaves it in two places. As built, **Take Changes** is one of the ways to take, offered only while you preview.
- **Agents' folders in Source Control** are kept out in whichever way proves most appropriate in the real app. Beyond that, agents and their copies stay clean and do not pile up.
- **The mode of a contained Run** is yours to choose: any approval mode the picker offers, with or without containment. There is no admin policy and nothing is locked.
- **Lessons** are proposed for both the repository's files and your own `GEMINI.md`.

The working copy of the plan, with the list of what is owed before the release, is kept outside the repository by the owner. This section is a summary of it.

## What is not built

Everything on this page that is open, in one place:

- **Security audit and fix** (phase 4). Not in 2.0; it follows it.
- **Red main on Home** (phase 5). In the 2.0 plan's last phase, not started.
- **Try Two Ways** (phase 6). In the 2.0 plan's last phase, not started, and last in line.
- **Repository evals.** The benchmark on a repository's own merged merge requests, to compare models and settings there. Not started. `gemini/bench/select.mts` picks the tasks from a team's Jira and GitLab; no baseline on a team's tickets has been run.
- **Debug mode on by default.** Not started: `gemini.debugMode.enabled` defaults to off.
- **Runs as the default for tickets.** A Run is one of four start options. It is not the default because the benchmark run as Runs on record in FINDINGS.md did worse than the plain turn, on a run the day's quota cut short.
- **Checks for a thread in several repositories.** Such a thread is checked in none, and is never started as a Run.
- **The question to the team** about the mistakes they make with agents' folders (plan phase 0). Not asked.
