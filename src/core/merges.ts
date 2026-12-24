import { stringify } from "yaml";

/** `work` gets the features. `release` is what production has; a small repo has none. */
export type Branches = { work: string; release?: string | undefined };
export type MergeMethod = "squash" | "merge";
export type Route =
  | { method: MergeMethod; kind: "work" | "release" | "hotfix" | "sync"; why: string }
  | { problem: string };

/** The names of the buttons on GitHub. */
export const BUTTONS: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
};

export type Pull = { base: string; head: string; fromFork?: boolean };

/** How a pull request must be merged, so that both branches keep a history in common. */
export function routeOf({ base, head, fromFork = false }: Pull, branches: Branches): Route {
  const { work, release } = branches;
  if (!release || base !== release) {
    if (release && base === work && head === release && !fromFork) {
      return {
        method: "merge",
        kind: "sync",
        why: `${work} must have the same commits as ${release}. A squash makes new ones, and the next release conflicts with them.`,
      };
    }
    return { method: "squash", kind: "work", why: "One change is one commit." };
  }
  if (fromFork || (head !== work && !head.startsWith("hotfix/"))) {
    return {
      problem: `Only ${work} and branches with the name hotfix/… go to ${release}. Send this to ${work}.`,
    };
  }
  return head === work
    ? {
        method: "merge",
        kind: "release",
        why: `${release} must keep the commits of ${work}. After a squash, the next release conflicts with them.`,
      }
    : { method: "merge", kind: "hotfix", why: `It comes back to ${work} with the same commits.` };
}

/** The two branches of every new project. */
export const NEW_BRANCHES = { work: "develop", release: "main" } as const;

/** For people who merge on GitHub: the name of the check says which button to use. */
function mergeWorkflow({ work, release }: Required<Branches>): string {
  const own = "github.event.pull_request.head.repo.full_name == github.repository";
  const isRelease = `github.base_ref == '${release}'`;
  const isGood = `(${own} && (github.head_ref == '${work}' || startsWith(github.head_ref, 'hotfix/')))`;
  const isSync = `(github.base_ref == '${work}' && github.head_ref == '${release}' && ${own})`;
  const name = `\${{ ${isRelease} && !${isGood} && 'Send this to ${work}' || (${isRelease} || ${isSync}) && 'Use "${BUTTONS.merge}"' || 'Use "${BUTTONS.squash}"' }}`;
  return `# The name of the check says which button to use. A squash into ${release}, or from ${release} back to
# ${work}, takes away the history that both have in common, and the next release has conflicts.
${stringify(
  {
    name: "Merge",
    on: { pull_request: { types: ["opened", "reopened", "synchronize", "edited"] } },
    permissions: {},
    jobs: {
      button: {
        name,
        "runs-on": "ubuntu-latest",
        "timeout-minutes": 2,
        steps: [
          {
            if: `${isRelease} && !${isGood}`,
            run: `echo "::error::Only ${work} and branches with the name hotfix/... go to ${release}. Send this to ${work}."\nexit 1\n`,
          },
          { run: 'echo "The name of this check says which button to use."' },
        ],
      },
    },
  },
  { lineWidth: 0 },
)}`;
}

/** Brings a hotfix back, so that the next release does not lose it. */
function syncWorkflow({ work, release }: Required<Branches>): string {
  return `# After a hotfix, ${release} has something that ${work} does not have. This opens the pull request for it.
name: Sync
on:
  push:
    branches: [${release}]
permissions: {}
concurrency:
  group: sync
jobs:
  sync:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - env:
          GH_TOKEN: \${{ github.token }}
        run: |
          set -euo pipefail
          # After a release, both have the same files.
          if git diff --quiet origin/${work}...HEAD; then echo "${work} has all of ${release}."; exit; fi
          open="$(gh pr list --base ${work} --head ${release} --state open --json number --jq length)"
          if [[ "$open" != 0 ]]; then echo "The pull request is open already."; exit; fi
          gh pr create --base ${work} --head ${release} --title "Bring ${release} back to ${work}" --body "${release} has a change that ${work} does not have. Merge this with **${BUTTONS.merge}**, not with a squash."
`;
}

export const flowWorkflows = (branches: Required<Branches> = NEW_BRANCHES) => [
  { path: ".github/workflows/merge.yml", content: mergeWorkflow(branches) },
  { path: ".github/workflows/sync.yml", content: syncWorkflow(branches) },
];

/** For the instructions of the agents. */
export const flowRules = ({ work, release }: Required<Branches> = NEW_BRANCHES): string =>
  `## Branches

- \`${work}\` is where the work comes together, and what staging has. \`${release}\` is what production has.
- A change starts from \`${work}\` and goes back there with "${BUTTONS.squash}", so it is one commit.
- A release is a pull request from \`${work}\` to \`${release}\`, with "${BUTTONS.merge}".
- An urgent correction starts from \`${release}\` as \`hotfix/…\` and goes there with "${BUTTONS.merge}". Then a pull request brings \`${release}\` back to \`${work}\`, also with "${BUTTONS.merge}".
- Never squash or rebase between \`${work}\` and \`${release}\`. The check "Merge" of each pull request says which button to use.`;
