import { readFileSync } from "node:fs";
import { z } from "zod";

const envSchema = z.object({
  /** Only when the run ends: how each job did, such as "gate=success report=failure". */
  FORGE_JOBS: z
    .string()
    .regex(/^[a-z]+=[a-z]+( [a-z]+=[a-z]+)*$/)
    .optional(),
  FORGE_PROJECT_TOKEN: z.string().optional(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_GRAPHQL_URL: z.url(),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
});
const eventSchema = z.object({ issue: z.object({ number: z.int().positive() }) });

const CARDS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { projectItems(first: 20) { nodes {
    id
    project { id url closed field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } }
  } } } }
}`;
const MOVE = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId }
}`;

const cardSchema = z.object({
  id: z.string(),
  project: z.object({
    id: z.string(),
    url: z.string(),
    closed: z.boolean(),
    /** Without an id when "Status" is not a list of options. */
    field: z
      .object({
        id: z.string().optional(),
        options: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
      })
      .nullable(),
  }),
});
const cardsSchema = z.object({
  repository: z.object({
    issue: z.object({ projectItems: z.object({ nodes: z.array(cardSchema.nullable()) }) }),
  }),
});

export type BoardOptions = {
  environment: NodeJS.ProcessEnv;
  log: (line: string) => void;
  fetch?: typeof fetch;
};

/**
 * Moves the card of the issue on every open project that has it. The board only shows the run, so a
 * problem here is a line in the log and never stops the run.
 */
export async function boardJob({ environment, log, fetch: send = fetch }: BoardOptions) {
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`The board is not updated: missing or wrong environment variables: ${names}.`);
    return;
  }
  const env = parsed.data;
  const { FORGE_JOBS: jobs, FORGE_PROJECT_TOKEN: token } = env;
  if (!token) {
    // Said at the start of the run, and not again at its end.
    if (!jobs) {
      log(
        "The board is not updated, because the secret FORGE_PROJECT_TOKEN is not set. It is optional; the README of Forge says how to add it.",
      );
    }
    return;
  }
  const good = jobs?.split(" ").every((job) => job.endsWith("=success"));
  const status = !jobs ? "In Progress" : good ? "In Review" : "Blocked";

  const ask = async <T>(query: string, variables: object, schema: z.ZodType<T>): Promise<T> => {
    const response = await send(env.GITHUB_GRAPHQL_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "user-agent": "forge" },
      body: JSON.stringify({ query, variables }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const { data } = z.object({ data: z.unknown() }).parse(await response.json());
    const answer = schema.safeParse(data);
    if (answer.success) return answer.data;
    throw new Error("the token cannot do this");
  };
  try {
    const event: unknown = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const { number } = eventSchema.parse(event).issue;
    const [owner, name] = env.GITHUB_REPOSITORY.split("/");
    const { repository } = await ask(CARDS, { owner, name, number }, cardsSchema);
    const cards = repository.issue.projectItems.nodes.filter((card) => card !== null);
    const open = cards.filter(({ project }) => !project.closed);
    if (open.length === 0) {
      log(
        `The board is not updated: issue #${number} is on no open project that the token can see.`,
      );
    }
    for (const { id: item, project } of open) {
      const option = project.field?.options.find(
        ({ name }) => name.toLowerCase() === status.toLowerCase(),
      );
      if (!project.field?.id || !option) {
        log(
          `The board ${project.url} is not updated: its field "Status" has no option "${status}". Add it there.`,
        );
        continue;
      }
      const variables = { project: project.id, item, field: project.field.id, option: option.id };
      await ask(MOVE, variables, z.object({ updateProjectV2ItemFieldValue: z.object({}) }));
      log(`The card of issue #${number} is now in "${status}".`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(
      `The board is not updated: ${reason}. Check that FORGE_PROJECT_TOKEN is valid and has the scope "project". The run goes on.`,
    );
  }
}
