/** The CLI commands: `init`, `ui` and `daemon` for a person, then one per CI job, in the order the jobs run. */
export const COMMANDS = {
  init: "Set up Forge in this repo: workflow, forge.yml and story template",
  ui: "Open the local page of Forge in the browser",
  daemon: "Keep Forge running in WSL2: install, start, stop, status, logs, uninstall",
  gate: "Check who asked and turn the issue into a task",
  implement: "Run the coding agent and save its patch",
  publish: "Push the patch and open a draft PR",
  verify: "Run the project's checks and collect test results",
  report: "Post the proof on the PR, or say on the issue why a run stopped",
} as const;
