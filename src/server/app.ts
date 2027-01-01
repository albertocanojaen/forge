import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { CONNECTION_AGENTS, type Connections } from "../agent/connections.js";
import type { PlanEntry } from "../agent/plans.js";
import { isAsk } from "../agent/plans.js";
import { AGENT_IDS, DRAFT, TEMPLATE, type Terminals } from "../agent/terminal.js";
import { ASK_AGENTS, type AskAgent } from "../core/ask.js";
import { type Autopilot, autopilotSchema } from "../core/autopilot.js";
import type { Budget } from "../core/budget.js";
import { ConfigError, EFFORTS, RUNTIMES, startSetupSchema } from "../core/config.js";
import { grantSchema } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { OPEN_KINDS } from "../core/follow-up.js";
import { choiceSchema } from "../core/harness.js";
import { isReadyName, newTemplateSchema } from "../core/harness-templates.js";
import { KINDS } from "../core/kind.js";
import { MAX_MESSAGE } from "../core/messages.js";
import { MODEL_PARTS } from "../core/model-advice.js";
import {
  issueForAgent,
  PLAN_PROMPT,
  parsePlan,
  startSchema as projectStart,
  refinePrompt,
} from "../core/plan.js";
import { RUNNERS } from "../core/runner.js";
import type { SessionNumbers } from "../core/sessions.js";
import type { Story } from "../core/stories.js";
import type { Updater } from "../core/version.js";
import type { Service, ServiceState } from "../daemon/service.js";
import { type Api, TooManyError } from "../github/api.js";
import { canWrite, type Decision, decide } from "../github/autopilot.js";
import { readBudget } from "../github/budget.js";
import { readChecks } from "../github/checks.js";
import { readContext } from "../github/context.js";
import { openDesign, readDesign } from "../github/design.js";
import { readInfrastructure } from "../github/environments.js";
import { explainCommands, explainFailure } from "../github/failed-checks.js";
import { contentOf, readBranches, readFile, readTree } from "../github/files.js";
import { createFollowUps, createIdea, draftFollowUps } from "../github/follow-up.js";
import { openHarness, previewHarness, readHarness } from "../github/harness.js";
import { readInsights } from "../github/insights.js";
import { readKeys } from "../github/keys.js";
import { blockerOf, mergePull, openRelease, readMerges, setDraft } from "../github/merges.js";
import { readModelAdvice } from "../github/model-advice.js";
import { fixCheck } from "../github/more-checks.js";
import { createStories, type Progress, readProgress, reviewPlan } from "../github/plan.js";
import { createRefined, readIssue, replaceIssue, reviewRefined } from "../github/refine.js";
import { readChoice } from "../github/replay.js";
import { readChanged, readChat, readSteps, writeMessage } from "../github/session.js";
import {
  agentChoices,
  openModel,
  openSettings,
  openSetup,
  type Package,
  readSettings,
  readSetup,
} from "../github/setup.js";
import { openSpec } from "../github/spec.js";
import { createStarter, type Group, type StartResult } from "../github/starter.js";
import { createStoryReader } from "../github/stories.js";
import type { LocalDesk } from "../local/desk.js";
import type { UnattendedHere } from "../local/unattended.js";
import type { Asker } from "./ask.js";
import type { Projects } from "./new-project.js";
import { createPulse } from "./pulse.js";
import { type RepoList, repoName, workspaceSchema } from "./repo-list.js";
import type { TemplateMaker } from "./template-maker.js";

/** The files of the built page, by their path, such as "assets/index.js". */
export type PageFiles = ReadonlyMap<string, { type: string; body: Uint8Array<ArrayBuffer> }>;

export type AppOptions = {
  /** Changes with every start. It is the first part of every path. */
  token: string;
  /** Only known after the start, because the port can be any free one. */
  port: () => number;
  page: PageFiles;
  repos: RepoList;
  api: Api;
  /** What this Forge writes in a repo. */
  own: Package;
  /** What `forge daemon` installed. */
  service: Service;
  /** Looks for a newer Forge. */
  updater: Updater;
  /** The agents that a person talks to on the page. */
  terminals: Terminals;
  /** Their logins to Notion. */
  connections: Connections;
  projects: Projects;
  maker: TemplateMaker;
  /** Starts an agent on a whole workspace. */
  asker: Asker;
  /** Asks an app if it is there. */
  pulse?: ReturnType<typeof createPulse> | undefined;
  /** The stories that run on this computer. */
  local: LocalDesk;
  /** The stories that start here by themselves. */
  unattended: UnattendedHere;
  /** Reads the sessions of Claude Code on this computer, only for a repo where that is on. */
  sessions: (repo: string, since: number) => Promise<SessionNumbers & { skipped: number }>;
  /** The variables of this computer. The page gets only if one is there. */
  environment: NodeJS.ProcessEnv;
  log: (line: string) => void;
};

/** Longer than the page offers it. */
const UNDO_MS = 60_000;

const availableSchema = z.array(
  z.object({ full_name: repoName, private: z.boolean(), archived: z.boolean() }),
);

