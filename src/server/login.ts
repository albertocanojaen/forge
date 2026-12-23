import { execFile } from "node:child_process";
import { ExplainedError } from "../core/failure.js";

/** The token of the `gh` command. It stays in this process and never goes to the page. */
export function ghToken(program = "gh"): Promise<string> {
  const args = ["auth", "token", "--hostname", "github.com"];
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: 10_000 }, (error, stdout) => {
      const token = stdout.trim();
      if (!error && token) return resolve(token);
      reject(
        new ExplainedError(
          error?.code === "ENOENT"
            ? "Forge uses the login of the GitHub CLI, which is not installed. Install it from https://cli.github.com, run `gh auth login` in a terminal, and try again."
            : "You are not logged in to GitHub. Run `gh auth login` in a terminal and try again.",
        ),
      );
    });
  });
}
