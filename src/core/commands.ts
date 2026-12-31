/** The CLI commands: `init`, `harness`, `ui`, `daemon`, `local`, `update`, `check`, `replay` and `export` for a person, then one per CI job, in the order the jobs run, then `admit` and `conclude` of the workflow that only verifies, and `board`, which two jobs use. */
export const COMMANDS = {
  init: "Set up Forge in this repo: workflow, forge.yml and story template",
  harness: "Give the agents of this repo skills, rules and tools from a catalog",
  ui: "Open the local page of Forge in the browser",
  daemon: "Keep Forge running in WSL2: install, start, stop, status, logs, uninstall",
  local:
    "Run stories on this computer, in a worker of their own: setup, drill, check, allow, forbid, preview, queue, verify, review, revise, publish, list, show, cancel, retry, clean",
  update: "Install the newest Forge, also for the service: [VERSION]",
  check: "Check that this commit keeps the restrictions of forge.yml: --base BRANCH",
  replay: "Show what the setups of ForgeDev cost on old stories: OWNER/REPO",
  export: "Write your numbers to a file for others, without titles or code: OWNER/REPO",
  gate: "Check who asked and turn the issue into a task",
  implement: "Run the coding agent and save its patch",
  publish: "Push the patch and open a draft PR",
  verify: "Run the project's checks and collect test results",
  review: "Let a second agent judge each criterion",
  judge: "Decide if the agent works on what is still open",
  report: "Post the proof on the PR, or say on the issue why a run stopped",
  admit: "Check a request to verify the commit of a pull request, without an agent",
  conclude: "Say on the pull request what that verification found",
  board: "Move the card of the issue on the project board",
} as const;
