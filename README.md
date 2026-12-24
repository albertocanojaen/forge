<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/logo-dark.svg">
    <img src="assets/logo/logo-light.svg" alt="Forge" width="240">
  </picture>
</h1>

Forge turns a GitHub issue into a reviewed pull request that proves it is done. You write the acceptance criteria and add a label. Forge runs a coding agent in your own CI, opens a draft PR, and posts one comment that shows each criterion next to the test and screenshot that prove it. A human always merges.

**Status:** pre-alpha. We are building the MVP described in [docs/MVP.md](docs/MVP.md). Nothing here is ready for production use.

## Use Forge in another repo

**Use it only where you trust everyone who can edit issues, and read an issue before you label it.** Its text goes to the agent, and a manipulated agent could leak the key of the agent.

Run `forge init` in the root of your repo (see [how to get the package](#make-a-trial-version)). It finds your package manager and tests, writes the workflow, `forge.yml` and a story template, and lists what is left to do. It never overwrites a file without your yes.

Run `forge ui` to open the local page of Forge in your browser. It uses the login of the [GitHub CLI](https://cli.github.com). Only this computer can reach it, and only with the address that the command prints. There you can:

- **Plan.** Talk to your own Claude Code, Codex or OpenCode in a terminal, follow the files that it writes, and create its stories as issues. The agent knows the process, the architecture, the restrictions and the stories so far. Each repo has several plans, one for each sprint, and you can go on with an older one at any time.
- **Start a project.** Without a repo, you decide the architecture and the restrictions with your agent first, and then the stories. Choose a [template](#templates-for-new-projects) first, or let the agent recommend one. Forge creates the repo from it, with tests that pass and your stories as issues. A project can also get several repos.
- **Run.** Choose issues from the backlog, read them, and start several runs at once, up to the limit of their group.
- **Pull requests.** Each pull request shows the right way to merge it: "Squash" into `develop`, and a merge commit for a release or a sync. The button is there after the checks passed. When no check has run, it asks you once more.
- **Configure.** Group your repos and read the files of a repo. Under Configuration, a checklist says what a repo still needs and does some of it after a click, and tabs have its agent, its harness and its keys. Changes of files go into a pull request.

In WSL2, `forge daemon install` keeps Forge running as a service of systemd, also without an open terminal. It watches your repos and logs what changes. It starts runs only where you switch on "Start stories automatically" in the backlog of a repo, within [your limits](docs/MVP.md#work-through-the-backlog). For this it needs a Windows task, which it shows first and creates only after your yes. `forge daemon uninstall` removes both.

Or do it by hand:

1. Add this file as `.github/workflows/forge.yml`. Replace `FULL_COMMIT_SHA` with a full commit id from the `main` branch of this repo, so that the version cannot change by itself.
2. In the settings of your repo, under Actions > General, turn on "Allow GitHub Actions to create and approve pull requests".
3. There, under Secrets and variables > Actions, add the secret of your agent. The others can stay away.
   - Claude Code, the default: `ANTHROPIC_API_KEY`. Use a separate key with a low spending limit.
   - GitHub Copilot: `COPILOT_GITHUB_TOKEN`, a fine-grained token of a person with a Copilot plan. Give it only the account permission "Copilot Requests", and put `agent: { runtime: copilot }` in [`forge.yml`](docs/MVP.md#configuration).
   - OpenCode: `OPENCODE_API_KEY`, the key of the provider that you choose, and `agent: { runtime: opencode, model: provider/model }` in `forge.yml`.
4. If you want Forge to move the card of the issue on a project board, add the secret `FORGE_PROJECT_TOKEN`: a classic token with the scope `project`, and `repo` for a private repo. The field "Status" needs the options "In Progress", "In Review" and "Blocked".
5. Create the label `forge:ready`, and add it to an issue with acceptance criteria.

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
      FORGE_PROJECT_TOKEN: ${{ secrets.FORGE_PROJECT_TOKEN }}
```

Before the first run, check that:

- You know what a private repo on GitHub Free lacks: draft PRs and branch rules. Forge opens normal PRs there, so nothing holds back a merge before your review.
- The Actions settings of your repo or organization allow this repo and `actions/*`, if they limit what can run.
- Your tests run on Node 24.

The defaults expect pnpm; for npm, Yarn or Bun, change the commands in a [`forge.yml`](docs/MVP.md#configuration) in the root of your repo. To work from a branch such as `staging`, set [`base_branch`](docs/MVP.md#another-base-branch) there. If a permission is missing, the run does not start, and its page under Actions names the permission.


### Skills and rules for your agents

`forge harness` gives the agents that you use yourself, such as Claude Code, Copilot or OpenCode, what they need for one step of the work: skills, agents, rules, prompts and MCP servers. They come in bundles from [forge-harness](https://github.com/albertocanojaen/forge-harness), or from a catalog of your own with `--from OWNER/NAME`.

```sh
forge harness                                # choose step by step
forge harness add review --for claude-code   # or say it in one line
forge harness update                         # take the newest version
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

## Make a trial version

Forge is not on npm yet. To make a GitHub pre-release with the package:

1. Set `version` in `package.json`, for example `0.1.0-alpha.1`, and merge that to `main`.
2. Push a tag with the same version: `git fetch origin && git tag v0.1.0-alpha.1 origin/main && git push origin v0.1.0-alpha.1`

The pre-release shows the command that installs it. After an update, run `forge daemon install` again if you use the service, because it goes on with the old version until then.

## Set up the project (once)

You need Node 24, pnpm, Git, the [GitHub CLI](https://cli.github.com) and Claude Code or Codex.

1. Create an empty GitHub repo with the Apache-2.0 license and the Node `.gitignore`, and clone it.
2. Let the GitHub CLI manage projects: `gh auth refresh -s project`
3. Open Claude Code or Codex in the folder and paste prompt 1 from [planning/KICKOFF.md](planning/KICKOFF.md). It adds the files and shows you the plan. After your yes, it creates the labels, milestones, issues and project board, and starts on the first issue.
4. Open the project and add a Board view to follow the work.

You can also do step 3 by hand with `node scripts/plan.mjs --repo OWNER/REPO` (add `--dry-run` to look first). The script is safe to run again: it skips what already exists. From then on **the issues are the plan**, and `planning/BACKLOG.md` is only the seed they came from.

## Build the MVP

Prompt 1 goes on by itself: it takes one issue at a time, moves the card, and stops when it needs you. [planning/RUN.md](planning/RUN.md) holds those rules and the merge policy. To continue in a new session, paste:

```text
Follow planning/RUN.md. Continue from what the board says.
```

`node scripts/board.mjs status` shows the progress at any time.

### Or steer each issue yourself

Start a **new** agent session for every issue and paste prompt 2 from [planning/KICKOFF.md](planning/KICKOFF.md) with the issue number.

Then:

1. **You read the plan.** Correcting a plan costs a sentence; correcting a PR costs a session.
2. **The agent implements** and opens a PR.
3. **Review.** For issues labelled `security`, ask the *other* agent (Codex if Claude wrote it, and the reverse) to review the PR with prompt 3. For the rest, your own review is enough.
4. **Merge, close the session, take the next issue.**

Work on one issue at a time until milestone M1 is done, because each issue builds on the previous one. After that, two agents can work in parallel if each has its own `git worktree`.

## Spend tokens where they matter

- A fresh session or subagent per issue is the biggest saving: long sessions pay for their whole history on every turn. Start a new coordinator session at each milestone too.
- Use a mid-size model for issues of size S. Keep the strongest model for size M and `security` issues.
- If an agent fails twice on the same problem, stop it. Rewrite the issue or split it; a third attempt rarely helps.
- Do not ask for summaries, reports or extra documentation. The PR description is the record.

## Iterate until it is worth shipping

Each milestone ends in something you can use, followed by a decision to go on, change or stop.

| Milestone | You can | Go on when |
| --- | --- | --- |
| M0 Foundations | Build, test and lint with one command | CI is green |
| M1 First PR | Label an issue and get a draft PR | It works three times in a row on the demo app |
| M2 Proof of done | See each criterion with its test and screenshot | **Gate A:** see [docs/MVP.md](docs/MVP.md#gate-a-is-it-worth-continuing) |
| M3 Version 0.1 | Install Forge in another repo, choose the agent, use a local page, and get specs and an AI review | **Gate B:** at least half of the PRs can be merged |
| Later | Everything else | Someone asks for it |

## Where things are

| File | For | Read it when |
| --- | --- | --- |
| [AGENTS.md](AGENTS.md) | Agents | Always; agents load it automatically |
| [docs/MVP.md](docs/MVP.md) | Everyone | Before the first issue, then only the section an issue names |
| [planning/KICKOFF.md](planning/KICKOFF.md) | You | At the start of each session, to copy a prompt |
| [planning/RUN.md](planning/RUN.md) | The coordinating agent | On every run |
| [planning/BACKLOG.md](planning/BACKLOG.md) | You | Before you create the issues |

## License

[Apache-2.0](LICENSE)
