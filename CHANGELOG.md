# Changelog

What changed for people who use Forge, the newest first. The release takes its notes from here.

## 0.1.0-beta.2

To get what is new in the runs, run `forge init` again in each repo after the update. It moves the workflow to this version.

### New

- **Effort.** `agent: { effort: low }` in `forge.yml` says how much Claude Code thinks: `low`, `medium`, `high`, `xhigh` or `max`. Without it nothing changes. You can choose it on the page of the agent, and Economy and Thorough set it too.
- **A budget for a month.** A group of repos can have one. Insights shows what is left, the page warns you before a start when 80% is spent, and no story starts by itself when all of it is.
- **Your own sessions.** Insights can count the tokens of your sessions of Claude Code for a repo, by model and week. It is off until you switch it on. Forge then reads their logs on this computer, and takes only numbers, models and times.
- **A model for the reviewer.** `review: { model: claude-haiku-5-5, effort: medium }` in `forge.yml` gives the reviewer its own model and effort. `review: true` works as before, and a story still costs at most the same.
- **Start cheap.** `later_rounds: { model: claude-opus-5-6, effort: high }` in `forge.yml` uses a stronger model only for what the first round did not solve. All rounds still share one limit.
- **Why a test failed.** The next round gets the message of each failed test and not only its name, so the agent does not have to search for the cause.
- **A cost level for your own agents.** `forge harness sync --level economy` (or `balanced`, `thorough`) installs the files that a catalog has for that level. `--dry-run` shows the files that differ first. The page Harness has the same choice, and shows which agent gets which model. The catalog of Forge has no levels yet.
- **Codex.** `agent: { runtime: codex }` with the secret `OPENAI_API_KEY`. The workflow of your repo has to pass this secret on. Codex has no shell here, and one round, like Copilot and OpenCode. It has not been tried with a paid model yet, so please say how it goes.
- **Insights.** A page for each repo and each group shows what was merged, what one merged story cost and how much was proven in the first round, by kind of work and by model. It reads only GitHub, and sends nothing.
- Each comment of Forge about a run keeps, in a hidden line, which agent and model worked in each round, its tokens, its cost and how many criteria the tests proved. Runs from before this version do not have it.
- The package has the name `getforge`. The command is still `forge`. If you have an earlier version, run `npm uninstall --global forge` before you install this one.
- The page of a story shows its steps on GitHub and the changed files.
- On that page you can write what should change. Forge adds it to the story and starts a new run on the same pull request. The agent goes on from its earlier work, and commits of people stay.
- The proof on the pull request ends with what the agent said. Forge does not check that text, and says so.
- Every screen of the local page says when the harness of a repo is outdated.
- A story that waits for another one does not start: not on the local page, and not with the label added by hand.
- When Node itself crashes in the tests, they run once more. A crash does not count as a failed test, and starts no further round.
- `SECURITY.md` with a private way to report a problem, `CONTRIBUTING.md`, and a list of known limits.

### Corrected

- `forge init` and the setup page do not replace a workflow that other repos call.
- `--help` also works after a command, such as `forge init --help`.

## Before

The versions up to 0.1.0-alpha.10 are on the [page of the releases](https://github.com/albertocanojaen/forge/releases), without a list of changes.
