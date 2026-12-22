/** The CLI commands, one per CI job, in the order the jobs run. */
export const COMMANDS = {
  gate: "Check who asked and turn the issue into a task",
  implement: "Run the coding agent and save its patch",
  publish: "Push the patch and open a draft PR",
  verify: "Run the project's checks and collect test results",
  report: "Post the proof on the PR, or say on the issue why a run stopped",
} as const;