const baseSchema = z.strictObject({
  branch: z.string().min(1),
  sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
});
const setupSchema = z.strictObject({
  base: baseSchema,
  paths: z.array(z.string()),
  work: z.string().optional(),
});
// The rules for the values are those of `editKit`, whose messages say what is wrong.
const designSchema = z.strictObject({
  digest: z.string(),
  changes: z.record(z.string(), z.string()),
});
// Only the types. The rules are those of `forge.yml`, whose messages say what is wrong.
const chosenAgent = z.discriminatedUnion("runtime", [
  z.strictObject({
    runtime: z.literal("claude-code"),
    model: z.string(),
    effort: z.enum(EFFORTS).optional(),
    max_turns: z.number(),
    max_usd: z.number(),
    timeout_minutes: z.number(),
  }),
  z.strictObject({
    runtime: z.literal("copilot"),
    model: z.string(),
    max_credits: z.number(),
    timeout_minutes: z.number(),
  }),
  z.strictObject({
    runtime: z.literal("opencode"),
    model: z.string(),
    max_steps: z.number(),
    timeout_minutes: z.number(),
  }),
  z.strictObject({
    runtime: z.literal("codex"),
    model: z.string(),
    max_tokens: z.number(),
    timeout_minutes: z.number(),
  }),
]);
const settingsSchema = z.strictObject({
  base: baseSchema,
  values: z.strictObject({
    agent: chosenAgent,
    other_agents: z.array(chosenAgent).optional(),
    app: z.strictObject({
      install: z.string(),
      test: z.string(),
      junit: z.union([z.string(), z.array(z.string())]),
      screenshots: z.string(),
      checks: z.array(z.string()),
    }),
    forgedev: z
      .strictObject({ choice: z.enum(["me", "automatic"]), trials: z.boolean() })
      .optional(),
  }),
});

const effortSchema = z.enum(EFFORTS).nullable();
const modelSchema = z.strictObject({
  part: z.enum(MODEL_PARTS),
  from: z.strictObject({ model: z.string(), effort: effortSchema }),
  to: z.strictObject({ model: z.string(), effort: effortSchema.optional() }),
});

const wishSchema = z.strictObject({
  base: baseSchema,
  commit: baseSchema.shape.sha,
  // Only a repo, because the page must not read a folder of this computer.
  choice: choiceSchema.extend({ source: repoName }),
});
const harnessSchema = wishSchema.extend({ replace: z.array(z.string()) });

/** `unchecked` when the person said yes to a merge without checks. */
const mergeSchema = z.strictObject({
  sha: z.string(),
  unchecked: z.boolean().optional(),
  open: z.array(z.string()).optional(),
});
const fixSchema = z.strictObject({ id: z.enum(["labels", "actions", "junit"]) });
/** Only after the person read what a local run means. */
const aloneSchema = autopilotSchema
  .pick({ max_per_day: true })
  .extend({ confirmed: z.literal(true) });
const allowSchema = z.strictObject({
  max_usd: grantSchema.shape.max_usd,
  confirmed: z.literal(true),
});
const nameSchema = z.strictObject({ name: z.string() });
const saveSchema = z.strictObject({ workspace: workspaceSchema, was: z.string().optional() });

export type ListedPlan = PlanEntry & { progress?: Progress | undefined };
/** The service, and how many stories may run on this computer at once. */
export type Background = ServiceState & {
  log: string;
  /** `room` is how many fit in its memory and processors. */
  workers: { now: number; room: number };
};
export type AutopilotState = Partial<Decision> & {
  settings?: Autopilot | undefined;
  /** The open milestones to choose from. */
  goals: string[];
  /** Without the service, nothing starts. */
  service: boolean;
  /** Why Forge cannot say more. */
  error?: string;
};
/** Without `budget` the group has none. */
export type GroupBudget = { budget?: Budget | undefined };
/** Without `numbers` it is off. */
export type OwnSessions = { numbers?: SessionNumbers & { skipped: number } };
export type RepoStories = { repo: string; stories: Story[]; error?: string };

const daysSchema = z.coerce.number().int().min(1).max(365);
/** Of the text that a person read. */
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const startSchema = z.strictObject({
  stories: z
    .array(
      z.strictObject({
        repo: repoName,
        number: z.int().positive(),
        digest,
        setup: startSetupSchema.omit({ by: true }).optional(),
        kind: z.enum(KINDS).optional(),
        /** The page said that `setup` is a trial. */
        trial: z.boolean().optional(),
        /** For this computer: what the person saw of the run. */
        here: digest.optional(),
      }),
    )
    .min(1)
    .max(20),
});

/** The first try may have cost its whole limit, so a person has to say yes to another one. */
const paySchema = z.strictObject({ confirmed: z.literal(true) });
const sendSchema = z.strictObject({ patch: digest, normal: z.boolean().optional() });

const followUpSchema = z.strictObject({
  choices: z
    .array(
      z.strictObject({
        id: z.string().regex(/^AC[1-9]\d*$/),
        kind: z.enum(OPEN_KINDS),
        after: z.int().positive().optional(),
      }),
    )
    .min(1),
  /** Without it, the page only shows the text. */
  create: z.boolean(),
});
const ideaSchema = z.strictObject({ text: z.string().trim().min(1).max(5_000) });
const messageSchema = z.strictObject({
  text: z.string().trim().max(MAX_MESSAGE, `Use at most ${MAX_MESSAGE} characters.`),
  /** Other words for some criteria, by their id. */
  criteria: z
    .record(
      z.string().regex(/^AC[1-9]\d*$/),
      z.string().trim().min(1, "Write each criterion.").max(5_000),
    )
    .default({}),
  digest,
  start: z.boolean(),
  /** Another agent than the default one, for the next run. */
  setup: startSetupSchema.omit({ by: true }).optional(),
});

const autopilotChoice = autopilotSchema.pick({
  goal: true,
  max_per_day: true,
  max_open_pulls: true,
});
const approveSchema = z.strictObject({ number: z.int().positive(), digest });
const goalsSchema = z.array(z.object({ title: z.string() }));
const planSchema = z.strictObject({ text: z.string() });
const createSchema = z.strictObject({
  text: z.string(),
  keys: z.array(z.string()).min(1),
  /** Who runs a story, by its key. */
  runners: z.record(z.string(), z.enum(RUNNERS)).optional(),
});
const replaceSchema = z.strictObject({ text: z.string(), digest });

