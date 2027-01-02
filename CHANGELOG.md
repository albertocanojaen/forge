# Changelog

What changed for people who use Forge, the newest first. The release takes its notes from here.

## 0.3.0

Forge shows how your app looks and what runs on staging and in production, and a story with a screen follows your design. And you choose who runs a story, or let ForgeDev choose between your agents.

To update, run `forge update`. Your repos keep working as they are. The design for the agent and `brief` need the new Forge in the workflow: run `forge init` again in that repo and merge its files. Do that before you add `brief` to `forge.yml`, because an older Forge stops at a line that it does not know.

### New

- **See the design of your app.** The page Design shows the colors, type, spacing and corners of `design/tokens.css` on examples in light and dark, with the rules of `design/DESIGN.md`. It names what is missing or wrong there. The bundle `design` of the harness makes both files with you.
- **Change the design by eye.** You change a color, a font or a size, see it on the examples right away, and read a warning when a text is hard to read. Forge opens a pull request with only the new values.
- **A story with a screen follows the design.** In a repo with a design, the agent gets its values and rules. The proof names the colors and fonts in the changed screens that the design does not have. That is a hint and fails nothing.
- **See staging and production.** The page Infrastructure shows the version that runs on each environment, who deployed it, if the app answers, and the changes that production does not have yet. It says when a deployment failed, and in which step, or when it went well but deployed nothing. Forge reads this from GitHub and keeps no password of a server. For "if the app answers", the `environment` in your workflow needs a `url`; new projects have it.
- **A tab for each agent.** The setup of a repo and of a workspace has the model and limits of each agent in a tab of its own. You turn on the ones that you want, and one is the default.
- **Choose who runs a story when you start it.** Take the default agent, another one that is on, or "ForgeDev chooses". Another model for the default agent is in a closed part below.
- **ForgeDev can choose between your agents.** It says which one, why and the largest cost before the start. Risky work stays with the default agent.
- **Say who runs a story while you plan it.** The issue gets a label, such as `agent:forgedev`, and the backlog selects it. Stories that start by themselves follow it too, when it cannot cost more than the default agent.
- **The harness starts from a template.** A template is a team of agents with their skills. You can change its parts, and save your own choice under a name for your other repos.
- **A list of the files that fit a story.** With `brief: true` in `forge.yml`, the agent first gets a short list of them, made without a model. In a repo with a harness, it then also gets the rules and the skill that fit the story. It is off by default, because nothing has shown yet that it saves money. `forge local compare` runs stories with and without it, to see if it does.
- **Keys in tabs.** The page Keys has a tab for GitHub, for this computer and for Notion, and each one says when a key is missing.

### Changed

- **A story starts as the tab Agent says,** also when ForgeDev has other advice. A trial that `forge.yml` allows is still chosen first.

### Corrected

- **Saving the settings keeps `format`.** Before, a pull request with settings from the page also removed the line `format` from `forge.yml`. Look if yours is still there, and add it again when it is not.

## 0.2.0

Stories can run on your own computer, from the page as well as from the terminal, with the same proof as in CI. And ForgeDev can now choose the model of a story by itself, when you allow it.

To update, run `forge update`. Your repos keep working as they are. The questions of the agent, other agents, more rounds with Copilot, "Automatic" and the trials of ForgeDev need the new workflow: run `forge init` again in that repo and merge its files. Do that before you add a new line to `forge.yml`, because an older Forge stops at a line that it does not know.

### New

