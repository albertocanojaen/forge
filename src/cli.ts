#!/usr/bin/env node
import { implementJob } from "./agent/implement-job.js";
import { COMMANDS, isCommandName } from "./core/commands.js";
import { gateJob } from "./github/gate-job.js";
import { publishJob } from "./github/publish-job.js";
import { reportJob } from "./github/report-job.js";

const HELP = `Usage: forge <command>

Commands:
${Object.entries(COMMANDS)
  .map(([name, description]) => `  ${name.padEnd(10)} ${description}`)
  .join("\n")}

Options:
  -h, --help  Show this help
`;

const [command] = process.argv.slice(2);
const log = (line: string) => process.stderr.write(`${line}\n`);

if (command === "--help" || command === "-h") {
  process.stdout.write(HELP);
} else if (command === "gate") {
  process.exitCode = await gateJob(process.env, log);
} else if (command === "implement") {
  process.exitCode = await implementJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "publish") {
  process.exitCode = await publishJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "report") {
  process.exitCode = await reportJob({ environment: process.env, folder: process.cwd(), log });
} else {
  if (command === undefined) {
    process.stderr.write(`Error: no command given.\n\n${HELP}`);
  } else if (isCommandName(command)) {
    process.stderr.write(`Error: "${command}" is not implemented yet.\n`);
  } else {
    process.stderr.write(
      `Error: unknown command "${command}". Run "forge --help" to see the commands.\n`,
    );
  }
  process.exitCode = 2;
}
