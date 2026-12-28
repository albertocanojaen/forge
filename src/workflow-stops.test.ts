import { expect, it } from "vitest";
import { OWN_HEAD, runWorkflow, type Scenario } from "./workflow.fake.js";

const crash = `console.error("Error: boom\\n    at run (/x/a.js:1:2)\\n\\n" + process.env.HOME);
process.exit(1);`;
const protectedChange = `require("node:fs").mkdirSync(".github");
require("node:fs").writeFileSync(".github/x.yml", "x");
console.log('{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0}');`;

const crashInPublish = `if (process.env.GIT_DIR?.includes("forge-publish-")) { ${crash} }
const env = { ...process.env, PATH: process.env.PATH.split(":").slice(1).join(":") };
const options = { env, stdio: "inherit" };
process.exit(require("node:child_process").spawnSync("git", process.argv.slice(2), options).status);`;

it.each<[string, Scenario, string, string]>([
  ["build fails", { programs: { pnpm: crash } }, "build", "could not read why"],
  ["the gate refuses", { permission: "read" }, "gate", "only people with write access"],
  ["the base branch is gone", { config: "base_branch: x" }, "gate", "`x` of `base_branch`"],
  [
    "the open PR goes to another base",
    { pulls: [{ number: 41, base: { ref: "staging" }, head: OWN_HEAD }] },
    "gate",
    "#41 of `forge/issue-9` goes to `staging`",
  ],
  ["the agent crashes", { programs: { claude: crash } }, "implement", "stopped with an error"],
  ["the patch is refused", { programs: { claude: protectedChange } }, "publish", "is protected"],
  ["publish crashes", { programs: { git: crashInPublish } }, "publish", "before it could say why"],
  ["the tests are cancelled", { cancel: "verify" }, "verify", "cancelled, or the job reached"],
  ["a job is cancelled", { cancel: "implement" }, "implement", "cancelled, or the job reached"],
  [
    "the reason is gone",
    { permission: "read", lose: "gate-failure" },
    "gate",
    "could not read why",
  ],
  ["Forge is gone", { permission: "read", lose: "forge-cli" }, "gate", "could not read why"],
  ["only the report fails", { lose: "forge-cli" }, "report", "could not read why"],
])(
  "AC1 AC2 leaves one comment and the label when %s",
  async (_name, scenario, job, reason) => {
    const { writes, bodies } = await runWorkflow(scenario);
    const issue = writes.flatMap((url, i) => (url.includes("/issues/") ? [[url, bodies[i]]] : []));
    expect(issue.sort()).toEqual([
      ["POST /repos/o/r/issues/9/comments", { body: expect.stringContaining(reason) }],
      ["POST /repos/o/r/issues/9/labels", { labels: ["forge:blocked"] }],
    ]);
    const comment = JSON.stringify(issue);
    expect(comment).toContain(`Forge stopped in the job \`${job}\``);
    expect(comment).toMatch(
      /Next step:.*remove the label `forge:ready` from this issue and add it/,
    );
    expect(comment).toMatch(/\(file:[^)]*\/o\/r\/actions\/runs\/77\/attempts\/2\)/);
    expect(comment).not.toMatch(/boom|a\.js|forge-implement-|secret-/);
  },
  60_000,
);
