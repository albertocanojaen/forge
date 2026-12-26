import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { blockersIn } from "../core/plan.js";
import type { Api } from "./api.js";

const answerSchema = z.object({
  data: z
    .record(
      z.string(),
      z
        .object({
          issue: z.object({ closed: z.boolean() }).nullable(),
          pulls: z.object({ nodes: z.array(z.object({ isCrossRepository: z.boolean() })) }),
        })
        .nullable(),
    )
    .nullish(),
});

/** How many are in one request. Nobody needs more in one issue, so the others stay open. */
const MOST = 50;
/** GitHub refuses the whole request for a larger number. */
const LARGEST = 2 ** 31 - 1;

/**
 * What each text names under "Blocked by" and still has to be done, in the order of the texts. A
 * blocker is done when its issue is closed or its pull request is merged. One that nobody can see
 * counts as open.
 */
export async function openBlockers(api: Api, repo: string, bodies: string[]): Promise<string[][]> {
  const named = bodies.map(blockersIn);
  const keyOf = (link: string) => (link.startsWith("#") ? repo + link : link).toLowerCase();
  const keys = [...new Set(named.flatMap((links) => links.slice(0, MOST).map(keyOf)))].filter(
    (key) => Number(key.split("#")[1]) <= LARGEST,
  );
  const done = new Set<string>();
  for (let from = 0; from < keys.length; from += MOST) {
    const part = keys.slice(from, from + MOST);
    const { data } = await api.query(queryFor(part.length), variablesFor(part), answerSchema);
    if (!data) {
      throw new ExplainedError("GitHub did not say which stories are done. Try again in a minute.");
    }
    part.forEach((key, i) => {
      const found = data[`b${i}`];
      const merged = found?.pulls.nodes.some((pull) => !pull.isCrossRepository);
      if (merged || found?.issue?.closed) done.add(key);
    });
  }
  return named.map((links) => links.filter((link) => !done.has(keyOf(link))));
}

/** Only the blockers in the same repo, for a token that cannot see other private repos. */
export async function openBlockersHere(api: Api, repo: string, body: string): Promise<string[]> {
  const own = `${repo}#`.toLowerCase();
  const [open = []] = await openBlockers(api, repo, [body]);
  return open.filter((link) => link.startsWith("#") || link.toLowerCase().startsWith(own));
}

/** The names come from the text of an issue, so they are only in the variables. */
function queryFor(count: number): string {
  const all = Array.from({ length: count }, (_, i) => i);
  const types = all.map((i) => `$o${i}: String!, $n${i}: String!, $i${i}: Int!, $h${i}: String!`);
  const parts = all.map(
    (i) => `b${i}: repository(owner: $o${i}, name: $n${i}) {
      issue: issueOrPullRequest(number: $i${i}) {
        ... on Issue { closed }
        ... on PullRequest { closed }
      }
      pulls: pullRequests(states: MERGED, headRefName: $h${i}, first: 20) {
        nodes { isCrossRepository }
      }
    }`,
  );
  return `query (${types.join(", ")}) { ${parts.join("\n")} }`;
}

function variablesFor(keys: string[]): Record<string, unknown> {
  const all = keys.flatMap((key, i) => {
    const [place = "", number] = key.split("#");
    const [owner, name] = place.split("/");
    return [
      [`o${i}`, owner],
      [`n${i}`, name],
      [`i${i}`, Number(number)],
      [`h${i}`, `forge/issue-${Number(number)}`],
    ];
  });
  return Object.fromEntries(all);
}