- **Run stories on this computer from the page.** Allow a repo under "Configuration", "Where it runs", and choose "On this computer" when you start a story. Until then, everything runs in CI as before. It needs WSL2 or Linux and Claude Code.
- **A page for each local run.** It shows the steps, the patch, each criterion with its test, and the cost. There you stop it, start it again, or open the pull request, and only after you say that you read exactly that patch. It says what this computer proved and what CI did.
- **Rehearse it without money.** `forge local drill` takes a small project through a whole run in some seconds, and tries what must never happen, such as an old proof for a new patch or a second pull request.
- **More than one story at a time here.** The page "Background" says how many fit in the memory and the processors, and you choose. The default is still one. Runs here and in CI share the budget and "runs at once" of their workspace.
- **Stories that start here by themselves.** Off until you switch it on for a repo, and only after the drills went well. It starts only a story whose exact text you approved, stays below your limit for 24 hours, and stops after two failed runs in a row. It never publishes.
- **The second local run of a repo downloads nothing.** Forge keeps the packages of the base commit for npm and pnpm, at most 5 GB. No agent can write there.
- **The agent asks before it builds something unclear.** When two criteria contradict each other, or one can mean two things, it writes no code and puts its questions on the story. There you correct the criteria and start again. A clear story costs nothing more, and `questions: false` in `forge.yml` switches it off. When stories start by themselves, one with questions waits and the next one starts. The agent that plans looks for the same before it writes a plan.
- **Choose the agent of each story.** A workspace has a default agent and others that you allow, such as Codex next to GitHub Copilot, each with its own model and limits. When you start a story, take the default or one of the others. Later runs of that story stay with it until you choose another one, and the page names a missing key before you start. You can change this at any time. Codex has not had a paid run yet, so try it with a small story first. With another default agent, allow Claude Code to run stories on your computer too.
- **Read the files of any branch.** The list at the top right of the files has all branches of the repo and stays up to date. A new or deleted branch is there after a minute, or right away when you load the files again.
- **Copilot corrects its own work.** When a test, the lint or the type check fails, it works on the story up to two more times, as Claude Code does. All rounds together stay below the same `max_credits` as before. And each round now reads the errors of a failed command from the first one on, and not only its last lines.
- **Refine a story that stopped, and start it again.** The page of a story that stopped or is not all proven has "Refine" next to the start. Your messages stay in the refined story, the new text counts more, and the plan leads you back to the story. A run on your computer that failed has the same.
- **The format costs no tokens.** With `format: pnpm run format` under `app` in `forge.yml`, Forge runs your formatter on the files that the agent changed, before the pull request and the tests. `forge init` finds the command for a new repo. It needs the new workflow.
- **ForgeDev can try a cheaper setup.** With `forgedev: { trials: true }`, at most 1 of 10 safe stories starts with it, so that ForgeDev learns when it is good enough. The backlog and the proof say it, and a next round has your usual setup.
- **ForgeDev can choose by itself.** With `choice: automatic` under `forgedev`, it takes the setup of a story that starts without you, inside the limits of `forge.yml`, and the proof says why. It is off by default: nothing has shown yet that it saves money, and the settings of the repo say what is missing to know.
- **Easier to find on npm.** The package has keywords, and its description names the agents that Forge runs.

- **Say what is still open, and what happens with it.** On the page of a story, each criterion without proof is "Broken", "Not tested" or "Waits for another task". Send the first two to the agent with the right task, or make a story of them for later, also after the merge. What waits is blocked by the issue that you name. An idea for later becomes an issue that no run can start before you refine it.
- **Drafts without GitHub.** "Mark as ready for review" and "Turn into a draft" are next to each pull request and on the page of its story.

### Corrected

- **No merge with an open criterion by mistake.** When a criterion failed or has no test, the merge button names it and asks once more. And the story says it when its proof is for an earlier commit than the newest one.
- **A failed lint or type check shows on the story.** Before, a story with all criteria proven was "Ready to review" also when a command of `app.checks` failed. Now it says "Checks failed", names the commands, and "Correct it with the agent" puts what they said in your message.
- **A run that works looks like it.** The time of the step goes on each second, and not only when GitHub answers. And the small icon also turns when your computer has its animations off, only slowly. Before, it stood still there.
- **A small correction stays small.** When a run goes on from its earlier work, the agent no longer writes new tests for every criterion, and gets the task to change only what was asked. Before, a correction could cost much more than the story itself.
- **Start a stopped story again without a message.** After you correct a key, the button on the page of the story works right away.
- **A Copilot token that GitHub refuses.** The run says that the agent did no work, which token it needs and how to save it, and not only that something failed.

