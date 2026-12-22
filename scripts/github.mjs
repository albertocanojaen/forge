// Shared helpers for plan.mjs and board.mjs. They call the GitHub CLI, so they use your own login.
import { execFileSync } from "node:child_process";

export const PROJECT_TITLE = "Forge MVP";
// Name, color and meaning of each column, in the order a task moves through them.
export const STATUSES = [
  ["Todo", "GRAY", "Not started"],
  ["Blocked", "RED", "Waits for a person; the last comment says for what"],
  ["In Progress", "YELLOW", "An agent or a person is working on it"],
  ["In Review", "BLUE", "The PR is open and its checks pass"],
  ["Done", "GREEN", "The PR is merged and the issue is closed"],
];

export function fail(message) {
  console.error(`\nError: ${message}`);
  process.exit(1);
}

export function gh(args, input) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch (error) {
    if (error.code === "ENOENT") fail("The GitHub CLI is not installed. Get it from https://cli.github.com");
    const detail = (error.stderr || error.message).trim();
    const hint = /project.*scope|scopes?.*project/is.test(detail) ? "\nRun: gh auth refresh -s project" : /auth|401/i.test(detail) ? "\nRun: gh auth login" : "";
    fail(`gh ${args.slice(0, 3).join(" ")} failed.\n${detail}${hint}\nNothing is lost: fix it and run the same command again.`);
  }
}
export const ghJson = (args, input) => JSON.parse(gh(args, input) || "null");

export function graphql(query, variables) {
  return ghJson(["api", "graphql", "--input", "-"], JSON.stringify({ query, variables })).data;
}

export function findProject(owner, title) {
  return ghJson(["project", "list", "--owner", owner, "--limit", "200", "--format", "json"]).projects.find((entry) => entry.title === title);
}
export const readFields = (owner, number) => ghJson(["project", "field-list", String(number), "--owner", owner, "--limit", "100", "--format", "json"]).fields;
export const readItems = (owner, number) => ghJson(["project", "item-list", String(number), "--owner", owner, "--limit", "1000", "--format", "json"]).items;

export function setField(project, fields, itemId, fieldName, value) {
  const field = fields.find((entry) => entry.name === fieldName);
  const option = field?.options?.find((entry) => entry.name === value);
  if (!option) fail(`The project has no "${value}" in the field ${fieldName}. Run scripts/plan.mjs again to add it.`);
  gh(["project", "item-edit", "--id", itemId, "--project-id", project.id, "--field-id", field.id, "--single-select-option-id", option.id]);
}

// Adds the missing columns. GitHub replaces the whole list, so existing options go back with
// their ids; without the id, every card would lose its status.
export function ensureStatuses(projectId) {
  const { node } = graphql(
    `query($id: ID!) { node(id: $id) { ... on ProjectV2 { field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name color description } } } } } }`,
    { id: projectId },
  );
  const { id: fieldId, options } = node.field;
  if (STATUSES.every(([name]) => options.some((option) => option.name === name))) return;
  const wanted = STATUSES.map(([name, color, description]) => options.find((option) => option.name === name) ?? { name, color, description });
  const extra = options.filter((option) => !STATUSES.some(([name]) => name === option.name));
  graphql(
    `mutation($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) { updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $options }) { clientMutationId } }`,
    { fieldId, options: [...wanted, ...extra] },
  );
}
