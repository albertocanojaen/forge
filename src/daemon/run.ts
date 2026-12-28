import { execFile } from "node:child_process";

export type RunResult = {
  /** `undefined` when the program could not be started. */
  code: number | undefined;
  stdout: string;
  stderr: string;
};
/** Starts a program without a shell. It never rejects. */
export type Run = (program: string, args: string[]) => Promise<RunResult>;

export const createRun =
  (environment: NodeJS.ProcessEnv, timeout = 60_000): Run =>
  (program, args) =>
    new Promise((resolve) => {
      const options = { env: environment, timeout, maxBuffer: 10_000_000 };
      const child = execFile(program, args, options, (error, stdout, stderr) => {
        const code = !error ? 0 : typeof error.code === "number" ? error.code : undefined;
        resolve({ code, stdout, stderr });
      });
      // PowerShell waits for the end of its input.
      child.stdin?.end();
    });

/** Text of another program, without characters that send commands to the terminal. */
export const plain = (text: string) => text.replace(/[^\P{C}\n\t]/gu, "").trim();