## 0.1.0

The first stable version. Forge turns a GitHub issue into a reviewed pull request, with proof for each criterion. New since beta 7: you work in workspaces and can ask an agent about all of their code, the agent can add the packages that it needs, and stories that you build yourself count too.

To update from a beta, run `forge update`. Then run `forge init` again in each repo and merge its files, because the runs in CI changed. To install it for the first time, `@beta` is not needed any more.

### New

- **Work in workspaces.** `forge ui` starts with a workspace, which has one or more repos. It asks for one first and takes the repos that you have. Its stories, plans and pull requests are together, and it has one agent, model and budget. Forge opens a pull request in each repo whose `forge.yml` is different.
- **Ask about a whole workspace.** The tab "Ask" starts Claude Code or OpenCode of your computer with a new copy of every repo, and with their rules, skills, MCP servers, stories and plans. It shows each MCP server before it starts. Your own folders are not touched, and changes of code still go through a story.
- **The agent adds the packages that it needs.** It says which one and why. A job without a key and without write access installs the newest version and updates the lockfile. The proof names each package that is new or has another version, so look at them before you merge. Runs on your computer cannot do this yet.
- **Track a story that you build without Forge.** Add the label `forge:tracked` to its issue, and write `Closes #N` in the pull request. It starts no run. The stories and Insights then show it as delivered, outside the cost of a merged story.
- **Correct a failed check with the agent.** On a story whose check failed, the button puts the log of that check in a message to the agent. You read it and send it. Messages can have 20,000 characters.
- **Screens that refresh by themselves.** Every screen loads again when you come back and after each change, and asks GitHub less when nothing changed.
- **See what runs now.** An icon turns next to the repo, the story and the step that runs. The tab "Agent" of a workspace says when GitHub does not have the key of the chosen agent, and how to add it.

### Corrected

- **A chosen story starts with the agent of now.** When `forge.yml` changed to another agent after you chose a story, the start failed with "The chosen setup is not allowed".
- **Failed tests of Node no longer stop a story.** When a test and the last hook of its file failed, Forge could not read the results and stopped. Now the agent gets the failure and its next round.

## 0.1.0-beta.7

`forge init` no longer touches your settings, Notion connects from the page, and Forge knows which bundles fit a project.

To update from beta 6, run `forge update`. Your workflows can stay as they are: nothing changed in the runs in CI.

### New

- **Connect Notion from the page.** In `forge ui`, the tab "Keys" of "Configuration" says if Codex and Claude Code on this computer are connected to Notion. "Connect" starts the login of that agent, which keeps it. Forge never sees it.
- **See which bundles fit your repo.** The tab "Harness" shows the bundles for the packages of your repo first, with the package that Forge found. You still choose what to add. It needs version 0.12.0 of the harness or newer.
- **New projects start with the right rules.** The last step of a new project selects the bundles of the harness for its template and parts, each with the package that it is for. You can take some out before anything is created.

### Corrected

- **`forge init` keeps your settings.** In a repo that has a `forge.yml`, it offered to replace the whole file, without your limits, review and restrictions. Now it changes only the version of Forge there, and adds the commands when they are missing. It also updates the workflow that checks the restrictions. "Set up" in `forge ui` does the same. In beta 6 and older, answer "no" for `forge.yml`.

## 0.1.0-beta.6

`forge ui` says more clearly what happens, and only new tests count as proof.

To update from beta 5, run `forge update`. Then run `forge init` again in each repo and merge its files, because the runs in CI use the new rule for the proof only after that.

### New

