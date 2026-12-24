import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import type { Plan } from "../core/plan.js";
import { partsIn, type Spec, specPath, specText } from "../core/spec.js";
import type { Api } from "./api.js";
import { type Base, openPull, readText } from "./repo-files.js";
import { readWorkBase } from "./setup.js";

export type SpecState = {
  path: string;
  /** The text in the repo, or what a pull request would add. */
  text: string;
  /** Only a person can make it "merged". */
  state: "new" | "open" | "merged";
  /** The pull request that waits for a person. */
  pull?: { number: number; url: string } | undefined;
  /** The file on the branch where the work happens. */
  url: string;
  parts: string[];
};

const pullsSchema = z.array(
  z.object({
    number: z.int().positive(),
    html_url: z.url(),
    head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  }),
);

type WithSpec = Plan & { spec: Spec };
const hasSpec = (plan: Plan): plan is WithSpec => plan.spec !== undefined;

/** Where the spec of a plan is, if the plan has one. Only reads. */
export async function readSpec(api: Api, repo: string, plan: Plan): Promise<SpecState | undefined> {
  return hasSpec(plan) ? (await look(api, repo, plan)).state : undefined;
}

async function look(
  api: Api,
  repo: string,
  plan: WithSpec,
): Promise<{ base: Base; state: SpecState }> {
  const { name } = plan.spec;
  const path = specPath(name);
  const base = await readWorkBase(api, repo);
  const merged = await readText(api, repo, base.sha, path);
  const branch = base.branch.split("/").map(encodeURIComponent).join("/");
  const url = `https://github.com/${repo}/blob/${branch}/${path}`;
  const text = merged ?? specText(plan);
  const known = { path, text, url, parts: partsIn(text).map(({ key }) => key) };
  if (merged !== undefined) return { base, state: { ...known, state: "merged" } };
  const pulls = await api.get(`repos/${repo}/pulls?state=open&per_page=100`, pullsSchema);
  const found = pulls.find(
    ({ head }) =>
      head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
      head.ref.replace(/-[0-9a-f]{10}$/, "") === `forge-ui/spec-${name}`,
  );
  const pull = found && { number: found.number, url: found.html_url };
  return { base, state: { ...known, state: found ? "open" : "new", pull } };
}

/** Opens the draft pull request that adds the spec. A person reads and merges it. */
export async function openSpec(api: Api, repo: string, plan: Plan) {
  if (!hasSpec(plan)) {
    throw new ExplainedError('The plan has no "spec". Ask your agent to add one.');
  }
  const { base, state } = await look(api, repo, plan);
  if (state.state !== "new") {
    const where = state.pull ? `in #${state.pull.number}` : `on \`${base.branch}\``;
    throw new ExplainedError(`${state.path} is ${where} already. Check the plan again.`);
  }
  return openPull(api, repo, {
    base,
    files: [{ path: state.path, content: state.text }],
    name: `spec-${plan.spec.name}`,
    title: `Add the spec ${plan.spec.name}`,
    body: "Made from a plan with the local page of Forge.\n\nRead it and change what is not right, here or on the branch. Forge creates the stories only after you merge it.",
    draft: true,
  });
}

/** The spec that a person approved. Rejects when nobody did, or when a story is not in it. */
export async function approvedSpec(
  api: Api,
  repo: string,
  plan: Plan,
): Promise<SpecState | undefined> {
  const spec = await readSpec(api, repo, plan);
  if (!spec) return undefined;
  if (spec.state !== "merged") {
    const how = spec.pull ? `Merge #${spec.pull.number}` : "Open its pull request, merge it";
    throw new ExplainedError(
      `${spec.path} is not merged, so no story can be created from it. ${how} and try again.`,
    );
  }
  const wrong = plan.stories.find(({ part }) => !part || !spec.parts.includes(part));
  if (wrong) {
    throw new ExplainedError(
      `The story ${wrong.key} is for the part "${wrong.part}", and ${spec.path} in the repo has only ${spec.parts.join(", ") || "no parts"}. Correct "part" in the plan.`,
    );
  }
  return spec;
}
