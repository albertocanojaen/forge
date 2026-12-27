import { parse } from "yaml";
import { z } from "zod";
import { allowsNode, missingJunit } from "../core/advice.js";
import { ConfigError } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import { type Api, NoAccessError } from "./api.js";
import type { Check } from "./checks.js";
import { findUpdate } from "./harness.js";
import { createLabels } from "./new-repo.js";
import { readText } from "./repo-files.js";
import { openSettings, packagesAt, readSettings } from "./setup.js";

type Repo = { name: string; owner: { type: string; login?: string | undefined }; hidden: boolean };
type Look = () => Promise<Check | undefined>;

/** What Forge looks at besides its own needs. It says nothing when it cannot tell. */
export async function readMoreChecks(
  api: Api,
  repo: Repo,
  workflows: { path: string; text: string }[],
): Promise<Check[]> {
  const looks: Look[] = [
    () => checkRuns(api, repo.name, workflows),
    () => checkTests(api, repo.name),
    () => checkNode(api, repo.name),
    () => checkPlan(api, repo),
    () => checkPeople(api, repo),
    () => checkHarness(api, repo.name),
  ];
  const all = await Promise.all(
    looks.map((look) =>
      look().catch((error) => {
        if (error instanceof ExplainedError || error instanceof ConfigError) return undefined;
        throw error;
      }),
    ),
  );
  return all.flatMap((one) => one ?? []);
}

const triggerSchema = z.object({
  on: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]),
});
function startsWithPull(text: string): boolean {
  try {
    const { on } = triggerSchema.parse(parse(text));
    return (typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on)).includes(
      "pull_request",
    );
  } catch {
    return false;
  }
}

/** An account can have Actions switched on, and still GitHub runs nothing. */
async function checkRuns(
  api: Api,
  repo: string,
  workflows: { path: string; text: string }[],
): Promise<Check | undefined> {
  const at = `repos/${repo}`;
  const { workflow_runs: runs } = await api.get(
    `${at}/actions/runs?per_page=1`,
    z.object({ workflow_runs: z.array(z.unknown()) }),
  );
  const area = "Actions";
  if (runs.length > 0) {
    return { area, name: "GitHub Actions has run in this repo", state: "ok", help: "" };
  }
  const paths = workflows.filter(({ text }) => startsWithPull(text)).map(({ path }) => path);
  if (paths.length === 0) return undefined;
  const [{ workflows: known }, [pull]] = await Promise.all([
    api.get(
      `${at}/actions/workflows?per_page=100`,
      z.object({ workflows: z.array(z.object({ path: z.string(), created_at: z.string() })) }),
    ),
    api.get(
      `${at}/pulls?state=all&sort=created&direction=desc&per_page=1`,
      z.array(z.object({ created_at: z.string(), user: z.object({ type: z.string() }) })),
    ),
  ]);
  const since = known
    .filter(({ path }) => paths.includes(path))
    .map((one) => Date.parse(one.created_at));
  // GitHub starts nothing for a pull request of a bot.
  if (!pull || pull.user.type === "Bot") return undefined;
  if (!since.some((time) => time < Date.parse(pull.created_at))) return undefined;
  return {
    area,
    name: "GitHub Actions has never run here, but a pull request should have started it",
    state: "missing",
    help: "Then no story runs either. Look for a message about billing or Actions in your account and at the top of the Actions page.",
    url: `https://github.com/${repo}/actions`,
  };
}

async function readTests(api: Api, repo: string) {
  const settings = await readSettings(api, repo);
  const packages = await packagesAt(api, repo, settings.base.sha);
  return { settings, missing: missingJunit(settings.values.app, packages) };
}