- **See what was sent, and take it back.** In `forge ui`, the button that you press turns until the answer is there, and a notification says what worked. After you remove a repo or a group, or switch off automatic starts, "Undo" brings all of it back.
- **Changes in color.** Added lines are green and removed lines are red, with their sign and line number. Long files and changes scroll in their own frame.
- **See the shape of what loads.** Gray lines show where the stories, files and settings will be, so the page does not jump.
- **Pages that show first what you came for.** A story that ended shows the changed files before the steps on GitHub, which are now one line. When you change the settings of the agent, the button for the pull request stays on the screen, with "Discard" next to it. An empty backlog and an empty list of pull requests lead to the next action, and a new plan says what the agent does with you.
- **A tab to remove a repo.** It is in "Configuration" under "Remove", and no longer at the end of "Agent". The tabs of a page stay on the screen when you scroll.

### Corrected

- **Only the tests of the story are proof.** Every story starts at AC1, so a test "AC1 …" of an older story could make a criterion look proven. Now a test counts only when its name is new in the story. Older tests still run, and one that fails still fails the run.
- **One name for the key of GitHub.** New projects from a template use `GITHUB_MCP_TOKEN`, as the harness does. Projects that are there already keep `GITHUB_PERSONAL_ACCESS_TOKEN`.

## 0.1.0-beta.5

Runs on your computer are new, and only the terminal has them. The page of `forge ui` shows the runs in CI.

To update from an older version, run `npm install --global @albertocanojaen/forge@beta`, and then `forge daemon install` if you use the service. From this version on, `forge update` does both.

Your workflows can stay as they are. Run `forge init` again in a repo to also record which tools CI tested with.

### New

- **Update with one command.** `forge update` installs the newest version after a yes, starts the service again with it, and lists the repos whose workflow uses another Forge. `forge update VERSION` goes back. `forge --version` and `forge daemon status` say what is installed and what runs. The page "Background" of `forge ui` does the same, and the sidebar says when a newer version is there.
- **Try a story on this computer.** In WSL2 or Linux, `forge local preview OWNER/REPO NUMBER` lets Claude Code work on one story here and gives you its patch. It works in a worker without your files, your logins and the network, and it can reach only the model service. You allow each repo once, and say yes to each run. It writes nothing to GitHub or to your repo. The runs in CI stay as they are.
- **Test that patch on this computer.** `forge local verify RUN` applies the patch to a fresh copy, installs the packages and runs your tests, each step in a new worker. The install reaches only the npm and Yarn registries, and the tests have no network. The proof has the same table as on a pull request and says that it is not from CI.
- **Close the terminal and come back later.** `forge local queue OWNER/REPO NUMBER` gives an approved story to the service of `forge daemon`, which makes the patch and runs the tests. It works on one story at a time and looks at the issue and your permission again before the agent starts. `forge local list`, `show` and `cancel` work from any terminal. After a restart of WSL no agent starts again by itself: `forge local retry RUN` asks you first.
- **Publish it when you read it.** `forge local publish RUN` opens a draft pull request with the patch that you said yes to. It names the commit and says that the evidence is from your computer, not from CI. It never replaces commits of a person or of a run in CI.
- **Review and more rounds on this computer.** `forge local review RUN` lets a second agent judge the patch, and `forge local revise RUN` lets the agent work on what is open. Both ask first and stay within the limit of the run.
- **Let CI test a pull request without an agent.** `forge init --verify` adds a small workflow for it. It has no key, it takes the commands from the base branch, and it runs only for the newest commit of a pull request of Forge.
- **Both sources in one comment.** In a repo with that workflow, `forge local publish` starts it, and the comment says where your computer and CI do not agree. `forge ui` offers the merge only when CI went well for the newest commit.
- **Compare CI with this computer.** `forge local measure OWNER/REPO` shows times, retries, costs and first rounds of both. The comment on a pull request says when CI and your computer tested with other tools.
- **See first if it can work.** `forge local check OWNER/REPO` says what is missing on this computer or in the repo, before a story costs money.

## 0.1.0-beta.4

Only `forge ui` and the command line have something new, so your workflows can stay as they are.

### New

- **Advice on models.** Insights says when a cheaper setup does as well for a kind of work, when no run uses the model of `forge.yml`, and when that model is old. A button opens a pull request that changes only that setting. With too few stories to compare, it says nothing.
- **Numbers for a team.** `forge export OWNER/REPO` writes the numbers of Insights to a file, without titles, people, comments or code. `forge export --read FILE` shows what such a file says. Forge sends it nowhere.
- **How old the list of models is.** Where you choose a model, the page says on which day a person checked the list. After 60 days, Insights says how to update Forge.

