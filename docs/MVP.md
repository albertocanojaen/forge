# MVP specification

## Promise

> Add the label `forge:ready` to an issue that has acceptance criteria. Get a draft PR, and one comment that shows for each criterion the test and the screenshot that prove it.

The MVP exists to answer one question: **do people merge these PRs?** Anything that does not help answer it waits.

## Scope

| In the MVP | Not in the MVP | Why it waits |
| --- | --- | --- |
| Trigger by label on a GitHub issue | Trigger by moving a card on the board | Board events do not start GitHub Actions; they need a GitHub App and a server to receive them |
| Claude Code as the agent in CI | Aider and others in CI | One agent is enough to answer the question |
| Tests, screenshots, one PR comment | Visual diffs, video, thumbnails in the comment | Links to the files are enough to judge a PR |
| Config file with defaults | Setup wizard, Forge Studio | The first users are you and the pilot repo |
| Hand-written `AGENTS.md` and `CLAUDE.md` | `forge env sync`, `forge doctor`, MCP management | Two short files do not drift enough to need a tool |
| GitHub | Jira, GitLab, Linear | Same question, more adapters |

The AI reviewer, the fix loop and splitting stories come right after Gate A, in M3.

### Version 0.1

The maintainer added these to version 0.1. The table above is about the MVP.

| Part | How | Waits for Gate A |
| --- | --- | --- |
| Use in other repos | A small workflow that calls Forge at a fixed version, `forge init`, a trial package | No, Gate A runs with it |
| More agents | GitHub Copilot, OpenCode, then Codex, chosen in `forge.yml` | No |
| Local page | `forge ui`: a Hono server on `127.0.0.1` and a React page that is built before publishing | No |
| Messages to the agent | On the page of a story, a person says what should change. Forge adds it to the story in the issue as a quote, because a run reads only that, and starts a new run. The agent goes on from its last work on the open PR, without the commits of people, which `publish` keeps. When that work does not fit the base any more, it starts over. To start over on purpose, close the PR first. A run that works cannot get a message | No |
| Plan to issues | A person makes `forge-plan.yaml` with their own agent, in the page or elsewhere; the local page checks it and creates the issues that the person chose | No |
| New project | From the plan, the local page creates a repo from a template and its parts, with passing tests, the decisions about the architecture, and the issues. It can have several repos, and a person can add own templates | No |
| Restrictions | Agreed when the project is created, kept in `forge.yml`, and checked in every change | No |
| Develop and main | Squash into `develop`, a merge commit into `main` and back. A check names the right button, and the local page uses it | No |
| Plans one after the other | Each repo has several plans. A plan can be a sprint, which is a milestone on GitHub | No |
| The process | `docs/PROCESS.md` in each new project, and the same text for the agent that makes the plan | No |
| A server | One script prepares a VPS for staging and production, with Docker, Postgres and backups | No |
| MCP servers | A template offers them, a plan chooses, and people get them in Claude Code, Codex and OpenCode. A run in CI uses none | No |
| Own templates | A template can extend another one, and add files, parts, restrictions and MCP servers. A person writes it with their own agent on the local page | No |
| Daemon for WSL2 | A systemd user service, and a Windows task that keeps WSL open | No |
| Spec-driven flow | Goal → spec → plan → stories; a person merges the spec | No |
| Work through the backlog | The daemon starts the next story within limits for money, open PRs and failures. It is off until a person switches it on for a repo | No |

The last one makes many runs without a person, so leave it off until Gate A shows that people merge the PRs. The agent that works on a story always runs in CI, never in the daemon.

There is one exception to "in CI": on the local page, a person can talk to their own agent to make a plan. It starts only when that person asks for it, with their own login and its own questions for permission, in a folder with only the plan. Forge gives it no token, and creates issues from its plan only after the person has read them. It ends with `forge ui`.

## Flow

One workflow with seven jobs, one of them only for new packages and the format, and an eighth that a repo can turn on. Each job is one CLI command, and passes a JSON file or a patch to the next one as a workflow artifact.