const projectSchema = z.strictObject({
  text: z.string(),
  owner: z.string(),
  private: z.boolean(),
  /** Where its repos go. Without it, they get a new workspace with the name of the project. */
  workspace: workspaceSchema.shape.name.optional(),
  /** Which of the drafts it is from. */
  plan: z.int().positive().default(1),
  bundles: z
    .strictObject({
      commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
      repos: z.record(z.string(), z.array(z.string())),
    })
    .optional(),
});
const templateSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{64}$/),
  plan: z.int().positive(),
  owner: z.string(),
  name: z
    .string()
    .max(100)
    .regex(/^(?!\.{1,2}$)[\w.-]+$/, 'Use letters, digits, ".", "_" and "-" in the name.'),
  private: z.boolean(),
});
const titleSchema = z.strictObject({ title: z.string() });
const planChange = z.strictObject({
  title: z.string().optional(),
  done: z.boolean().optional(),
  start: projectStart.nullable().optional(),
});
const side = z.int().min(2).max(1000);
const sizeSchema = z.strictObject({ cols: side, rows: side });
const agentSchema = sizeSchema.extend({ agent: z.enum(AGENT_IDS) });
const askSchema = sizeSchema.extend({
  agent: z.enum(Object.keys(ASK_AGENTS) as [AskAgent, ...AskAgent[]]),
  digest,
});
const connectSchema = z.strictObject({ agent: z.enum(CONNECTION_AGENTS) });
const keysSchema = z.strictObject({ data: z.string().max(1_000_000) });

