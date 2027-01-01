<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/logo-dark.svg">
    <img src="assets/logo/logo-light.svg" alt="Forge" width="240">
  </picture>
</h1>

Forge turns a GitHub issue into a reviewed pull request that proves it is done. You write the acceptance criteria and add a label. Forge runs a coding agent in your own CI, opens a draft PR, and posts one comment that shows each criterion next to the test and screenshot that prove it. A human always merges.

[See what it does](https://albertocanojaen.github.io/forge/), follow the [tutorial](https://albertocanojaen.github.io/forge/tutorial.html) or read the [documentation](https://albertocanojaen.github.io/forge/docs.html).

**Status:** version 0.1, the first stable one. It works on GitHub with Claude Code, GitHub Copilot, OpenCode or Codex. Read the [known limits](#known-limits) before you use it on something that matters.

## Install

You need Node 24 or newer, Git and the [GitHub CLI](https://cli.github.com), with `gh auth login` done. The package has the name `@albertocanojaen/forge`, and the command is `forge`:

```sh
npm install --global @albertocanojaen/forge
forge --help
```

Each of the [releases](https://github.com/albertocanojaen/forge/releases) also has the package as a file, with the command to install it.

## Use Forge in another repo

**Use it only where you trust everyone who can edit issues, and read an issue before you label it.** Its text goes to the agent, and a manipulated agent could leak the key of the agent.

Run `forge init` in the root of your repo (see [Install](#install)). It finds your package manager and tests, writes the workflow, `forge.yml` and a story template, and lists what is left to do. It never overwrites a file without your yes.

Run `forge ui` to open the local page of Forge in your browser. It uses the login of the [GitHub CLI](https://cli.github.com). Only this computer can reach it, and only with the address that the command prints. There you can:

- **Plan.** Talk to your own Claude Code, Codex or OpenCode in a terminal, follow the files that it writes, and create its stories as issues. The agent knows the process, the architecture, the restrictions and the stories so far. Each repo has several plans, one for each sprint, and you can go on with an older one at any time.
- **Start a project.** Without a repo, you decide the architecture and the restrictions with your agent first, and then the stories. Choose a [template](#templates-for-new-projects) first, or let the agent recommend one. Forge creates the repo from it, with tests that pass and your stories as issues. A project can also get several repos.
- **Run.** Choose issues from the backlog, read them, and start several runs at once, up to the limit of their group. The page of a story shows its steps on GitHub and the changed files. Write there what should change: Forge adds it to the story and starts a new run on the same pull request.
- **Ask.** Start Claude Code or OpenCode on a whole workspace. It gets a new copy of every repo, with its rules, skills, MCP servers, stories and plans, so it can answer about all of them at once. The page shows each MCP server before it starts.
- **Pull requests.** Each pull request shows the right way to merge it: "Squash" into `develop`, and a merge commit for a release or a sync. The button is there after the checks passed. When no check has run, it asks you once more.
- **Design.** The colors, type, spacing and corners of `design/tokens.css` on examples in light and dark, with the rules of `design/DESIGN.md`. The bundle `design` of the harness makes both files with you.
- **Infrastructure.** The version that runs on staging and in production, who deployed it, if the app answers, and the changes that production does not have yet. Forge reads this from the deployments of GitHub, and keeps no password of a server.
- **Insights.** What was merged in the last 30 days, 90 days or year, and what one merged story cost, with the failed work in it.
- **Configure.** Group your repos and read the files of a repo. Under Configuration, a checklist says what a repo still needs and does some of it after a click, and tabs have its agents, its harness and its keys. For the harness you choose a template, which is a team of agents with their skills, or save one of your own. Changes of files go into a pull request.

In WSL2, `forge daemon install` keeps Forge running as a service of systemd, also without an open terminal. It watches your repos and logs what changes. It starts runs only where you switch on "Start stories automatically" in the backlog of a repo, within [your limits](docs/MVP.md#work-through-the-backlog). For this it needs a Windows task, which it shows first and creates only after your yes. `forge daemon uninstall` removes both.

Or do it by hand:

1. Add this file as `.github/workflows/forge.yml`. Replace `FULL_COMMIT_SHA` with a full commit id from the `main` branch of this repo, so that the version cannot change by itself.
2. In the settings of your repo, under Actions > General, turn on "Allow GitHub Actions to create and approve pull requests".
3. There, under Secrets and variables > Actions, add the secret of your agent. The others can stay away.
   - Claude Code, the default: `ANTHROPIC_API_KEY`. Use a separate key with a low spending limit.
   - GitHub Copilot: `COPILOT_GITHUB_TOKEN`, a fine-grained token of a person with a Copilot plan. Leave its repository access on "Public repositories", also for a private repo, because GitHub shows the permission only there. Give it only the account permission "Copilot Requests", and put `agent: { runtime: copilot }` in [`forge.yml`](docs/MVP.md#configuration).
   - OpenCode: `OPENCODE_API_KEY`, the key of the provider that you choose, and `agent: { runtime: opencode, model: provider/model }` in `forge.yml`.
   - Codex: `OPENAI_API_KEY`, and `agent: { runtime: codex }` in `forge.yml`. A ChatGPT plan does not work here.
4. If you want Forge to move the card of the issue on a project board, add the secret `FORGE_PROJECT_TOKEN`: a classic token with the scope `project`, and `repo` for a private repo. The field "Status" needs the options "In Progress", "In Review" and "Blocked".
5. Create the label `forge:ready`, and add it to an issue with acceptance criteria.

You can build a story without Forge and still see it there. Create the label `forge:tracked`, add it to the issue, and write `Closes #N` in the pull request. It starts no run. The stories and Insights then count it as delivered, without a cost, because Forge does not know one. It has a proof only when its branch is `forge/issue-N` and you start [Forge verify](#try-a-story-on-this-computer) for it.

```yaml
name: Forge
on:
  issues:
    types: [labeled]
permissions: {}
jobs:
  forge:
    permissions:
      contents: write
      issues: write
      pull-requests: write
    uses: albertocanojaen/forge/.github/workflows/forge.yml@FULL_COMMIT_SHA
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      COPILOT_GITHUB_TOKEN: ${{ secrets.COPILOT_GITHUB_TOKEN }}
      OPENCODE_API_KEY: ${{ secrets.OPENCODE_API_KEY }}
      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
      FORGE_PROJECT_TOKEN: ${{ secrets.FORGE_PROJECT_TOKEN }}
```

Before the first run, check that:

- You know what a private repo on GitHub Free lacks: draft PRs and branch rules. Forge opens normal PRs there, so nothing holds back a merge before your review.
- The Actions settings of your repo or organization allow this repo and `actions/*`, if they limit what can run.
- Your tests run on Node 24.

The defaults expect pnpm; for npm, Yarn or Bun, change the commands in a [`forge.yml`](docs/MVP.md#configuration) in the root of your repo. To work from a branch such as `staging`, set [`base_branch`](docs/MVP.md#another-base-branch) there. If a permission is missing, the run does not start, and its page under Actions names the permission.


### Try a story on this computer

In WSL2 or Linux, Claude Code can work on one story here, and you get its patch before anything is on GitHub:

```sh
sudo apt install bubblewrap
forge local setup                     # gets the worker, about 250 MB
forge local drill                     # rehearses it all, without a key and without money
export ANTHROPIC_API_KEY=...
cd my-clone
forge local check OWNER/REPO          # says what is missing, and costs nothing
forge local preview OWNER/REPO NUMBER # the agent makes a patch
forge local verify RUN                # your tests on that patch, with the proof
forge local publish RUN               # a draft pull request, when you read the patch
```

`forge local drill` takes a small project and a scripted agent through a whole run in some seconds: the patch, the proof, one pull request on a GitHub that exists only in memory, and its tests in CI. It also tries what must never happen: that a worker sees your computer, that an old proof counts for a new patch, that a lost answer opens a second pull request, and that a lost run pays again by itself. The result counts for this version of Forge, so run it again after `forge update`.

The agent works in a worker without your files, your logins and the network. It can reach only the model service. Forge asks once for each repo, and again before each run, with the limit in dollars. Nothing is written to your clone, and nothing to GitHub before `publish`.

The tests run in new workers too, without a login and without the network; only the install reaches the npm and Yarn registries. With npm and pnpm, Forge keeps the packages of the base commit for the next run, at most 5 GB for all repos. It gets them in a worker of their own, without scripts, so nothing that an agent wrote gets there. To close the terminal in the meantime, use `forge local queue OWNER/REPO NUMBER`. The service of `forge daemon` then does both steps, one story after the other. The page Background can allow more at once, as many as fit in the memory and the processors. Runs here and in CI share "runs at once" and the budget of their workspace, the repos take turns, and a story that has to wait says why. It reads the key from `~/.config/forge/anthropic-key`, which only you may read (`chmod 600`). `forge local list` shows all runs, and `forge local cancel RUN` stops one.

When `forge.yml` has `review`, a second agent can judge the patch with `forge local review RUN`, and the service does it after the tests. Without that review, the proof says that it is not complete. `forge local revise RUN "what to change"` gives the agent one more round on its own patch, with what the tests and the review found. A run has at most three rounds, and all of them with their reviews stay within one limit: `max_usd`, or twice that with a review, as in CI.

`forge local publish RUN` asks if you read the patch, and then opens a draft pull request with your login. It stops when the issue, the base branch, your permission or the patch is another one, and when the work branch has commits that the run does not know. The pull request says that its tests ran on your computer: that is no proof for others, so wait for the checks of the repo.

To let CI test it too, run `forge init --verify` once and merge the new file `.github/workflows/forge-verify.yml`. On the page Actions of your repo, start "Forge verify" with the number of the pull request and its newest commit. It runs your tests on exactly that commit, without an agent and without a key, and writes the proof on the pull request.

`forge local measure OWNER/REPO` puts the runs in CI, on this computer, and on both next to each other: how long they waited and worked, how many were started again, what they cost, how often the first round proved everything, and the tools of the tests. What nobody knows it calls unknown. Dollars, AI credits and steps are never added together. It only reads, and sends the numbers nowhere.

With that file, `forge local publish` starts the workflow for you. The comment then shows both sources and where they do not agree. `forge ui` merges such a pull request only after CI went well for its newest commit; GitHub itself does not know this rule.

To go back to CI, use `forge local forbid OWNER/REPO`, or "Run only in CI" on the local page. What waits or works here stops, a patch that is ready stays, and no story starts in CI by itself: start it there with the label `forge:ready` or from the backlog. When a newer Forge wrote the records of this computer, an older one starts nothing and leaves them as they are.

The service can also start stories here by itself, when you switch that on under "Where it runs". It starts only a story whose exact text you approved there, each one once and one after the other, and only while its blockers are closed and your limit for 24 hours has room. After two failed runs in a row it stops. It never publishes: you read the patch and decide. It needs the four drills of `forge local drill` with this version of Forge, and it is always off after an update from 0.1.

The local page does all of this too. Allow it for a repo under Configuration, "Where it runs", and choose "On this computer" when you start a story.

The worker has Node 24 and your package manager, and no Git, browser, Docker or compiler. A project whose tests need those keeps running in CI.

### Skills and rules for your agents

`forge harness` gives the agents that you use yourself, such as Claude Code, Copilot or OpenCode, what they need for one step of the work: skills, agents, rules, prompts and MCP servers. They come in bundles from [forge-harness](https://github.com/albertocanojaen/forge-harness), or from a catalog of your own with `--from OWNER/NAME`.

```sh
forge harness                                # choose step by step
forge harness add review --for claude-code   # or say it in one line
forge harness update                         # take the newest version
forge harness sync --level economy           # cheaper models for your agents, when the catalog has levels
forge harness check                          # for CI: says if a file is missing or was changed
```

On the local page, the tab Harness under Configuration does the same and opens a pull request.

Your choice is in `.forge/harness.yml`, which you can also edit; `forge harness sync` then makes the files. Commit them all. Forge never replaces a file that you changed without asking you. The agent that Forge starts in CI does not read these files.

### Templates for new projects

- `product`: one repo with an API (NestJS), Postgres (Prisma) and CI. Staging and production run with Docker on one server or two, which a script prepares. Parts to add: `web` (Next.js), `mobile` (Expo), `worker`, `storage` and `login`.
- `web`: only a page with React.
- Your own: write one with your agent on the page "New project", or by hand as below. Its commands run on your computer, so add only repos that you trust. Forge uses the commit that you saw until you take a newer one.

A template also brings its **restrictions**: what always holds in its projects. Forge writes them in `forge.yml`, tells every agent, and checks them in each pull request. A plan can add some, and remove none.

#### Write your own

Put a `forge-template.yml` in a GitHub repo, and add the repo on the page "New project". The shortest way is to extend another template:

```yaml
name: Team shop
description: What it is good for. Your agent reads this to choose a template.
extends: product # or the "owner/name" of an own template that you added
restrictions:
  - id: data-in-the-eu
    rule: Data of customers stays on servers in the EU.
    why: Our contracts say so. # without "checks", a person looks at it in the review
  - id: no-jquery
    rule: The page uses no jQuery.
    checks: # the kinds are in docs/MVP.md
      - { kind: packages, never: [jquery] }
mcp: # tools for the agents of people, never for a run in CI
  - { id: wiki, description: The wiki of the team, url: "https://wiki.example.com/mcp", token: WIKI_TOKEN }
parts:
  search:
    description: Search with its own index
```

- `base/` has the files that every project gets, and `parts/NAME/` those of a part. JSON and YAML are merged with the file of the other template, and Markdown is added to it. Any other file replaces the other one.
- What the other template restricts stays. A template that says the same restriction in another way is refused.
- `token` and `env` have names of variables. A template never has a secret.
- `__NAME__` in a file becomes the name of the project, and `_gitignore` becomes `.gitignore`.

For another stack, leave out `extends`, and write `commands`, which run in the new project one after another and without a shell:

```yaml
name: My start
description: What it is good for.
commands:
  - pnpm install
  - pnpm build
```

Without `extends` and `base/`, all files of the repo are the template. It needs a `package.json` with tests that pass without a network, Docker or a secret. [The template `product`](templates/product) is a full example.

## Known limits

- **The agent can reach the network.** Text in an issue could trick it into sending away its key. Use a separate key with a low spending limit, and use Forge only where you trust everyone who can edit issues.
- **A passing test is not always a good one.** Forge shows that a test for each criterion exists and passes. With `review: true` a second agent judges it too, but a person decides.
- **More rounds only with Claude Code.** The other agents have no limit in dollars, so they get one.
- **Codex is new.** Its isolation is tested with the real program, but no run with a paid OpenAI model has been made yet.
- **Costs are what the agent reports**, at list prices. Your bill can be different.
- **Only GitHub on github.com.** There is no GitHub Enterprise Server, GitLab or Jira.
- **Your tests run on Node 24**, on a Linux runner of GitHub, and must write a JUnit file.
- **Blockers in other repos** are checked on the local page, but not when a person adds the label by hand.
- **Node itself crashes sometimes** in tests with PGlite, which the template `product` uses. It is [a bug without a fix](https://github.com/nodejs/node/issues/67556). Run the tests again.
- **Other tools have a command `forge` too**, such as Foundry and the one of Atlassian. The first one in your `PATH` runs.
- **To update**, run `forge update`, or open "Background" in `forge ui`. It shows the new version and asks, and then the service of `forge daemon` runs it too. It lists the repos whose workflow still uses another Forge; those change only when you merge it. `forge update VERSION` goes back to an older one. From a version before 0.1.0-beta.5, run `npm install --global @albertocanojaen/forge@latest` and then `forge daemon install`, if you use the service.

## Help and problems

Open an [issue](https://github.com/albertocanojaen/forge/issues) for a bug or a question. Report a security problem [in private](SECURITY.md). [CONTRIBUTING.md](CONTRIBUTING.md) says how to change Forge.

## License

[Apache-2.0](LICENSE)
