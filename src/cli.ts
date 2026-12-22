#!/usr/bin/env node
import { COMMANDS, isCommandName } from "./core/commands.js";
import { gateJob } from "./github/gate-job.js";

const HELP = `Usage: forge <command>

Commands:
${Object.entries(COMMANDS)
  .map(([name, description]) => `  ${name.padEnd(10)} ${description}`)
  .join("\n")}

Options:
  -h, --help  Show this help
`;

const [command] = process.argv.slice(2);

if (command === "--help" || command === "-h") {
  process.stdout.write(HELP);
} else if (command === "gate") {
  process.exitCode = await gateJob(process.env, (line) => process.stderr.write(`${line}\n`));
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
