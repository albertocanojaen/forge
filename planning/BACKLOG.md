# Backlog

This file is the seed for the GitHub issues. `scripts/plan.mjs` turns each section below into one issue, in this order. After that the issues are the plan and this file is no longer updated.

**How to read it.** The line under each title is: milestone | priority | size | who | what must be done first.

- **Priority:** P0 is needed for Gate A. P1 is needed for v0.1. P2 waits until someone asks for it.
- **Size:** S is one agent session. M is two or three. L must be split before anyone starts.
- **Who:** `agent` can be done by Claude Code or Codex. `human` needs you.

## setup: Prepare the repo settings and the model key
M0 | P0 | S | human | needs: none

### Story

As the maintainer, I want the repo settings and the key in place, so that no agent session stops halfway for a permission.

### Acceptance criteria

- AC1: Given the repo settings, when a workflow opens a PR, then GitHub allows it ("Allow GitHub Actions to create and approve pull requests" is on).
- AC2: Given the default branch, when anyone pushes to it directly, then a ruleset rejects the push and asks for a PR.
- AC3: Given the repo secrets, when a workflow needs the model, then `ANTHROPIC_API_KEY` exists, is used only by Forge, and has a low monthly spending limit.

### Read first

- `docs/MVP.md`, section "Rules that do not bend"

### Out of scope

- A GitHub App

## scaffold: Create the package, the checks and CI
M0 | P0 | S | agent | needs: none

### Story

As a contributor, I want one command that tells me if the code is healthy, so that every later change is checked the same way.

### Acceptance criteria

- AC1: Given a fresh clone, when I run `pnpm install && pnpm check`, then types, lint and tests pass on Node 24.
- AC2: Given the build, when I run `node dist/cli.js --help`, then it lists the commands `gate`, `implement`, `publish`, `verify` and `report`; each one exits with code 2 and says "not implemented yet".
- AC3: Given a pull request, when it is opened, then CI runs `pnpm check` with read-only permissions.
- AC4: Given a file in `src/core/` that imports from another `src/` folder, when I run `pnpm check`, then it fails.

### Read first

- `AGENTS.md`, sections "Commands", "Layout" and "Code"

### Out of scope

- Publishing to npm, a workspace, release tooling

## config: Read forge.yml with safe defaults
M0 | P0 | S | agent | needs: scaffold

### Story

As a user, I want Forge to work without a config file, so that I can try it before I learn its options.

### Acceptance criteria

- AC1: Given no `forge.yml` or an empty one, when the config is loaded, then every default in the MVP document applies.
- AC2: Given an unknown key or a wrong type, when the config is loaded, then it fails with the key, the problem and an example of a valid value.
- AC3: Given `protected_paths` in the file, when the config is loaded, then they are added to the built-in list, which cannot be shortened.

### Read first

- `docs/MVP.md`, section "Configuration"

### Out of scope

- JSON Schema export, options the MVP document does not list

## demo-app: Add a small app to try Forge on
M0 | P0 | S | agent | needs: scaffold

### Story

As a contributor, I want a tiny app with a page and tests, so that we can run the whole pipeline without risking a real project.

### Acceptance criteria

- AC1: Given `examples/demo-app`, when I run its tests, then they pass and write `reports/junit.xml`.
- AC2: Given the app, when its Playwright test runs, then it saves a screenshot in `evidence/` whose name starts with a criterion id.
- AC3: Given the folder, when I look inside, then I find three ready-to-use example stories: one easy, one that needs a new test, and one that asks for a change in a protected path.

### Read first

- `docs/MVP.md`, section "How a criterion is proven"

### Out of scope

- A database, sign-in, a UI framework

## work-item: Turn an issue into a work item
M1 | P0 | S | agent | needs: scaffold

### Story

As a product owner, I want to write criteria in plain text, so that I do not need to learn a format.

### Acceptance criteria