| Job | Does | Token permissions | Secrets |
| --- | --- | --- | --- |
| `gate` | Checks who added the label, reads the issue, fixes the base commit, checks the open PRs of the issue and what it waits for, writes `work-item.json`, and the earlier work as a patch when a person sent a message about it | Read contents and pull requests, write issues | The project token, only in its last step |
| `implement` | Runs the agent on a clean checkout, writes `changes.patch` and `run.json` | Read contents | Only the key of the chosen agent |
| `packages` | Only when the agent changed which packages the repo uses, or with `app.format`. Puts in the newest versions, updates the lockfile and formats the files of the agent, writes a new `changes.patch`. It can run code of the repo. When it fails, the patch of the agent goes on and `verify` says why the install fails | Read contents | None |
| `publish` | Checks the patch, pushes `forge/issue-N`, opens a draft PR | Write contents and pull requests | None |
| `verify` | Installs, runs the tests, takes screenshots | Read contents | None |
| `review` | Only when `review` is on. A second agent judges each criterion from the changes, the tests and the screenshots, writes `review.json` | Read contents | Only the key of the chosen agent |
| `judge` | Reads what is still open and what it cost, and says if the agent works on it once more, writes `round.json` | Read contents | None |
| `report` | Combines the files into one PR comment | Write pull requests and issues | The project token, only in the step after the comment |

The jobs are in `.github/workflows/forge.yml`, which every repo calls from a small workflow, this one from `forge-ready.yml`. The caller gives the sum of these permissions and the key of its agent, and each job takes only its part. A job `build` with read access and no secret comes first: it packs Forge from the commit of the Forge repo that the caller names.

The split is the main safety measure. The job that runs the agent cannot write to the repo, and the jobs that can write never run code that the agent produced.

Any failure stops the run, adds the label `forge:blocked` and leaves a comment that says which job failed, why, and what to do.

### Verify a commit without an agent

`verify.yml` is a second workflow. A person, or `forge local publish`, starts it for the newest commit of an open pull request of Forge. It has no secret at all, and `forge.yml` does not know about it.

| Job | Does | Token permissions | Secrets |
| --- | --- | --- | --- |
| `admit` | Checks who asked, that the workflow comes from the default branch, and that the commit is the newest one of the open pull request of a story in this repo. Takes the criteria from the issue and the base commit from the base branch | Read contents, issues and pull requests | None |
| `verify` | The same steps as in the table above | Read contents | None |
| `conclude` | Writes the proof on the pull request. Fails when a test or check failed, or when the pull request has a newer commit, so the result of the run says the same | Write pull requests and issues | None |

### Facts about GitHub that shape this

- A PR opened with the built-in `GITHUB_TOKEN` starts the repo's normal CI only after a person approves the run. Forge therefore runs the tests in its own `verify` job.
- `GITHUB_TOKEN` cannot read or change Projects. Updating the board needs a separate token, `FORGE_PROJECT_TOKEN`, so it is optional. A step on its own moves the card to "In Progress", "In Review" or "Blocked", and an error there never stops the run.
- The repo setting "Allow GitHub Actions to create and approve pull requests" must be on.

## Contracts

These types are the interface between jobs. Define them with Zod in `src/core/`.

```ts
type WorkItem = {
  issue: number;
  title: string;
  story: string;
  criteria: { id: string; text: string }[];   // id is "AC1", "AC2", …
  readFirst: string;                           // "" when the issue has no such section
  outOfScope: string;                          // "" when the issue has no such section
  baseSha: string;                             // the commit that every job works from
  kind?: string;                                  // such as "bug", from the labels and the title
  setup?: { agent; later_rounds?; by: "forgedev" | "person" | "trial" | "automatic" };  // chosen for this run, never from the issue
  decision?: string;                           // what ForgeDev chose by itself and why, for the proof
};

type AgentRun = {
  status: "ok" | "no_changes" | "limit_reached" | "failed" | "asked";
  summary: string;
  costUsd: number | null;                      // an estimate reported by the agent; null when it reports none
  durationMs: number;
  used?: Used;                                 // missing when the agent did not start
};

// Who did the work. `null` always means that nobody knows, and never 0.
type Used = {
  runtime: "claude-code" | "copilot" | "opencode" | "codex";
  model: string | null;                        // as `forge.yml` names it, such as "auto"
  effort: string | null;                       // null when `forge.yml` has none
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
};

type TestReport = {
  passed: number;
  failed: number;
  skipped: number;
  tests: { name: string; status: "passed" | "failed" | "skipped"; criteria: string[] }[];
};

// What `verify` leaves: a report, or a code that says why there is none. The second never counts as passed.
type TestResults = ({ report: TestReport } | { problem: string }) & {
  checks?: { command: string; status: "passed" | "failed" | "unfinished"; message?: string }[];
};

// Also from `verify`. The files in `saved` are in the artifact `screenshots`.
type Screenshots = {
  saved: string[];                             // empty when there are none
  skipped: { file: string; reason: string }[];
  complete: boolean;                           // false when Forge could not look at all files
};

type CriterionResult = {
  id: string;
  text: string;
  status: "proven" | "failed" | "no_proof";
  tests: string[];
  screenshots: string[];
};
```