const HEADERS = {
  // The terminal writes its own styles into the page. Scripts can only be files of Forge.
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  // The token is in the address.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** Same time for every wrong token, so nobody can find it one character at a time. */
const same = (a: string, b: string) => {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
};

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The app of `forge ui`. Nothing is answered before the three checks at the top. */
export function createApp({
  token,
  port,
  page,
  repos,
  api,
  own,
  service,
  updater,
  terminals,
  connections,
  projects,
  maker,
  asker,
  pulse = createPulse(),
  local,
  unattended,
  sessions,
  environment,
  log,
}: AppOptions) {
  const app = new Hono();
  const starter = createStarter({ api, here: local.working, spent: local.spent });
  const stories = createStoryReader(api);

  const refuse = (c: Context, why: string) =>
    c.json({ error: `${why} Open the address that "forge ui" printed.` }, 403, HEADERS);
  app.use(async (c, next) => {
    const hosts = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    // Another site can point its own name at this computer, but then the host is that name.
    const host = c.req.header("host") ?? "";
    if (!hosts.includes(host)) return refuse(c, "This is not the address of Forge.");
    const origin = c.req.header("origin");
    if (origin !== undefined && origin !== `http://${host}`)
      return refuse(c, "This request comes from another page.");
    if (!same(c.req.path.split("/")[1] ?? "", token))
      return refuse(c, "The address has no token, or one of an earlier start.");
    await next();
    if (c.req.method !== "GET") stories.forget();
    for (const [name, value] of Object.entries(HEADERS)) c.header(name, value);
  });

  app.onError((error, c) => {
    if (error instanceof TooManyError)
      return c.json({ error: error.message, wait: error.seconds }, 502, HEADERS);
    if (error instanceof ExplainedError || error instanceof ConfigError)
      return c.json({ error: error.message }, 502, HEADERS);
    // As JSON, so its text cannot send commands to the terminal.
    log(`Error: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
    const text = "Forge made a mistake. The terminal of `forge ui` says more.";
    return c.json({ error: text }, 500, HEADERS);
  });

  app.notFound((c) => c.json({ error: "There is nothing at this address." }, 404, HEADERS));

  const repoOf = (c: Context) => {
    const repo = repoName.safeParse(`${c.req.param("owner")}/${c.req.param("name")}`);
    if (repo.success) return repo.data;
    throw new ExplainedError('This is not the name of a repo. It looks like "owner/name".');
  };
  app.get("/:token/api/repos", (c) => c.json({ repos: repos.read() }));
  app.put("/:token/api/repos/:owner/:name", (c) =>
    c.json({ repos: repos.add(repoOf(c), c.req.query("workspace")) }),
  );
  /** What a person can still take back. It is only for a mistake that they see at once. */
  const undos = new Map<string, { until: number; run: () => void }>();
  const undoable = (run: () => void): string => {
    for (const [id, { until }] of undos) if (until < Date.now()) undos.delete(id);
    const id = randomUUID();
    undos.set(id, { until: Date.now() + UNDO_MS, run });
    return id;
  };
  app.post("/:token/api/undo", async (c) => {
    const { id } = await bodyOf(c, z.strictObject({ id: z.string() }));
    const found = undos.get(id);
    undos.delete(id);
    if (!found || found.until < Date.now()) {
      throw new ExplainedError("It is too late to undo this. Make the change again by hand.");
    }
    found.run();
    return c.json({});
  });
  app.delete("/:token/api/repos/:owner/:name", (c) => {
    const repo = repoOf(c);
    const before = repos.before();
    return c.json({ repos: repos.remove(repo), undo: undoable(() => before.repo(repo)) });
  });
  app.get("/:token/api/available", async (c) => {
    // The repos with the newest work, which is enough to choose from. Others can be typed.
    const found = await api.get("user/repos?sort=pushed&per_page=100", availableSchema);
    const open = found.filter(({ archived }) => !archived);
    return c.json({
      repos: open.map(({ full_name, private: hidden }) => ({ name: full_name, private: hidden })),
    });
  });
  app.get("/:token/api/repos/:owner/:name/stories", async (c) =>
    c.json({ stories: await stories.read(repoOf(c)) }),
  );

  /** In one answer, because the page asks for a workspace as long as a repo is without one. */
  const spaces = () => ({ workspaces: repos.workspaces(), free: repos.free() });
  app.get("/:token/api/agent-choices", (c) => c.json(agentChoices()));
  app.get("/:token/api/workspaces", (c) => c.json(spaces()));
  app.put("/:token/api/workspaces", async (c) => {
    const { was, workspace } = await bodyOf(c, saveSchema);
    repos.save(workspace, was);
    return c.json(spaces());
  });
  app.delete("/:token/api/workspaces", async (c) => {
    const { name } = await bodyOf(c, nameSchema);
    const before = repos.before();
    const undo = undoable(() => before.workspace(name));
    repos.drop(name);
    return c.json({ ...spaces(), undo });
  });
  const spaceOf = (c: Context) => {
    const name = c.req.query("workspace");
    const workspace = repos.workspaces().find((one) => one.name === name);
    if (workspace) return workspace;
    throw new ExplainedError("There is no such workspace. Reload the page.");
  };
  app.get("/:token/api/stories", async (c) => {
    const workspace = spaceOf(c);
    // One repo with a problem must not hide the others.
    const read = async (repo: string): Promise<RepoStories> => {
      try {
        return { repo, stories: await stories.read(repo) };
      } catch (error) {
        if (error instanceof ExplainedError) return { repo, stories: [], error: error.message };
        throw error;
      }
    };
    return c.json({ repos: await Promise.all(workspace.repos.map(read)) });
  });

  const daysOf = (c: Context) => {
    const days = daysSchema.safeParse(c.req.query("days"));
    if (days.success) return days.data;
    throw new ExplainedError("Choose a time from 1 to 365 days.");
  };
  app.get("/:token/api/insights", async (c) =>
    c.json(await readInsights(api, spaceOf(c).repos, daysOf(c), Date.now())),
  );
  app.get("/:token/api/repos/:owner/:name/insights", async (c) =>
    c.json(await readInsights(api, [repoOf(c)], daysOf(c), Date.now())),
  );

  app.get("/:token/api/model-advice", async (c) => {
    const { repos: group } = spaceOf(c);
    return c.json(await readModelAdvice(api, { group, shown: group }, Date.now()));
  });
  app.get("/:token/api/repos/:owner/:name/model-advice", async (c) => {
    const repo = repoOf(c);
    const { repos: group } = repos.groupOf(repo);
    return c.json(await readModelAdvice(api, { group, shown: [repo] }, Date.now()));
  });
  app.post("/:token/api/repos/:owner/:name/model-advice", async (c) =>
    c.json(await openModel(api, repoOf(c), await bodyOf(c, modelSchema))),
  );

  const budgetOf = async (group: Group) =>
    ({ budget: await readBudget(api, group, Date.now(), local.spent) }) satisfies GroupBudget;
  app.get("/:token/api/budget", async (c) => c.json(await budgetOf(spaceOf(c))));
  app.get("/:token/api/repos/:owner/:name/budget", async (c) =>
    c.json(await budgetOf(repos.groupOf(repoOf(c)))),
  );
  app.get("/:token/api/repos/:owner/:name/sessions", async (c) => {
    const repo = repoOf(c);
    if (!repos.countsSessions(repo)) return c.json({} satisfies OwnSessions);
    const numbers = await sessions(repo, Date.now() - daysOf(c) * 24 * 60 * 60 * 1_000);
    return c.json({ numbers } satisfies OwnSessions);
  });
  app.put("/:token/api/repos/:owner/:name/sessions", (c) => {
    const repo = repoOf(c);
    repos.groupOf(repo); // Says it when the repo is not in the list.
    repos.setSessions(repo, true);
    return c.json({});
  });
  app.delete("/:token/api/repos/:owner/:name/sessions", (c) => {
    repos.setSessions(repoOf(c), false);
    return c.json({});
  });

  app.get("/:token/api/backlog", async (c) => c.json(await starter.backlog(spaceOf(c))));
  app.get("/:token/api/repos/:owner/:name/backlog", async (c) => {
    const repo = repoOf(c);
    const { repos: found, ...counts } = await starter.backlog(repos.groupOf(repo));
    const same = (one: { repo: string }) => one.repo.toLowerCase() === repo.toLowerCase();
    return c.json({ repos: found.filter(same), ...counts });
  });
  app.post("/:token/api/start", async (c) => {
    const { stories } = await bodyOf(c, startSchema);
    const results: StartResult[] = [];
    for (const { repo, number, digest, here } of stories) {
      if (!here) continue;
      try {
        await local.start(repo, number, { text: digest, plan: here });
        results.push({ repo, number });
      } catch (error) {
        // The others can still start.
        if (!(error instanceof ExplainedError)) throw error;
        results.push({ repo, number, error: error.message });
      }
    }
    const inCi = stories.filter(({ here }) => !here);
    if (inCi.length > 0) results.push(...(await starter.start(inCi, repos.groupOf)));
    return c.json({ results });
  });
  app.post("/:token/api/repos/:owner/:name/stories/:number/stop", async (c) => {
    const number = z.coerce.number().int().positive().safeParse(c.req.param("number"));
    if (!number.success) return c.notFound();
    await starter.stop(repoOf(c), number.data);
    return c.json({});
  });

  const idIn = (c: Context, name: string) => {
    const id = z.coerce.number().int().positive().safeParse(c.req.param(name));
    if (id.success) return id.data;
    throw new ExplainedError("The address of this page is not right. Open the story again.");
  };
  app.get("/:token/api/repos/:owner/:name/runs/:run/steps", async (c) =>
    c.json({ steps: await readSteps(api, repoOf(c), idIn(c, "run")) }),
  );
  app.get("/:token/api/repos/:owner/:name/pulls/:pull/files", async (c) =>
    c.json(await readChanged(api, repoOf(c), idIn(c, "pull"))),
  );

  /** Only reads. A person sees the text and sends it, because code of the agent wrote a part of it. */
  app.get("/:token/api/repos/:owner/:name/pulls/:pull/failure", async (c) =>
    c.json({ text: await explainFailure(api, repoOf(c), idIn(c, "pull")) }),
  );

  /** The same for the commands of the project that failed in a run of Forge. */
  app.get("/:token/api/repos/:owner/:name/runs/:run/failure", async (c) =>
    c.json({ text: await explainCommands(api, repoOf(c), idIn(c, "run")) }),
  );

  const chatPath = "/:token/api/repos/:owner/:name/stories/:number/messages";
  app.get(chatPath, async (c) => c.json(await readChat(api, repoOf(c), idIn(c, "number"))));
  /** Without a text or a criterion, it only starts the next run. */
  app.post(chatPath, async (c) => {
    const [repo, number] = [repoOf(c), idIn(c, "number")];
    const { text, criteria, digest: seen, start, setup } = await bodyOf(c, messageSchema);
    const isNew = text || Object.keys(criteria).length > 0;
    const digest = isNew
      ? await writeMessage(api, repo, number, { text, criteria, digest: seen })
      : seen;
    if (!start) return c.json({});
    const [result] = await starter.start([{ repo, number, digest, setup }], repos.groupOf);
    return c.json({ error: result?.error });
  });

  /** What a person decides about the criteria that no test proves. */
  const storyPath = "/:token/api/repos/:owner/:name/stories/:number";
  const storyIn = async (c: Context) => {
    const number = idIn(c, "number");
    const story = (await stories.read(repoOf(c))).find((one) => one.number === number);
    if (story) return story;
    throw new ExplainedError(`#${number} is not one of the newest stories. Do this on GitHub.`);
  };
  app.post(`${storyPath}/follow-ups`, async (c) => {
    const { choices, create } = await bodyOf(c, followUpSchema);
    const story = await storyIn(c);
    if (!create) return c.json({ drafts: await draftFollowUps(api, repoOf(c), story, choices) });
    return c.json({ made: await createFollowUps(api, repoOf(c), story, choices) });
  });
  app.post(`${storyPath}/ideas`, async (c) => {
    const { text } = await bodyOf(c, ideaSchema);
    return c.json(await createIdea(api, repoOf(c), await storyIn(c), text));
  });

  app.get("/:token/api/daemon", async (c) => {
    const state = await service.state();
    const log = state.installed ? await service.log(200) : "";
    const workers = { now: repos.workers(), room: local.room() };
    return c.json({ ...state, log, workers } satisfies Background);
  });
  app.put("/:token/api/daemon/workers", async (c) => {
    const { workers } = await bodyOf(c, z.strictObject({ workers: z.int().min(1).max(16) }));
    repos.setWorkers(workers);
    return c.json({});
  });
  app.post("/:token/api/daemon/restart", async (c) => {
    updater.requireQuiet();
    await updater.restart();
    return c.json({});
  });
  app.get("/:token/api/version", async (c) => c.json(await updater.look()));
  let updating = false;
  app.post("/:token/api/version", async (c) => {
    const { version } = await bodyOf(c, z.strictObject({ version: z.string() }));
    if (updating) throw new ExplainedError("An update runs already. Wait for its end.");
    updating = true;
    try {
      // The page may be old, and only what it can show now may be installed.
      if (version !== (await updater.newest())) {
        throw new ExplainedError(`${version} is not the newest version any more. Look again.`);
      }
      await updater.update(version);
      return c.json(await updater.look());
    } finally {
      updating = false;
    }
  });
  for (const action of ["start", "stop"] as const) {
    app.post(`/:token/api/daemon/${action}`, async (c) => {
      await service.change(action);
      return c.json({});
    });
  }

  /** Checks the body of a request of the page. */
  const bodyOf = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const body = schema.safeParse(await c.req.json().catch(() => undefined));
    if (body.success) return body.data;
    const keys = body.error.issues.map(({ path }) => path.join(".")).join(", ");
    throw new ExplainedError(`A value is missing or wrong: ${keys}. Correct it and try again.`);
  };
  const repoPath = "/:token/api/repos/:owner/:name";
  app.get(`${repoPath}/checks`, async (c) => c.json({ checks: await readChecks(api, repoOf(c)) }));
  app.post(`${repoPath}/checks/fix`, async (c) => {
    const { id } = await bodyOf(c, fixSchema);
    return c.json({ pull: await fixCheck(api, repoOf(c), id) });
  });
  app.get(`${repoPath}/keys`, async (c) => {
    const wanted = RUNTIMES.find((runtime) => runtime === c.req.query("agent"));
    return c.json(await readKeys(api, repoOf(c), (name) => Boolean(environment[name]), wanted));
  });
  app.get(`${repoPath}/setup`, async (c) =>
    c.json(
      await readSetup(api, repoOf(c), own, {
        work: c.req.query("work"),
        target: c.req.query("target"),
      }),
    ),
  );
  app.post(`${repoPath}/setup`, async (c) =>
    c.json(await openSetup(api, repoOf(c), own, await bodyOf(c, setupSchema))),
  );
  app.get(`${repoPath}/design`, async (c) => c.json(await readDesign(api, repoOf(c))));
  app.post(`${repoPath}/design`, async (c) =>
    c.json(await openDesign(api, repoOf(c), await bodyOf(c, designSchema))),
  );
  app.get(`${repoPath}/infrastructure`, async (c) =>
    c.json(await readInfrastructure(api, repoOf(c))),
  );
  // Apart, because an app that is slow or gone must not hold up the page.
  app.get(`${repoPath}/infrastructure/:environment/pulse`, async (c) => {
    const { environments } = await readInfrastructure(api, repoOf(c));
    const found = environments.find(({ name }) => name === c.req.param("environment"));
    return c.json(found?.address ? await pulse(found.address) : { state: "unknown" });
  });
  app.get(`${repoPath}/branches`, async (c) => c.json(await readBranches(api, repoOf(c))));
  app.get(`${repoPath}/files`, async (c) =>
    c.json(await readTree(api, repoOf(c), c.req.query("branch") || undefined)),
  );
  app.get(`${repoPath}/file`, async (c) => {
    const { path = "", branch } = c.req.query();
    return c.json(await readFile(api, repoOf(c), path, branch || undefined));
  });
  app.get(`${repoPath}/merges`, async (c) => {
    const { pulls, ...rest } = await readMerges(api, repoOf(c));
    return c.json({ ...rest, pulls: pulls.map((one) => ({ ...one, blocker: blockerOf(one) })) });
  });
  app.post(`${repoPath}/merges/:number`, async (c) => {
    const number = z.coerce.number().int().positive().safeParse(c.req.param("number"));
    if (!number.success) return c.notFound();
    const seen = await bodyOf(c, mergeSchema);
    return c.json({ text: await mergePull(api, repoOf(c), { number: number.data, ...seen }) });
  });
  app.post(`${repoPath}/merges/:number/draft`, async (c) => {
    const { draft } = await bodyOf(c, z.strictObject({ draft: z.boolean() }));
    return c.json({ text: await setDraft(api, repoOf(c), { number: idIn(c, "number"), draft }) });
  });
  app.post(`${repoPath}/release`, async (c) => {
    const { number } = await openRelease(api, repoOf(c));
    return c.json({ text: `The release is open as #${number}.` });
  });
  app.get(`${repoPath}/settings`, async (c) => c.json(await readSettings(api, repoOf(c))));
  app.get(`${repoPath}/choice`, async (c) => c.json(await readChoice(api, repoOf(c), Date.now())));
  app.post(`${repoPath}/settings`, async (c) =>
    c.json(await openSettings(api, repoOf(c), await bodyOf(c, settingsSchema))),
  );
  // The service starts the stories. The page only says what it may do, and shows what it would do.
  app.get(`${repoPath}/autopilot`, async (c) => {
    const repo = repoOf(c);
    const settings = repos.autopilots().find((one) => isSame(one.repo, repo));
    const [{ state }, goals] = await Promise.all([
      service.state(),
      api.get(`repos/${repo}/milestones?state=open&per_page=100`, goalsSchema),
    ]);
    const known = {
      settings,
      goals: goals.map(({ title }) => title),
      service: state === "running",
    };
    if (!settings) return c.json(known satisfies AutopilotState);
    try {
      const group = repos.groupOf(repo);
      const decision = await decide(api, settings, Date.now(), group, local.spent);
      return c.json({ ...known, ...decision } satisfies AutopilotState);
    } catch (error) {
      if (!(error instanceof ExplainedError || error instanceof ConfigError)) throw error;
      return c.json({ ...known, error: error.message } satisfies AutopilotState);
    }
  });
  app.put(`${repoPath}/autopilot`, async (c) => {
    const repo = repoOf(c);
    if (repos.unattended().some((one) => isSame(one.repo, repo))) {
      throw new ExplainedError(
        'Its stories start by themselves on this computer. Switch that off under "Where it runs" first, so that no story runs twice.',
      );
    }
    repos.groupOf(repo);
    const choice = await bodyOf(c, autopilotChoice);
    const since = new Date().toISOString();
    repos.setAutopilot(repo, (old) => ({
      ...{ repo, ...choice, since, stopped: false, approved: old?.approved ?? [] },
    }));
    return c.json({});
  });
  app.delete(`${repoPath}/autopilot`, (c) => {
    const repo = repoOf(c);
    const before = repos.before();
    repos.setAutopilot(repo, () => undefined);
    return c.json({ undo: undoable(() => before.autopilot(repo)) });
  });
  app.post(`${repoPath}/autopilot/approve`, async (c) => {
    const repo = repoOf(c);
    const yes = await bodyOf(c, approveSchema);
    const { login } = await api.get("user", z.object({ login: z.string() }));
    if (!(await canWrite(api, repo, login))) {
      throw new ExplainedError(`Only a person with write access to ${repo} can approve a story.`);
    }
    repos.setAutopilot(repo, (old) => {
      if (!old) throw new ExplainedError("It is switched off for this repo. Switch it on first.");
      const others = old.approved.filter(({ number }) => number !== yes.number);
      return { ...old, approved: [...others, yes] };
    });
    return c.json({});
  });
  const localPath = `${repoPath}/local`;
  app.get(localPath, async (c) => c.json(await local.look(repoOf(c))));
  app.put(localPath, async (c) => {
    const { max_usd } = await bodyOf(c, allowSchema);
    local.allow(repoOf(c), max_usd);
    return c.json({});
  });
  app.delete(localPath, async (c) => c.json({ stopped: await local.forbid(repoOf(c)) }));
  const alone = `${localPath}/unattended`;
  app.get(alone, async (c) => c.json(await unattended.state(repoOf(c))));
  app.put(alone, async (c) => {
    const { max_per_day } = await bodyOf(c, aloneSchema);
    unattended.allow(repoOf(c), max_per_day);
    return c.json({});
  });
  app.delete(alone, (c) => {
    unattended.forbid(repoOf(c));
    return c.json({});
  });
  app.post(`${alone}/stories`, async (c) => {
    const { number, digest } = await bodyOf(c, approveSchema);
    await unattended.approve(repoOf(c), number, digest);
    return c.json({});
  });
  app.delete(`${alone}/stories/:number`, (c) => {
    unattended.disapprove(repoOf(c), idIn(c, "number"));
    return c.json({});
  });
  app.get(`${localPath}/runs`, (c) => c.json({ runs: local.runs(repoOf(c)) }));
  app.get(`${localPath}/runs/:run`, (c) => c.json(local.detail(repoOf(c), idIn(c, "run"))));
  /** The story as it would start now. Forge gets the commit for that, and starts nothing. */
  app.post(`${localPath}/stories/:number/check`, async (c) =>
    c.json(await local.plan(repoOf(c), idIn(c, "number"))),
  );
  app.post(`${localPath}/runs/:run/cancel`, async (c) => {
    await local.cancel(repoOf(c), idIn(c, "run"));
    return c.json({});
  });
  app.post(`${localPath}/runs/:run/retry`, async (c) => {
    await bodyOf(c, paySchema);
    await local.retry(repoOf(c), idIn(c, "run"));
    return c.json({});
  });
  app.post(`${localPath}/runs/:run/publish`, async (c) =>
    c.json(await local.publish(repoOf(c), idIn(c, "run"), await bodyOf(c, sendSchema))),
  );
  app.get(`${repoPath}/harness`, async (c) => {
    const from = c.req.query("from");
    const source = from === undefined ? undefined : repoName.safeParse(from);
    if (source && !source.success) {
      throw new ExplainedError('A catalog is a repo, such as "owner/name". Correct it.');
    }
    return c.json(await readHarness(api, repoOf(c), source?.data, repos.harnessTemplates()));
  });
  app.put("/:token/api/harness-templates", async (c) => {
    // Only a repo, because the page must not read a folder of this computer.
    const schema = newTemplateSchema.extend({ source: repoName });
    const template = await bodyOf(c, schema);
    if (isReadyName(template.name)) {
      throw new ExplainedError("Forge has a template with this name. Choose another one.");
    }
    repos.saveHarnessTemplate(template);
    return c.json({});
  });
  app.delete("/:token/api/harness-templates", async (c) => {
    const { name } = await bodyOf(c, nameSchema);
    const before = repos.before();
    repos.dropHarnessTemplate(name);
    return c.json({ undo: undoable(() => before.harnessTemplate(name)) });
  });
  app.post(`${repoPath}/harness/check`, async (c) =>
    c.json(await previewHarness(api, repoOf(c), await bodyOf(c, wishSchema))),
  );
  app.post(`${repoPath}/harness`, async (c) =>
    c.json(await openHarness(api, repoOf(c), await bodyOf(c, harnessSchema))),
  );
  app.get("/:token/api/plan-prompt", (c) => c.json({ prompt: PLAN_PROMPT }));
  app.get("/:token/api/new-prompt", (c) => {
    const plan = Number(c.req.query("plan") ?? 1);
    return c.json({ prompt: projects.prompt(terminals.plans.startOf(DRAFT, plan)) });
  });
  const templatesNow = () => ({
    templates: [
      ...projects.templates
        .list()
        .map(({ id, manifest: { name, description, commands, parts, extends: parent }, from }) => ({
          ...{ id, name, description, commands, parent },
          parts: Object.entries(parts).map(([id, { description, needs }]) => ({
            ...{ id, description, needs },
          })),
          sha: from?.sha,
        })),
      ...projects.templates.broken().map(({ id, from, problem }) => ({
        ...{ id, name: id, description: "", commands: [], parts: [], problem, sha: from?.sha },
      })),
    ],
  });
  app.get("/:token/api/new/templates", (c) => c.json(templatesNow()));
  app.put("/:token/api/new/templates/:owner/:name", async (c) => {
    await projects.templates.add(repoOf(c));
    return c.json(templatesNow());
  });
  app.delete("/:token/api/new/templates/:owner/:name", (c) => {
    projects.templates.remove(repoOf(c));
    return c.json(templatesNow());
  });
  app.post("/:token/api/new/template/check", async (c) => {
    const { plan } = await bodyOf(c, z.strictObject({ plan: z.int().positive() }));
    return c.json(await maker.review(plan));
  });
  app.post("/:token/api/new/template/create", async (c) =>
    c.json({ repo: await maker.create(await bodyOf(c, templateSchema)) }),
  );
  app.get("/:token/api/new", (c) => c.json({ job: projects.job() }));
  app.post("/:token/api/new/check", async (c) =>
    c.json(await projects.review((await bodyOf(c, planSchema)).text)),
  );
  app.post("/:token/api/new/create", async (c) =>
    c.json({ job: await projects.start(await bodyOf(c, projectSchema)) }),
  );
  app.post(`${repoPath}/plan/check`, async (c) => {
    const { text } = await bodyOf(c, planSchema);
    return c.json(await reviewPlan(api, repoOf(c), parsePlan(text)));
  });
  app.post(`${repoPath}/plan/create`, async (c) => {
    // The text is checked again, so only what a plan can have reaches GitHub.
    const { text, keys, runners } = await bodyOf(c, createSchema);
    return c.json(await createStories(api, repoOf(c), parsePlan(text), keys, { runners }));
  });

  app.post(`${repoPath}/plan/spec`, async (c) => {
    const { text } = await bodyOf(c, planSchema);
    return c.json(await openSpec(api, repoOf(c), parsePlan(text)));
  });
  const issueIn = (c: Context) => {
    const number = z.coerce.number().int().positive().safeParse(c.req.param("number"));
    if (number.success) return number.data;
    throw new ExplainedError("This is not the number of an issue.");
  };
  const refinePath = `${repoPath}/issues/:number/refine`;
  /** Makes the plan on this computer. On GitHub, nothing changes. */
  app.post(refinePath, async (c) => {
    const repo = repoOf(c);
    const { number, title } = await readIssue(api, repo, issueIn(c));
    return c.json({ id: terminals.plans.refine(repo, number, title) });
  });
  app.get(`${refinePath}/prompt`, async (c) => {
    const issue = await readIssue(api, repoOf(c), issueIn(c));
    const prompt = `${refinePrompt(issue.number)}\n${issueForAgent(issue, randomUUID())}`;
    return c.json({ prompt });
  });
  app.post(`${refinePath}/check`, async (c) => {
    const { text } = await bodyOf(c, planSchema);
    return c.json(await reviewRefined(api, repoOf(c), parsePlan(text), issueIn(c)));
  });
  app.post(`${refinePath}/create`, async (c) => {
    const { text, keys, runners } = await bodyOf(c, createSchema);
    return c.json(await createRefined(api, repoOf(c), parsePlan(text), keys, issueIn(c), runners));
  });
  app.post(`${refinePath}/replace`, async (c) => {
    const { text, digest } = await bodyOf(c, replaceSchema);
    await replaceIssue(api, repoOf(c), parsePlan(text), { number: issueIn(c), digest });
    return c.json({});
  });

  // The plans of a repo, or of the projects that have none yet, one after the other.
  const listOf = async (repo: string): Promise<{ plans: ListedPlan[] }> => {
    const plans = terminals.plans.list(repo);
    if (repo === DRAFT || repo === TEMPLATE || !plans.some(({ sprint }) => sprint))
      return { plans };
    try {
      const progress = await readProgress(api, repo);
      const of = (sprint?: string) => (sprint ? progress.get(sprint.toLowerCase()) : undefined);
      return { plans: plans.map((one) => ({ ...one, progress: of(one.sprint) })) };
    } catch (error) {
      // The plans are on this computer, so they are there without GitHub too.
      if (error instanceof ExplainedError) return { plans };
      throw error;
    }
  };
  const plansPath = "/:token/api/plans/:owner/:name";
  const planPath = `${plansPath}/:plan{[1-9][0-9]{0,5}}`;
  const placeOf = (c: Context) => {
    const [repo, plan] = [repoOf(c), Number(c.req.param("plan"))];
    if (!terminals.plans.has(repo, plan)) {
      throw new ExplainedError("There is no such plan any more. Reload the page.");
    }
    return plan === 1 ? repo : `${repo}/${plan}`;
  };
  app.get(plansPath, async (c) => c.json(await listOf(repoOf(c))));
  app.post(plansPath, async (c) => {
    const { title } = await bodyOf(c, titleSchema);
    return c.json({ id: terminals.plans.add(repoOf(c), title) });
  });
  app.post(planPath, async (c) => {
    const repo = repoOf(c);
    const change = await bodyOf(c, planChange);
    if (change.start) {
      if (repo !== DRAFT) throw new ExplainedError("Only a new project starts from a template.");
      projects.checkStart(change.start);
    }
    terminals.plans.change(repo, Number(c.req.param("plan")), change);
    return c.json({});
  });

  // A program starts here, but only after the three checks at the top, like everything else.
  app.get("/:token/api/agents", (c) => c.json({ agents: terminals.agents() }));
  app.get("/:token/api/connections", async (c) =>
    c.json({ connections: await connections.list() }),
  );
  app.post("/:token/api/connections", async (c) => {
    await connections.connect((await bodyOf(c, connectSchema)).agent);
    return c.json({ connections: await connections.list() });
  });
  const askPath = "/:token/api/ask/:workspace";
  const workspaceOf = (c: Context) => {
    const name = c.req.param("workspace");
    const found = repos.workspaces().find((one) => one.name === name);
    if (found) return found;
    throw new ExplainedError(`There is no workspace "${name}" any more. Reload the page.`);
  };
  app.get(askPath, async (c) => c.json(await asker.look(workspaceOf(c))));
  app.post(askPath, async (c) => {
    const { agent, digest, ...size } = await bodyOf(c, askSchema);
    await asker.start(workspaceOf(c), agent, digest, size);
    return c.json({});
  });
  app.get(`${planPath}/agent`, (c) => c.json(terminals.state(placeOf(c))));
  app.get(`${planPath}/agent/file`, (c) => {
    const path = c.req.query("path") ?? "";
    return c.json(contentOf(path, terminals.file(placeOf(c), path)));
  });
  app.get(`${planPath}/agent/output`, (c) =>
    c.body(terminals.output(placeOf(c)), 200, { "content-type": "application/octet-stream" }),
  );
  app.post(`${planPath}/agent/start`, async (c) => {
    const { agent, ...size } = await bodyOf(c, agentSchema);
    const repo = repoOf(c);
    if (isAsk(repo)) throw new ExplainedError("Start this agent in the tab Ask of its workspace.");
    // Without it, the agent can still ask the person.
    const context =
      repo === DRAFT || repo === TEMPLATE
        ? undefined
        : await readContext(api, repo).catch((error) => {
            if (error instanceof ExplainedError) return undefined;
            throw error;
          });
    const refined = terminals.plans.issueOf(repo, Number(c.req.param("plan")));
    const issue = refined === undefined ? undefined : await readIssue(api, repo, refined);
    await terminals.start(placeOf(c), agent, size, context, issue);
    return c.json({});
  });
  app.post(`${planPath}/agent/keys`, async (c) => {
    terminals.write(placeOf(c), (await bodyOf(c, keysSchema)).data);
    return c.json({});
  });
  app.post(`${planPath}/agent/size`, async (c) => {
    terminals.resize(placeOf(c), await bodyOf(c, sizeSchema));
    return c.json({});
  });
  app.post(`${planPath}/agent/stop`, async (c) => {
    await terminals.stop(placeOf(c));
    return c.json({});
  });

  app.get("/:token/*", (c) => {
    const path = c.req.path.split("/").slice(2).join("/");
    const file = page.get(path || "index.html");
    if (!file) return c.notFound();
    return c.body(file.body, 200, { "content-type": file.type });
  });
  return app;
}