## 0.1.0-beta.3

To get what is new in the runs, run `forge init` again in each repo after the update. It moves the workflow to this version. Update the workflow and `forge ui` together: an older `forge ui` cannot read a run with a chosen setup.

### New

- **ForgeDev suggests a setup.** Before a story starts, the backlog shows which model and effort ForgeDev would take, why, and the largest cost, next to the setup of `forge.yml`. You take one of the two, or another model with the same limits. No choice goes above the limits in `forge.yml`, and a sensitive story never gets the cheapest model. Stories that start by themselves still use `forge.yml`.
- **ForgeDev learns from results.** It starts with fixed rules and uses no model. After 10 finished stories of a kind with the cheaper setup and 10 with the one of `forge.yml`, it compares them. After 3 stories in a row that needed another round, it goes back to the stronger one.
- **Does it save money?** `forge replay OWNER/REPO` goes through your finished stories and shows what ForgeDev would have chosen. It starts no agent, counts a cost only when that setup really ran, and gives a verdict from 10 stories of each setup.
- **The kind of a story.** When nothing says what kind of work a story is, the page asks before the start and puts a label on the issue.
- **Lint and build as part of the proof.** `app.checks` in `forge.yml` names commands that must go well after the tests, such as `[pnpm lint, pnpm build]`. When one fails, the next round gets the end of its output, and the proof names it. `forge init` finds them for a new repo. In a repo that has a `forge.yml`, add them there or on the settings page.

### Corrected

- In a new project from the template `web`, a test that uses a module of Node no longer breaks the build.

## 0.1.0-beta.2

To get what is new in the runs, run `forge init` again in each repo after the update. It moves the workflow to this version.

### New

- **Effort.** `agent: { effort: low }` in `forge.yml` says how much Claude Code thinks: `low`, `medium`, `high`, `xhigh` or `max`. Without it nothing changes. You can choose it on the page of the agent, and Economy and Thorough set it too.
- **A budget for a month.** A group of repos can have one. Insights shows what is left, the page warns you before a start when 80% is spent, and no story starts by itself when all of it is.
- **Your own sessions.** Insights can count the tokens of your sessions of Claude Code for a repo, by model and week. It is off until you switch it on. Forge then reads their logs on this computer, and takes only numbers, models and times.
- **A model for the reviewer.** `review: { model: claude-haiku-5-5, effort: medium }` in `forge.yml` gives the reviewer its own model and effort. `review: true` works as before, and a story still costs at most the same.
- **Start cheap.** `later_rounds: { model: claude-opus-5-6, effort: high }` in `forge.yml` uses a stronger model only for what the first round did not solve. All rounds still share one limit.
- **Why a test failed.** The next round gets the message of each failed test and not only its name, so the agent does not have to search for the cause.
- **A cost level for your own agents.** `forge harness sync --level economy` (or `balanced`, `thorough`) installs the files that a catalog has for that level. `--dry-run` shows the files that differ first. The page Harness has the same choice, and shows which agent gets which model.
- **Codex.** `agent: { runtime: codex }` with the secret `OPENAI_API_KEY`. The workflow of your repo has to pass this secret on. Codex has no shell here, and one round, like Copilot and OpenCode. It has not been tried with a paid model yet, so please say how it goes.
- **Insights.** A page for each repo and each group shows what was merged, what one merged story cost and how much was proven in the first round, by kind of work and by model. It reads only GitHub, and sends nothing.
- Each comment of Forge about a run keeps, in a hidden line, which agent and model worked in each round, its tokens, its cost and how many criteria the tests proved. Runs from before this version do not have it.
- The package has the name `@albertocanojaen/forge`. The command is still `forge`. If you have an earlier version, run `npm uninstall --global forge` before you install this one.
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
