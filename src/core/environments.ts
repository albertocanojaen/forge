/** What GitHub knows about one deployment. */
export type Deployment = {
  commit: string;
  at: string;
  /** In the words of GitHub, such as "SUCCESS". */
  state: string | null;
  by?: string | undefined;
  branch?: string | undefined;
  log?: string | undefined;
  address?: string | undefined;
};
export type Step = { name: string; conclusion: string | null };
type Version = Pick<Deployment, "commit" | "at" | "by" | "branch" | "log">;
export type Environment = {
  name: string;
  /** What runs there now, as far as GitHub knows. */
  live?: Version;
  /** The newest deployment, when it is not the live one. */
  last?: Version & {
    state: "running" | "waiting" | "failed" | "nothing";
    /** The one that failed. */
    step?: string;
  };
  address?: string;
};
/** A merged change that production does not have. */
export type Change = { title: string; pull: number };

const STATES: Record<string, NonNullable<Environment["last"]>["state"]> = {
  ...{ FAILURE: "failed", ERROR: "failed", WAITING: "waiting" },
  ...{ PENDING: "running", QUEUED: "running", IN_PROGRESS: "running" },
};
/** GitHub adds these to each job. */
const OF_GITHUB = /^(?:Set up job|Complete job|(?:Pre|Post) .*)$/;

/**
 * If a job went well and deployed nothing. One that finds no server and stops early is a success for
 * GitHub, and its environment would look as if something runs there.
 */
export function didNothing(steps: Step[]): boolean {
  const own = steps.filter(({ name }) => !OF_GITHUB.test(name));
  const ran = own.filter(({ conclusion }) => conclusion !== "skipped");
  return own.length > 1 && ran.length <= 1;
}

const versionOf = ({ commit, at, by, branch, log }: Deployment): Version => ({
  ...{ commit, at },
  ...(by && { by }),
  ...(branch && { branch }),
  ...(log && { log }),
});

/** What to show of an environment. `deployments` has the newest first. */
export async function environmentOf(
  name: string,
  deployments: Deployment[],
  stepsOf: (deployment: Deployment) => Promise<Step[] | undefined>,
): Promise<Environment> {
  const [newest] = deployments;
  if (!newest) return { name };
  const environment: Environment = { name };
  // GitHub marks an older one as inactive when a newer one goes well, also when that did nothing.
  const all = deployments.filter(({ state }) => state === "SUCCESS" || state === "INACTIVE");
  const [first, ...others] = all[0]?.state === "SUCCESS" ? all : [];
  const isEmpty = async (one: Deployment) => didNothing((await stepsOf(one)) ?? []);
  let live = first;
  if (first && (await isEmpty(first))) {
    if (first === newest) environment.last = { ...versionOf(first), state: "nothing" };
    const empty = await Promise.all(others.map(isEmpty));
    live = others.find((_, i) => !empty[i]);
  }
  if (live) {
    environment.live = versionOf(live);
    if (live.address) environment.address = live.address;
  }
  const state = STATES[newest.state ?? "PENDING"];
  if (state) {
    const failed =
      state === "failed" &&
      (await stepsOf(newest))?.find(({ conclusion }) => conclusion === "failure")?.name;
    environment.last = { ...versionOf(newest), state, ...(failed && { step: failed }) };
  }
  return environment;
}

/** The pull request of a commit on the branch with the work, by what GitHub writes at a merge. */
export function changeOf(message: string): Change | undefined {
  const [first = "", ...rest] = message.split("\n");
  const [, title, squashed] = /^(.+) \(#(\d{1,9})\)$/.exec(first) ?? [];
  if (title && squashed) return { title, pull: Number(squashed) };
  const [, merged] = /^Merge pull request #(\d{1,9}) from /.exec(first) ?? [];
  if (!merged) return undefined;
  return { title: rest.find((line) => line.trim())?.trim() ?? first, pull: Number(merged) };
}
