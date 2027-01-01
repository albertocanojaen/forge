import { z } from "zod";
import {
  type Change,
  changeOf,
  type Deployment,
  type Environment,
  environmentOf,
  type Step,
} from "../core/environments.js";
import { type Api, NoAccessError } from "./api.js";
import { branchesOf } from "./merges.js";

export type Infrastructure = {
  /** Staging first, and production next to it. */
  environments: Environment[];
  /** What production does not have yet. Without it, Forge does not know what to compare. */
  waiting?: {
    /** "production", or the branch of the releases when nothing runs in production. */
    from: string;
    changes: Change[];
    /** There are more than GitHub names at once. */
    more: boolean;
  };
};

/** A repo with previews has one for each pull request. */
const MOST = { environments: 10, deployments: 10 };
const PRODUCTION = /^prod(?:uction)?$/i;
const ORDER = [/^(?:staging|stage|test)$/i, PRODUCTION];

const FIRST = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    main: ref(qualifiedName: "refs/heads/main") { name }
    config: object(expression: "HEAD:forge.yml") { ... on Blob { text } }
    environments(first: 100) { nodes { name } }
  }
}`;
const named = z.object({ name: z.string() });
const firstSchema = z.object({
  data: z.object({
    repository: z
      .object({
        defaultBranchRef: named.nullable(),
        main: named.nullable(),
        config: z.object({ text: z.string().nullish() }).nullable(),
        environments: z.object({ nodes: z.array(named) }),
      })
      .nullable(),
  }),
});
const deploymentSchema = z.object({
  commitOid: z.string().regex(/^[0-9a-f]{40,64}$/),
  createdAt: z.iso.datetime(),
  creator: z.object({ login: z.string() }).nullable(),
  ref: named.nullable(),
  latestStatus: z
    .object({
      state: z.string(),
      logUrl: z.string().nullable(),
      environmentUrl: z.string().nullable(),
    })
    .nullable(),
});
const deploymentsSchema = z.object({
  data: z.object({
    repository: z.record(z.string(), z.object({ nodes: z.array(deploymentSchema) })).nullable(),
  }),
});
const jobSchema = z.object({
  steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).default([]),
});
const compareSchema = z.object({
  total_commits: z.int(),
  commits: z.array(z.object({ commit: z.object({ message: z.string() }) })),
});

/** What runs where, and what waits for production. */
export async function readInfrastructure(api: Api, repo: string): Promise<Infrastructure> {
  const [owner, name] = repo.split("/");
  const { repository } = (await api.query(FIRST, { owner, name }, firstSchema)).data;
  if (!repository) throw new NoAccessError(404);
  const place = (one: string) => {
    const found = ORDER.findIndex((form) => form.test(one));
    return found < 0 ? ORDER.length : found;
  };
  const names = repository.environments.nodes
    .map((one) => one.name)
    .sort((a, b) => place(a) - place(b))
    .slice(0, MOST.environments);
  const all = names.length > 0 ? await readDeployments(api, { owner, name }, names) : [];
  const environments = await Promise.all(
    names.map((one, i) => environmentOf(one, all[i] ?? [], (each) => stepsOf(api, repo, each))),
  );

  const { work, release } = branchesOf(
    repository.defaultBranchRef?.name ?? "main",
    repository.config?.text ?? undefined,
    repository.main !== null,
  );
  const live = environments.find((one) => PRODUCTION.test(one.name) && one.live);
  const from = live?.live?.commit ?? release;
  const waiting = from && (await compare(api, repo, from, work));
  return {
    environments,
    ...(waiting && { waiting: { from: live?.name ?? from, ...waiting } }),
  };
}

async function readDeployments(
  api: Api,
  repo: { owner: string | undefined; name: string | undefined },
  names: string[],
): Promise<Deployment[][]> {
  const query = `query ($owner: String!, $name: String!${names.map((_, i) => `, $e${i}: [String!]`).join("")}) {
  repository(owner: $owner, name: $name) {
    ${names
      .map(
        (_, i) =>
          `e${i}: deployments(environments: $e${i}, first: ${MOST.deployments}, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { commitOid createdAt creator { login } ref { name } latestStatus { state logUrl environmentUrl } }
    }`,
      )
      .join("\n    ")}
  }
}`;
  const wanted = Object.fromEntries(names.map((one, i) => [`e${i}`, [one]]));
  const { repository } = (await api.query(query, { ...repo, ...wanted }, deploymentsSchema)).data;
  return names.map((_, i) =>
    (repository?.[`e${i}`]?.nodes ?? []).map(
      ({ commitOid, createdAt, creator, ref, latestStatus: status }) => ({
        ...{ commit: commitOid, at: createdAt, state: status?.state ?? null },
        ...{ by: creator?.login, branch: ref?.name, log: status?.logUrl ?? undefined },
        address: addressOf(status?.environmentUrl),
      }),
    ),
  );
}

/** Only a page on the web. A workflow can write anything there. */
const addressOf = (text: string | null | undefined): string | undefined =>
  text && URL.canParse(text) && new URL(text).protocol === "https:" ? text : undefined;

/** Of the job that deployed, or `undefined` when something else did or GitHub forgot it. */
async function stepsOf(api: Api, repo: string, { log }: Deployment): Promise<Step[] | undefined> {
  const [, job] = /\/actions\/runs\/\d+\/job\/(\d+)$/.exec(log ?? "") ?? [];
  if (!job) return undefined;
  try {
    return (await api.get(`repos/${repo}/actions/jobs/${job}`, jobSchema)).steps;
  } catch (error) {
    if (error instanceof NoAccessError) return undefined;
    throw error;
  }
}

async function compare(api: Api, repo: string, from: string, work: string) {
  const [base, head] = [from, work].map((one) => one.split("/").map(encodeURIComponent).join("/"));
  try {
    const found = await api.get(`repos/${repo}/compare/${base}...${head}`, compareSchema);
    return {
      changes: found.commits.flatMap(({ commit }) => changeOf(commit.message) ?? []).reverse(),
      more: found.total_commits > found.commits.length,
    };
  } catch (error) {
    // The commit is gone after somebody wrote the history again.
    if (error instanceof NoAccessError && error.status === 404) return undefined;
    throw error;
  }
}