### How a criterion is proven

- The issue lists criteria as `- AC1: Given …, when …, then …`.
- A test proves a criterion when its name contains the id, for example `AC1 shows the total`.
- A screenshot belongs to a criterion when its file name starts with the id: `AC1-cart.png`.
- Only PNG, JPEG, GIF and WebP files of up to 5 MB that the tests wrote in this run count, at most 50 files and 50 MB. Others are skipped and named with the reason.
- `proven` needs at least one passing test and no failing test with that id. Without a test the result is `no_proof`, never `proven`.
- When Node itself crashes in the test command, which is [rare and not a mistake of the tests](https://github.com/nodejs/node/issues/67556), the command runs once more. After a second crash there are no results, and the agent does not work on it again for that.
- This shows that a test exists and passes, not that the test is a good one. A person checks that, and with `review: true` a second agent too.

### What a run costs

- The cost is what the agent reports, at list prices. It is not the bill: a discount or a new price can make a difference.
- "about" is the whole cost. "at least" means that the agent was stopped in an answer, so it used more than it could say. "unknown" means that it said nothing, or guessed the price of a model that it does not know.
- `max_usd` can be passed by one answer, because Claude Code checks it after each one. The cost that Forge shows and counts has that answer in it.
- Each comment of Forge about a run ends with a line that people do not see, with the amounts without rounding. The proof also shows the sum of all runs of the story. An attempt counts once, also after "Re-run failed jobs".
- The hidden line before it, `forge:runs`, has one entry for each run of an agent: the round, the agent, the model, the tokens, the cost, how it ended and how many criteria the tests proved. It has no text of the story or of the agent. Everybody who can read the comment can read it. `src/core/run-record.ts` has the format.
- Only Claude Code gives tokens. For the others they are unknown. The comment keeps the newest 60 entries, or 10 when the proof is very long.

The proof ends with the last words of the agent, for people. Nobody checked them, and the reviewer never gets them.

### Questions before the code

A test can prove a criterion that says the wrong thing. So the agent compares the criteria with each other, with the story and with the code before it changes a file.

- It stops when two of them cannot both be true, or when one can be read in two ways that a person would notice and nothing in the issue or the repo decides it. It asks at most 5 questions, with the ids of the criteria and possible answers. For all else it makes the simplest choice and names it.
- It is the same run and not another agent, so a clear story costs nothing more. A run with questions costs what the agent used until then, and has no patch and no pull request.
- The issue gets the questions and the label `forge:blocked`. On the page of the story, a person corrects the criteria that they are about, adds a message, and starts again. The criteria must be right themselves, because the tests and the reviewer only look at them.
- It asks only when there is no earlier work: not in a later round, and not after a message about an open pull request.
- In `forge:runs` such a run has the status `asked`. It does not count for or against the setup, in ForgeDev and in the rounds of Insights.
- With `questions: false` the agent never stops for this. Forge cannot see if the agent missed a contradiction, so read the criteria yourself too.

### The review

With `review: true` in `forge.yml`, a second run of the same agent says for each criterion if it accepts it, and why.

- It gets the changes, the criteria, the test results and the screenshots, and never what the first agent said. It can only read those files.
- It can have its own model and effort, because reading a change costs less than writing it: `review: { model: claude-haiku-5-5, effort: medium }`. What is not there comes from `agent`. It is always the same agent with the same key.
- It has two tries with half of the limits of `agent` each, so a review costs at most as much as the work, whatever its model is. After that the proof says "needs a person".
- It does not change the status that the tests give, and it does not stop the run. Its answer is in the column "Review" of the proof.

### More rounds

When tests fail or the reviewer does not accept a criterion, the agent works on the story again, up to two more times.

- It starts from its own earlier changes, and gets the story and only what is still open: the tests that failed with the first 1,000 characters of what they said, up to 6,000 characters of each command that failed, and what the reviewer did not accept.
- All rounds share one budget: `max_usd` or `max_credits`, or twice that with a review. The first round has the same limits as a run without more rounds, so a story cannot cost more than before.
- With `later_rounds: { model: claude-opus-5-6, effort: high }` the first round can be a cheap one, and only what it did not solve goes to the stronger model. The reviewer stays the same. Such a round starts only when at least as much money is left as the round before it cost. Otherwise the proof says so.
- There is no further round when the cost of one is not known completely, when less than a tenth of the budget is left, or when there are no test results. Copilot needs at least 30 credits for a round, or 120 with a review, which can have two tries. The limits of OpenCode and Codex are not money, so they get one round.
- The jobs of a later round are `implement2`, `publish2` and so on, with the same steps, permissions and keys. When one stops before it pushes, the proof is about the round before it and says so.
- After the last round the proof lists what is still open, and a person decides.

## Configuration

`forge.yml` is optional. These are the defaults:

```yaml
version: 1
agent:
  runtime: claude-code
  model: claude-sonnet-5-6
  max_turns: 60
  max_usd: 5
  timeout_minutes: 30
app:
  install: pnpm install --frozen-lockfile
  test: pnpm test
  checks: []                      # commands that must go well too, such as [pnpm lint, pnpm build]
  # format: pnpm run format       # formats what the agent changed, without the agent
  junit: reports/junit.xml
  screenshots: evidence/          # tests save files here; empty is allowed
guardrails:
  protected_paths: []             # added to the built-in list
questions: true                   # the agent may stop before it writes code and ask about unclear criteria
brief: false                      # true: the agent first gets a list of the files that fit the story
review: false                     # true, or a model and effort: a second agent judges each criterion; costs money too
# later_rounds: { model: …, effort: … }   # a stronger setup for the rounds after the first one
# other_agents: [{ runtime: codex }]      # what a person can choose for a story instead of `agent`
# forgedev:
#   choice: me        # or automatic: ForgeDev takes the setup when no person did
#   trials: false     # true: at most 1 of 10 safe stories starts cheaper, so that ForgeDev learns
restrictions: []                  # what always holds; see "Restrictions"
```

`agent.effort` says how much Claude Code thinks: `low`, `medium`, `high`, `xhigh` or `max`. It changes the cost more than most settings. Without it, Claude Code uses what it has for the model. The other agents do not have it.

With `brief: true`, Forge gives the agent a list of files before the first round, so that it searches less. Forge makes it without a model and runs no code of the repo: it compares the words of the story with the names and the text of each code file, and adds what a file exports, its test and what imports it. The files that the story names come first, and at most two examples of similar work come last. The list has up to 10 files and 6,000 characters, only from the base commit and never from a file such as `.env`. The prompt marks it as data. When Forge cannot make it, the run goes on without it, and the record of the run says so. On 48 finished stories of Forge itself, the list had a little under half of the files that a story really changed, and at least one of them in about 5 of 6 stories. It is off by default until a comparison shows that it saves money.

When the repo has `design/tokens.css`, a story with a screen also gets the names and values of it and the first 5,000 characters of `design/DESIGN.md`, always from the base commit. Forge knows such a story by its words, such as "page" or "button". In each run with a design, the proof names the colors and fonts in the changed screens that the design does not have. That fails nothing.

`forge local compare FILE` runs stories with and without the list, in workers on this computer, and shows for both sides the proven criteria, the cost and the tokens. It first says the largest cost, and starts nothing without a yes. Run it in a clone of the repo. The two sides differ only in `brief`, and take turns. The file names the stories:

```yaml
times: 3                    # on each side
agent: { max_usd: 0.5 }     # instead of `agent` in forge.yml, on both sides; you can leave it out
stories:
  - commit: 1f2e3d4c        # what the agent starts from
    file: stories/total.md  # "# Title", and then the text of the issue
    needs: [src/cart.ts]    # files that the story needs; the result shows those that the list does not name
```

In a repo with a harness (`.forge/harness.yml`), the agent then also gets the rules of it that fit the story: the ones for all files, the skill to build or to fix, and the ones for packages when a file in the list fits their pattern. They come from the base commit and have up to 8,000 characters. Whole rules that do not fit are left out, and the record of the run names them. What Forge says about how to work counts more than a rule. An agent of a run reads no other part of the harness, so the levels and the MCP servers are only for people.

`other_agents` lists agents that a person can choose for one story on the page, each with the settings that it would have under `agent`. Each one is there once, and needs its own secret. A story without a choice starts with `agent`. The gate starts nothing with an agent that is not in the file, or above the limits there. The review then has the agent of that run, because the job gets only one key. On the page, a person can also let ForgeDev choose one of them. A run on this computer uses `agent` when it can run there, and otherwise Claude Code when it is in the list; the page and `forge local` show it before the start.

To use GitHub Copilot, set the runtime. It has its own limits, and the ones of Claude Code are an error:

```yaml
agent:
  runtime: copilot                # needs the secret COPILOT_GITHUB_TOKEN
  model: auto
  max_credits: 500                # AI credits of GitHub, at least 30
  timeout_minutes: 30
```

- Copilot has no limit on turns or in dollars. `max_credits` is a soft limit: one answer can go over it, and from 90% on Copilot stops working, so Forge does not use the changes.
- Copilot reports credits. GitHub documents that 1 credit is $0.01, so the proof shows dollars, also for credits that your plan includes.

OpenCode works with many providers. `model` has the name of the provider first:

```yaml
agent:
  runtime: opencode               # needs the secret OPENCODE_API_KEY, the key of this provider
  model: anthropic/claude-sonnet-5-6
  max_steps: 60                   # one step is one answer of the model
  timeout_minutes: 30
```

- OpenCode has no limit in dollars, so set one at the provider. For a model without a known price, the proof says that the cost is unknown.
- It gets only the tools to read, search and edit files. The settings, plugins, agents, skills and MCP servers of the repo are off.
- It has no switch for the `AGENTS.md` files in subfolders. Forge takes them out of the checkout for the run and puts them back after it, so OpenCode cannot follow or change them.

Codex needs a key of the API of OpenAI. A repo that has Forge already also has to pass on `OPENAI_API_KEY` in its own workflow, as in the README:

```yaml
agent:
  runtime: codex                  # needs the secret OPENAI_API_KEY
  model: gpt-6.2-sol
  max_tokens: 500000              # input that is not from the cache, and output
  timeout_minutes: 30
```

- Codex has no limit in dollars and says no price, so the proof says that the cost is unknown. `max_tokens` uses the setting `rollout_budget` of Codex, which OpenAI calls "under development". The last answer can go over it. Set a limit at OpenAI too.
- It has no shell. It reads with the tools of Forge in `src/agent/file-tools.ts`, which know only the checkout, and changes files with its own `apply_patch` in its sandbox.
- The newer models call these tools from small JavaScript programs. They run inside Codex, without files, network, modules or programs of the machine.
- The settings, skills, hooks, MCP servers and `AGENTS.md` files of the repo are off. It gets the `AGENTS.md` of the base commit from Forge.

### Another base branch

Without this, a run works from the default branch. To work from another one, and to send the PR there, name it in the `forge.yml` of the default branch:

```yaml
base_branch: staging
```

The gate looks up the newest commit of that branch once. All jobs use that commit, also when the branch moves during the run.

| What | Which version wins |
| --- | --- |
| The workflow, the version of Forge and `base_branch` | The default branch, at the commit of the event |
| All other settings in `forge.yml`, also limits and protected paths | The fixed commit of the base branch |
| `AGENTS.md`, the code that the agent starts from, and the parent of its commit | The fixed commit of the base branch |
| The tests that run | The commit that Forge pushed, with the commands of the fixed commit |

- A `base_branch` in the file of the base branch does nothing, and neither does a branch that an issue or the agent names.
- The base branch needs its own `forge.yml`, or the run stops. The defaults would drop your limits and protected paths without a word.
- GitHub closes an issue only from a PR to the default branch. The PR says so; close the issue by hand.
- When the issue already has an open PR to another branch, or more than one open PR, the run stops before the agent and changes nothing.
- When the base branch is deleted during the run, `publish` pushes nothing.

Someone who can push to the base branch but not to the default one cannot change the workflow, the version of Forge or where the PR goes. They can change the limits, commands and instructions of a run. With write access to the repo that is no gain: they can already push a branch with a workflow of their own that reads the same key. It is a gain for an app that may push code but no workflows, or when a rule keeps people from pushing to `.github/`. In those cases protect the base branch like the default one.

### Protected paths

`app.format` is the command that formats the project, such as `biome check --write`. In CI, Forge installs the project and runs it after the agent, before the pull request and the tests, so no model is paid for that. It takes only the files that the agent changed. Many formatters end with an error when something is left that they cannot correct, so what they wrote still counts. When the install fails, or the command does not end in 2 minutes, the work of the agent goes on as it was. It takes a minute or two of GitHub Actions for each round. A local run does not do this yet.

`app.checks` has up to 10 commands that must go well too, such as the lint, type check and build of your CI. They run after the tests, in what is left of the 30 minutes of the tests. When one fails, the next round gets its output from the first error on, and the proof names it. The status of a criterion stays about its tests. Name only commands that go well without the change and need no secret: Forge does not know if one failed before, and the agent would be paid to solve it.

When each package of a repo writes its own JUnit file, `junit` can be a list or a pattern, such as `"{apps,packages}/*/junit.xml"`. All files count as one report, and if one of them cannot be used, nothing is proven. Listing the path of each file is the safest: a missing one that is on the list is always noticed, so add each new package to it. With a `*`, Forge cannot notice a missing file while the test command succeeds, or a folder that is missing before the tests start. When the command fails, nothing is proven unless every folder found for the `*` has its file, and a pattern that finds no folder proves nothing either. Use one test command in each package, or a file for each command: a second one writes over the file of the first and can hide a failure. A `*` in the file name proves nothing after a failure. A `*` stands for one name, but not for a hidden one or `node_modules`. Give the tests a full run without a cache, because old files are removed first.

The built-in protected paths cannot be turned off: `.github/**`, `AGENTS.md`, `CLAUDE.md`, `.claude/**`, `.codex/**`, `.mcp.json`, `.opencode/**`, `opencode.json`, `opencode.jsonc`, `.vscode/mcp.json`, `.forge/**`, `forge.yml`.

### Plans and sprints

- Each repo has a list of plans, and so have the projects without a repo. A new plan leaves the others as they are. An open one can go on at any time, also with another agent.
- The plans are in `~/.local/share/forge/plans/OWNER/NAME` (the first one) and `~/.local/share/forge/plans-more/OWNER/NAME/NUMBER`, only on this computer.
- Before an agent starts, Forge writes `forge-context.md` in the folder of the plan: the architecture, the restrictions, the instructions of the repo, and the newest stories with their state. Issues of people without write access are left out, because anybody can write in a public repo.
- `spec` in a plan has a name, the parts of the goal, decisions and open questions. The page opens a draft PR that adds them with the brief as `specs/NAME.md` to the branch where the work happens. Until a person merges it, Forge creates no story of that plan. The file in the repo counts, not the plan: each story links to one of its parts, and the page lists the parts that no story and no issue covers. Work without `spec` needs no such PR.
- "Refine" on an issue of the backlog makes a plan for only that issue and starts the agent of the person, with the text of the issue in `forge-issue.md`, marked as untrusted. Up to six stories become issues that say "Part of" the first one. One story can take the place of the old text, after the person saw the difference and only if nobody changed the issue since.
- `sprint` in a plan has a name and a goal. Its issues go in a GitHub milestone with that name, and the list shows how many are done.

### Work through the backlog

Before a story starts, the backlog shows the setup that ForgeDev suggests, with one reason and the largest cost, next to the one of `forge.yml`. ForgeDev uses fixed rules and no model. After 10 finished stories of a kind with the cheaper setup and 10 with the one of `forge.yml`, in the last 90 days and in the repos of the group, it compares them: the cheaper one wins when it solved as many in the first round for less. When the last 3 with the cheaper setup all needed another round, it goes back. A sensitive story never gets the cheapest model. `forge replay OWNER/REPO` replays the finished stories without a run. It uses only what was known when each one started, and counts a cost only where the choice is what really ran. When nothing says what kind of work the story is, the page asks and puts a label on the issue. A person can take the suggestion, the setup of `forge.yml`, or another model with the same limits.

With `other_agents`, the suggestion can also be another agent whose key is on GitHub. Work on payments, access, migrations or protected paths, and work of an unknown kind, stays with the default agent. After 10 finished stories of a kind with the cheap setup of each, ForgeDev takes an agent that solved as many in the first round for less. Before that, small stories go in turn to the agent with the fewest finished ones, so that there is something to compare. An agent whose last 3 stories of the kind all needed another round gets none. A story that starts without a person keeps the default agent, unless it has a label.

A person can also say who runs a story while planning it. The issue then has one label, `agent:forgedev` or `agent:` and the name of an agent, and the backlog selects that choice. Only the label counts, never the text of the issue. A story that starts without a person starts with that agent only when its run cannot cost more than one with the default agent. Otherwise it waits for a person, and the page says why.

The page shows all of this before the start. This needs a workflow with a Forge that can read the choice.

With `forgedev: { trials: true }` in the `forge.yml` of the base branch, ForgeDev also tries the cheaper setup on stories that would not get it, because it learns nothing without results. At most 1 of 10 safe stories in a row is a trial. Work on payments, access, migrations, protected paths, performance and refactorings is never one, and there are none when less than a fifth of the budget of the month is left. The backlog says it before the start, and a person can take the usual setup. Stories that start by themselves can be one too, but not those that start with a label on GitHub. The proof says it, and later rounds have the usual setup.

With `forgedev: { choice: automatic }` in the `forge.yml` of the base branch, the gate takes the setup that ForgeDev suggests for a story that starts without a choice, also with a label on GitHub. It uses the finished stories of that repo, and never goes above the limits of the file. The proof says what it chose and why. The choice of a person wins, and when GitHub does not answer, the run has the setup of `forge.yml` and the proof says that. It is off by default, and nothing has shown yet that it saves money: the settings show the verdict of `forge replay`, or how many stories are missing for one. A story that runs on this computer has the setup of `forge.yml` or the one of a person.

Insights gives advice on the models of `forge.yml`, and each card can open a pull request that changes only that setting. A setup is cheaper when 10 finished stories of a kind started with it and 10 with the one of `forge.yml` in the last 90 days, it solved as many in the first round, and a merged story cost less. When it is worse for another kind, there is no card. A model is not used when no run named it in the last 30 days, at least 5 finished stories started with another one, and `forge.yml` did not change in that time. A model is old when Forge knows a higher version of the same name. The list of models has the day on which a person checked it, `MODELS_CHECKED` in `src/core/agent-guide.ts`. After 60 days, Insights says so. A model that is not in the list still counts with its real cost, and gets no advice.

`forge export OWNER/REPO` writes the same numbers to `forge-numbers.json`: a version, the period, the repos, and for each story its kind, its outcome, its costs and the records of its runs. It has no title or number of a story. When Forge cannot read one of the repos, it writes no file. `forge export --read FILE` checks a file strictly and shows its numbers.

An issue with something open under "Blocked by" cannot be chosen in the backlog. The page shows what it waits for, and the server checks it again before the start. A blocker is done when its issue is closed or its PR is merged. One that the login cannot see counts as open. When a person adds the label `forge:ready` by hand on GitHub, the `gate` job checks it too, but only for blockers in the same repo, because its token cannot see other private ones.

In the backlog of a repo, a person chooses a sprint, the most for 24 hours and the most open PRs of Forge. The service then looks every five minutes and adds `forge:ready` to at most one story, with the login of that person. The settings are under `autopilot` in `~/.config/forge/config.yaml`.

- It takes the open issues of the milestone in the order of their numbers. It skips one with a label of Forge, with an open PR of Forge, without criteria, or with something open under "Blocked by".
- Nothing starts while a run is going on in the repo, or while the workspace has no free run.
- Money: the runs that began in the last 24 hours, and the full limit of the next one, must fit in the limit. Each attempt of a run counts with its exact cost, also when it failed; see "What a run costs". One whose whole cost is unknown, or that has not ended, counts with its full limit from `forge.yml`. With a review that limit is twice as high. With OpenCode nothing starts by itself, because it has no limit in dollars.
- Two failed or stopped runs in a row, also of stories that a person started, end it until a person starts it again. A run that ended with questions of the agent does not count: its story waits, and the next one starts.
- A story of somebody without write access waits until a person with write access has read and approved it on the page. The approval is for that text: after a change, it waits again.
- The page says why nothing starts, and the log of the service too. It never merges.

### Own templates

- `extends` names a template of Forge or an own one. The new one has all of it. It can add restrictions, and cannot remove or change one, also not in a part.
- On the local page, an agent writes the files in its own folder. Forge copies them, puts them together with each part and with all, checks the restrictions, and shows what is in them. It runs nothing. Only the files that the person saw go into the new repo.
- Files that look like a secret stop it. Links are left out.
- The first project from a template runs its commands and tests on the computer of the person, before anything is created on GitHub.

### MCP servers of a new project

- A template says in `mcp` which MCP servers it has prepared, and a plan chooses some. Each has a `url` with maybe the name of a `token`, or a `command` with an exact version and maybe names in `env`.
- Forge writes them for Claude Code (`.mcp.json`), Codex (`.codex/config.toml`) and OpenCode (`opencode.json`). These files have names of variables, never a secret.
- OpenCode loads them in the background. Its first `opencode mcp list` can say "No MCP servers configured" (seen in 2.6.7), and always does with `--standalone`. Run it again after some seconds.
- They are for the agents of people. Runs in CI have none, because a server gets what the agent reads, and gives it text that nobody checked.

### The server of a new project

- `deploy/server.sh` of the product template prepares a new Ubuntu or Debian: Docker, the firewall, updates, logins with a key only, a user for the deployment, and the secrets of each environment. Forge does not log in to a server or buy one; a person runs the script.
- Staging and production run on one server or on two. Each has its own database, secrets and domain. One proxy for the whole server has the ports 80 and 443, and nothing else opens a port.
- CI turns a runner into such a server and deploys to both environments over SSH.

### Branches of a new project

| Pull request | Method | Why |
| --- | --- | --- |
| A change, or a branch of Forge, into `develop` | Squash and merge | One change is one commit |
| `develop` into `main`: a release | Create a merge commit | `main` keeps the commits of `develop`. After a squash, the next release has conflicts |
| `hotfix/…` into `main` | Create a merge commit | It goes back to `develop` with the same commits |
| `main` into `develop`: a sync, after a hotfix | Create a merge commit | Both have the same commits again |

- `develop` is the default branch, so a merged story closes its issue. Staging has `develop`, and production has `main`.
- The check "Merge" of each pull request has the name of the button to use, and fails when a branch may not go to `main`. `sync.yml` opens the pull request that brings a hotfix back.
- Forge gives both branches rules on GitHub that allow only these methods. GitHub has them for public repos, and for private ones with a paid plan. In `develop` both methods are allowed, because GitHub cannot look at the other branch.
- The tab "Merge" of the local page has one button for each pull request, with the right method, and only after the checks passed.
- In another repo, `base_branch` in `forge.yml` takes the place of `develop`, and the default branch the place of `main`.

### Restrictions

A restriction is a rule that always holds in a project. It is agreed when the project is created: first those of the template and its parts, then those that the plan adds. A plan cannot remove or change one of its template. They are in `forge.yml`, which no run can change, and people read them in `docs/RESTRICTIONS.md` and `AGENTS.md`.

```yaml
restrictions:
  - id: web-uses-the-api
    rule: The page gets its data from the API, never from the database.
    why: The API checks who may see what, and only there.
    checks:                       # without this, a person checks it in the review
      - { kind: imports, in: [apps/web/**], never: ["@app/db", packages/db] }
```

| Check | Holds when |
| --- | --- |
| `imports`: `in`, `never`, `except` | These files import none of those packages or paths of the repo (JavaScript, TypeScript, Python, Java, Kotlin, Scala, C#, PHP, Go) |
| `packages`: `never` | No `package.json` asks for them |
| `text`: `in`, `never` | These files do not have those texts |
| `files`: `never`, `except` | There are no such files |
| `frozen`: `files` | Such a file is never changed or deleted after it was added |
| `ports`: `in`, `only` | In these Docker Compose files, only those services open a port that is not for the server itself |

- The checks read text and run nothing of the repo. An import in a comment counts too.
- Only what a change makes wrong counts, so an old repo can start with a restriction that it breaks today.
- They are checked in three places: `publish` pushes no change of an agent that breaks one, the workflow `restrictions.yml` fails for pull requests of people, and `forge check --base BRANCH` does the same in a terminal.
- Each uses the `forge.yml` of the base branch. To change a restriction, a person changes it in a pull request of its own, before the code that needs it.

## Rules that do not bend

1. A run starts only when the person who added the label has write access to the repo. That person can choose another setup for the run with a comment in the form of Forge, written at most 5 minutes before the label and never changed. It cannot name another agent or go above the limits in `forge.yml`. A setup in the issue or in a comment of somebody else has no effect.
2. The agent of a run never sees a token that can write. The agent on the local page has what its person has.
3. A patch that touches a protected path is not published.
4. No job of Forge merges or approves a PR. On the local page, a person can merge one with their own login, and only after the checks passed.
5. Every run has a limit on time and on money or credits, and on turns when the agent can count them.
6. A change that breaks a restriction with a check is not published. The agent gets all restrictions with its task.
7. Config and instructions come from one base commit, fixed by the gate, not from the agent's changes.

**Known gap in the MVP:** the `implement` job has open network access, so a manipulated agent could leak the key of the agent. Use a separate key with a low spending limit, or a Copilot token that can do nothing else, and run Forge only on repos where you trust everyone who can edit issues.

## Gates

### Gate A: is it worth continuing?

Run five real, small issues from a pilot repo. Write down for each: merged or not, minutes you spent on it, and cost.

| Result | Decision |
| --- | --- |
| 3 or more merged, and each took you less time than writing it yourself | Go on with the rest of M3 |
| 1 or 2 merged | Fix the most common cause, then run five more. Do this once |
| 0 merged, or the second round still fails | Stop, or change the idea. Do not build what waits for Gate A |

### Gate B: is it ready for others?

At least half of 10 PRs, from two different repos, are merged with small edits or none. Someone other than you installed Forge from the README. Then publish v0.1.

## Decisions already made

| Decision | Change it when |
| --- | --- |
| Hono for the local server, React and Vite only to build the page | The page needs something they cannot do |
| Settings in YAML files, history on GitHub, no database | Reading the history from GitHub is too slow |
| A template is a folder of files with a `forge-template.yml`, not a program | A part needs to change what another part wrote |
| One package instead of a monorepo | A second package needs to share code with this one |
| No `FORGE.md`; agents read `AGENTS.md` | A role needs instructions that people and other agents must not see |
| Label as trigger | People ask to work from the board and accept hosting a GitHub App |
| Tests are matched to criteria by name | Agents often forget the id, or tests cover many criteria at once |