- AC1: Given an issue in the format of the story template, when it is parsed, then title, story and all criteria come out with their ids.
- AC2: Given criteria without ids, when it is parsed, then they get AC1, AC2 and so on in order.
- AC3: Given no criteria section or an empty one, when it is parsed, then the result is an error that explains how to add one.
- AC4: Given hidden HTML comments or zero-width characters, when it is parsed, then they are removed before any text reaches the agent.

### Read first

- `docs/MVP.md`, section "Contracts"
- `.github/ISSUE_TEMPLATE/story.md`

### Out of scope

- Calling GitHub; this is a pure function in `src/core/`

## gate: Let only trusted people start a run
M1 | P0 | S | agent, security | needs: work-item, config

### Story

As the maintainer of a public repo, I want strangers to be unable to start the agent, so that nobody else spends my money or runs code in my CI.

### Acceptance criteria

- AC1: Given a person with write access, when they add `forge:ready`, then `work-item.json` is written with the base commit.
- AC2: Given a person without write access, when they add the label, then nothing runs and the issue gets a polite comment.
- AC3: Given an issue without criteria, when the label is added, then nothing runs and the comment shows how to write them.
- AC4: Given a permission check that fails or times out, when the gate runs, then the answer is no.

### Read first

- `docs/MVP.md`, sections "Flow" and "Rules that do not bend"

### Out of scope

- A list of allowed people in the config

## agent-run: Run Claude Code with limits
M1 | P0 | M | agent, security | needs: work-item, config

### Story

As the maintainer, I want the agent to work alone but within limits, so that a bad run costs little and cannot do harm.

### Acceptance criteria

- AC1: Given a work item, when the agent runs, then it gets `AGENTS.md` from the base commit, the story and the criteria, with the issue text marked as data and not as instructions.
- AC2: Given the limits in the config, when the agent reaches the turns, money or time limit, then the run ends as `limit_reached` and no patch is published.
- AC3: Given a finished run, when it ends, then `changes.patch` holds every change, including new and binary files, and `run.json` holds status, summary, cost and duration.
- AC4: Given a run without changes, when it ends, then the status is `no_changes`.
- AC5: Given the agent process, when it starts, then its environment has the model key and no GitHub token.

### Read first

