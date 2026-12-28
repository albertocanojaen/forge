import { ExplainedError } from "../core/failure.js";
import { createRun, type Run } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import { installClaude } from "./claude-program.js";
import { installImage } from "./image.js";
import { missingCapability, missingText } from "./worker.js";

const USAGE = `Usage: forge local <command>

  setup   Get the worker and its agent, and check what this computer can do
`;

export type LocalOptions = {
  args: string[];
  environment: NodeJS.ProcessEnv;
  log: (line: string) => void;
  run?: Run;
  fetch?: typeof fetch;
};

/** `forge local`: everything that runs a story on this computer. */
export async function local(options: LocalOptions): Promise<number> {
  const { args, environment, log, fetch: get = fetch } = options;
  const { run = createRun(userEnvironment(environment)) } = options;
  const [command, ...rest] = args;
  try {
    if (command === "setup" && rest.length === 0) {
      const data = dataFolder(environment);
      log("Getting the worker and its Claude Code, about 250 MB the first time…");
      await Promise.all([installImage({ data, fetch: get }), installClaude({ data, fetch: get })]);
      const missing = await missingCapability({ run, data });
      if (missing) throw new ExplainedError(missingText(missing));
      log("This computer can run a worker.");
      return 0;
    }
  } catch (error) {
    if (!(error instanceof ExplainedError)) throw error;
    log(`Error: ${error.message}`);
    return 1;
  }
  log(USAGE);
  return 2;
}