async function checkTests(api: Api, repo: string): Promise<Check> {
  const { missing } = await readTests(api, repo);
  if (missing.length === 0) {
    return { area: "Tests", name: "Forge reads the tests that it found", state: "ok", help: "" };
  }
  return {
    area: "Tests",
    name: `\`app.junit\` in \`forge.yml\` does not name ${missing.map((path) => `\`${path}\``).join(", ")}`,
    state: "missing",
    help: "Tests in a file that is not there prove nothing.",
    fix: { id: "junit", label: "Open a pull request" },
  };
}

async function checkNode(api: Api, repo: string): Promise<Check | undefined> {
  const { base } = await readSettings(api, repo);
  const schema = z.object({ engines: z.object({ node: z.string().optional() }).optional() });
  const text = await readText(api, repo, base.sha, "package.json");
  let range: string | undefined;
  try {
    range = schema.parse(JSON.parse(text ?? "{}")).engines?.node;
  } catch {
    return undefined;
  }
  const good = range === undefined || allowsNode(range);
  if (good) return { area: "Tests", name: "`package.json` accepts Node 24", state: "ok", help: "" };
  return {
    area: "Tests",
    name: `\`package.json\` wants Node \`${range}\``,
    state: "look",
    help: "Forge uses Node 24. Check that your tests run on it, and change `engines` then.",
  };
}

const planSchema = z.object({
  login: z.string(),
  plan: z.object({ name: z.string() }).optional(),
});

async function checkPlan(api: Api, { owner, hidden }: Repo): Promise<Check | undefined> {
  if (!hidden || !owner.login) return undefined;
  const place = owner.type === "Organization" ? `orgs/${owner.login}` : "user";
  const { login, plan } = await api.get(place, planSchema);
  // Another person can own it, and only they see their plan.
  if (login !== owner.login || !plan) return undefined;
  if (plan.name !== "free") {
    const name = "The GitHub plan has draft pull requests for private repos";
    return { area: "Access", name, state: "ok", help: "" };
  }
  return {
    area: "Access",
    name: "GitHub Free has no draft pull requests and no branch rules for private repos",
    state: "look",
    help: "GitHub does not stop a merge without a review here. Read each pull request before you merge it. A public repo or a paid plan has both.",
    url: "https://github.com/settings/billing",
  };
}

async function checkPeople(api: Api, { name: repo, hidden }: Repo): Promise<Check> {
  const all = await api.get(
    `repos/${repo}/collaborators?per_page=100`,
    z.array(
      z.object({ login: z.string(), permissions: z.object({ push: z.boolean() }).optional() }),
    ),
  );
  const people = all.filter(({ permissions }) => permissions?.push).map(({ login }) => login);
  const area = "Access";
  if (hidden && people.length <= 1) {
    return { area, name: "Only you can change the issues", state: "ok", help: "" };
  }
  const names = people.slice(0, 10).map((login) => `\`${login}\``);
  const more = people.length - names.length;
  return {
    area,
    name: hidden
      ? `${people.length} people can change every issue`
      : "This repo is public, so everybody can write an issue",
    state: "look",
    help: `The text of an issue goes to the agent, and could make it leak the model key. Read an issue before you start it. With write access: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
    url: `https://github.com/${repo}/settings/access`,
  };
}

/** A repo without bundles does not need any, so it says nothing there. */
async function checkHarness(api: Api, repo: string): Promise<Check | undefined> {
  const update = await findUpdate(api, repo);
  if (!update) return undefined;
  const { has, version } = update;
  return {
    area: "Harness",
    name: `Version ${version} of the harness is there. This repo has ${has || "another one"}`,
    state: "look",
    help: "Your agents work with the older skills and rules until you take it. Look at each file first, and then open a pull request.",
    page: "config/harness",
  };
}

/** Does what a check asks for, with the login of the person who clicked. */
export async function fixCheck(
  api: Api,
  repo: string,
  id: NonNullable<Check["fix"]>["id"],
): Promise<{ number: number; url: string } | undefined> {
  if (id === "junit") {
    const { settings, missing } = await readTests(api, repo);
    if (missing.length === 0) {
      throw new ExplainedError("`forge.yml` names all of these files now. Check again.");
    }
    const { base, values } = settings;
    const junit = [...[values.app.junit].flat(), ...missing];
    return openSettings(api, repo, { base, values: { ...values, app: { ...values.app, junit } } });
  }
  try {
    if (id === "labels") {
      await createLabels(api, repo);
      return undefined;
    }
    const path = `repos/${repo}/actions/permissions/workflow`;
    // The other value stays as it is.
    const schema = z.object({ default_workflow_permissions: z.enum(["read", "write"]) });
    const old = await api.get(path, schema);
    await api.put(path, z.unknown(), { ...old, can_approve_pull_request_reviews: true });
    return undefined;
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error;
    throw new ExplainedError(
      `Your login may not change this in ${repo}. Ask a person who is admin there.`,
    );
  }
}