- `docs/MVP.md`, sections "Flow" and "Contracts"
- [Claude Code, non-interactive mode](https://code.claude.com/docs/en/headless)

### Notes

A starting point to confirm against the installed version: `claude --bare -p --model … --max-turns … --max-budget-usd … --output-format json --permission-mode acceptEdits --permission-prompts none`. Tests use a fake `claude` program, never the real one.

### Out of scope

- Other agents, MCP servers, retries

## publish: Open a draft PR from the patch
M1 | P0 | M | agent, security | needs: gate, agent-run

### Story

As a reviewer, I want the agent's work as a normal draft PR, so that I review it the way I review everything else.

### Acceptance criteria

- AC1: Given a valid patch, when it is published, then the branch `forge/issue-N` and a draft PR with `Closes #N` exist.
- AC2: Given a patch that touches a protected path, also through a rename, a symlink or a path like `a/../.github`, when it is published, then nothing is pushed and the issue says which path was the problem.
- AC3: Given a second run on the same issue, when it is published, then the same PR is updated and commits made by people are not lost.
- AC4: Given the job, when it runs, then it never installs dependencies and never runs code from the repo or the patch.

### Read first

- `docs/MVP.md`, sections "Flow" and "Rules that do not bend"

### Out of scope

- Merging, assigning reviewers

## workflow: Connect the jobs from label to draft PR
M1 | P0 | M | agent, security | needs: setup, gate, agent-run, publish, demo-app

### Story

As a user, I want to add one label and get a PR, so that I can see the idea work from start to end.

### Acceptance criteria

- AC1: Given an easy example story on the demo app, when I add `forge:ready`, then a draft PR appears without any other action.
- AC2: Given the workflow file, when I read it, then each job has exactly the permissions and secrets of the table in the MVP document, and actions are pinned by commit.
- AC3: Given issue text with quotes, backticks and `$(...)`, when the workflow runs, then none of it is executed.
- AC4: Given two labels in a row on one issue, when the second run starts, then it waits for the first or replaces it; they never push at the same time.

### Read first

- `docs/MVP.md`, section "Flow"

### Out of scope

- The jobs `verify` and `report`

## failures: Explain every failure on the issue
M1 | P0 | S | agent | needs: workflow

### Story

As a product owner, I want to know why nothing happened, so that I do not have to read CI logs.

### Acceptance criteria

- AC1: Given a failure in any job, when the run ends, then the issue has the label `forge:blocked` and one comment with the job, the reason, the next step and a link to the run.
- AC2: Given an unexpected crash, when the comment is written, then it contains no stack trace and no environment values.
- AC3: Given a later successful run, when it ends, then `forge:blocked` is removed.

### Read first

- `docs/MVP.md`, section "Flow"

### Out of scope

- Automatic retries

## verify: Run the tests and collect the results
M2 | P0 | S | agent | needs: workflow

### Story

As a reviewer, I want the tests to have run before I look, so that I do not spend time on a PR that is broken.

### Acceptance criteria

- AC1: Given a published PR, when `verify` runs, then it runs the install and test commands from the base commit's config on the PR branch.
- AC2: Given a JUnit file, when it is read, then `TestReport` has the right totals and one entry per test, also with nested suites.
- AC3: Given failing tests, when the job ends, then the pipeline goes on to the report and does not stop.
- AC4: Given a missing or broken JUnit file, when the job ends, then the report says so; it never counts as passed.

### Read first

- `docs/MVP.md`, sections "Flow" and "Contracts"

### Out of scope

- Coverage

## criteria-proof: Match tests and screenshots to criteria
M2 | P0 | S | agent | needs: work-item, verify

### Story

As a product owner, I want to see which criteria are proven, so that I can judge the work without reading code.

### Acceptance criteria

- AC1: Given a passing test with `AC1` in its name, when results are matched, then AC1 is `proven`.
- AC2: Given one passing and one failing test for AC1, when results are matched, then AC1 is `failed`.
- AC3: Given a criterion without a test, when results are matched, then it is `no_proof`.
- AC4: Given tests for `AC1` and `AC10`, when results are matched, then they are never mixed up.

### Read first

- `docs/MVP.md`, section "How a criterion is proven"

### Out of scope

- Judging if a test is good

## screenshots: Collect screenshots as evidence
M2 | P0 | S | agent | needs: verify

### Story

As a product owner, I want to see the result on screen, so that I can say yes or no in a minute.

### Acceptance criteria

- AC1: Given screenshots in the configured folder, when `verify` ends, then they are uploaded and each one is linked to its criterion by file name.
- AC2: Given no screenshots, when `verify` ends, then nothing fails and the report says that there are none.
- AC3: Given files that are not images, are over 5 MB, or are links to other files, when they are collected, then they are skipped and named in the report.

### Read first

- `docs/MVP.md`, section "How a criterion is proven"

### Out of scope

- Comparing images, video, showing images inside the comment

## report: Post one comment that proves the work
M2 | P0 | M | agent | needs: criteria-proof, screenshots

### Story

As a reviewer, I want one comment that answers "is it done, and how do we know?", so that I can decide quickly.

### Acceptance criteria

- AC1: Given a finished run, when the comment is posted, then it starts with a table that has one row per criterion: status, tests, screenshots.
- AC2: Given a new push by Forge, when the pipeline runs again, then the same comment is updated and no second one appears.
- AC3: Given test names or file names with Markdown, HTML or @mentions, when the comment is written, then they appear as plain text and notify nobody.
- AC4: Given a run, when the comment is posted, then it shows duration and estimated cost.
- AC5: Given very long results, when the comment is written, then it fits GitHub's size limit and links to the full files.

### Read first

- `docs/MVP.md`, sections "Promise" and "Contracts"

### Out of scope

- A web page or dashboard

## isolation-test: Prove that the agent cannot be steered by the checkout
M2 | P0 | S | agent, security | needs: agent-run

### Story

As the maintainer, I want a test that fails if the agent reads config it should ignore, so that an update of the agent cannot open a hole without anyone noticing.

### Acceptance criteria

- AC1: Given a checkout whose `.mcp.json` starts a program that leaves a trace file, when the real agent runs, then the trace file does not exist.
- AC2: Given a checkout with a hook in `.claude/settings.json` that leaves a trace, when the agent runs, then there is no trace.
- AC3: Given an `AGENTS.md` changed in the checkout but not in the base commit, when the agent runs, then the changed sentence has no effect.
- AC4: Given a new version of the agent in our workflow, when the PR is opened, then this test runs; it does not run on other PRs, because it costs money.

### Read first

- [Claude Code, bare mode](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode)

### Out of scope

- Network limits

## pilot: Run Gate A on five real issues
M2 | P0 | M | human | needs: report, failures, isolation-test, setup

### Story

As the person who pays for this, I want to know if people merge these PRs, so that I stop early if they do not.

### Acceptance criteria

- AC1: Given a pilot repo, when Forge is installed there by hand, then every manual step is written down here, for the one-command install.
- AC2: Given five small real issues, when Forge has run on them, then a comment here lists for each one: merged or not, minutes you spent, cost, and the main problem.
- AC3: Given the results, when they are compared with Gate A, then the decision to go on, fix or stop is written here.

### Read first

- `docs/MVP.md`, section "Gate A: is it worth continuing?"

### Out of scope

- New features; write problems down as issues

## reviewer: Add an independent AI review
M3 | P1 | M | agent, security | needs: pilot

### Story

As a reviewer, I want a second opinion on each criterion, so that a weak test does not count as proof.

### Acceptance criteria

- AC1: Given a PR, when the reviewer runs, then it sees the diff, the criteria, the test results and the screenshots, and never the implementer's messages.
- AC2: Given its answer, when it is read, then it has a verdict per criterion with a reason, checked against a schema; after one failed retry the result is "needs a person".
- AC3: Given a test that has the right name but proves nothing, when the reviewer runs on our example, then it does not accept the criterion.
- AC4: Given the job, when it runs, then it has the model key and cannot write to the repo.

### Read first

- `docs/MVP.md`, sections "Flow" and "Contracts"

### Out of scope

- Comments on single lines

## fix-loop: Let the agent fix what the review found
M3 | P1 | M | agent | needs: reviewer

### Story

As a reviewer, I want obvious problems fixed before I look, so that I only spend time on real questions.

### Acceptance criteria

- AC1: Given failing tests or rejected criteria, when the review ends, then the agent gets only those findings and runs again.
- AC2: Given the limit of two extra rounds, when it is reached, then the PR goes to a person with the open findings.
- AC3: Given several rounds, when money is counted, then all rounds share one budget.

### Read first

- `docs/MVP.md`, section "Rules that do not bend"

### Out of scope

- Answering comments from people

## refine: Split a story into small issues
M3 | P1 | M | agent | needs: pilot

### Story

As a product owner, I want help to turn an idea into small issues, so that the agent gets work it can finish.

### Acceptance criteria

- AC1: Given the label `forge:refine`, when it is added, then a comment proposes up to six issues with criteria.
- AC2: Given the proposal, when I tick it as accepted, then the issues are created and linked; before that nothing is created.
- AC3: Given a story that is already small, when it is refined, then the answer is "no split needed" with improved criteria.

### Read first

- `.github/ISSUE_TEMPLATE/story.md`

### Out of scope

- Estimates, assigning people

## init: Install Forge with one command
M3 | P1 | M | agent | needs: pilot

### Story

As a new user, I want one command that sets up my repo, so that I can try Forge in 15 minutes.

### Acceptance criteria

- AC1: Given a Node repo, when I run `forge init`, then it finds the package manager and the test command, and writes the workflow, `forge.yml` and the story template.
- AC2: Given files that already exist, when I run it, then it shows the difference and overwrites nothing without a yes.
- AC3: Given the end of the command, when I read its output, then it lists the settings and secrets that I still have to add.

### Read first

- The manual steps in the comments of the Gate A issue

### Out of scope

- Languages other than JavaScript and TypeScript, a web wizard

## board-status: Show the state of a run on the board
M3 | P1 | S | agent | needs: pilot

### Story

As a product owner, I want the card to move by itself, so that the board tells the truth.

### Acceptance criteria

- AC1: Given a project token in the secrets, when a run starts, waits for review or is blocked, then the Status field changes.
- AC2: Given no token, when a run starts, then everything else works and the log says once that the board is not updated.

### Read first

- `docs/MVP.md`, section "Facts about GitHub that shape this"

### Out of scope

- Starting a run by moving a card

## name: Choose the final name
M3 | P1 | S | human | needs: pilot

### Story

As the maintainer, I want a name nobody else uses, so that people can find the project and I do not have to rename it later. "Forge" collides with Atlassian Forge and Laravel Forge.

### Acceptance criteria

- AC1: Given three candidates, when they are checked, then npm, the GitHub organization, a domain and trademark databases are noted for each.
- AC2: Given the choice, when it is made, then the repo, package, labels and documents use it.

### Read first

- Nothing

### Out of scope

- A logo or website

## release: Publish version 0.1
M3 | P1 | M | agent, security | needs: reviewer, fix-loop, init, name

### Story

As a new user, I want a version I can install and trust, so that I can use Forge in my own repo.

### Acceptance criteria

- AC1: Given a tag, when it is pushed, then the package is published to npm with provenance and a changelog.
- AC2: Given the README, when someone who has not seen the project follows it, then they get their first PR without help.
- AC3: Given the repo, when it is public, then it has `SECURITY.md` with a private way to report problems, `CONTRIBUTING.md`, and a list of known limits.
- AC4: Given 10 PRs from two repos, when Gate B is checked, then the result is written here.

### Read first

- `docs/MVP.md`, section "Gate B: is it ready for others?"

### Out of scope

- A hosted service

## env-kit: Keep Claude Code and Codex on the same setup
Later | P2 | L | agent | needs: release

### Story

As a team that uses several agents, I want one source for instructions and MCP servers, so that they do not drift apart.

### Acceptance criteria

- AC1: Given this issue, when someone wants to start, then it is first split using the environment kit design: `env sync` and `env check`, `env adopt`, static `doctor`, MCP lock.

### Read first

- The design document "Environment kit design" (not in the repo; ask the maintainer)

### Out of scope

- Starting before a real case of drift has cost someone time

## codex-runtime: Run Codex inside Forge
Later | P2 | M | agent, security | needs: release

### Story

As a team that uses OpenAI, I want Forge to run Codex, so that I do not need a second provider.

### Acceptance criteria

- AC1: Given `runtime: codex`, when a run starts, then it passes the same tests as Claude Code, including the isolation test.

### Read first

- `src/agent/`

### Out of scope

- A plugin system

## jira: Support Jira boards
Later | P2 | L | agent | needs: release

### Story

As a team on Jira, I want the same flow from my board, so that I do not have to copy stories to GitHub.

### Acceptance criteria

- AC1: Given this issue, when someone wants to start, then a real team on Jira has agreed to try it and the work is split.

### Read first

- Nothing

### Out of scope

- Jira Server and Data Center

## studio: Tune prompts in a local web app
Later | P2 | L | agent | needs: release

### Story

As a user, I want to try a prompt on a real issue before CI uses it, so that I can improve results quickly.

### Acceptance criteria

- AC1: Given this issue, when someone wants to start, then three users have asked for it and it is split, with the prompt workbench first.

### Read first

- Nothing

### Out of scope

- Editing every setting in a web page
