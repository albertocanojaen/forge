/** The CLI commands, one per CI job, in the order the jobs run. */
export const COMMANDS = {
  gate: "Check who asked and turn the issue into a task",
  implement: "Run the coding agent and save its patch",
  publish: "Push the patch and open a draft PR",
  verify: "Run the project's checks and collect test results",
  report: "Say on the issue why a run stopped or that its tests failed",
} as const;
