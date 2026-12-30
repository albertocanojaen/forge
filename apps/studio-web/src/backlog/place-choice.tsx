import { type ReactNode, useState } from "react";
import type { LocalPlan, LocalState } from "../../../../src/local/desk.js";
import { call, messageOf } from "../api.js";
import { Button } from "../components/button.js";
import { Card } from "../components/form.js";
import { Code, Loading, Problem } from "../components/parts.js";
import { LocalChecks, localPath, useLocal } from "../config/local-page.js";

/** Where a story runs. Without one, it is CI. */
export type Place = {
  /** What a person saw of the run on this computer. Missing while something is in the way. */
  plan?: LocalPlan | undefined;
};

type Props = {
  repo: string;
  number: number;
  place: Place | undefined;
  /** Gets the place at that time, because an answer can come after another choice. */
  onPlace: (change: (now: Place | undefined) => Place | undefined) => void;
  /** What a person chooses for a run in CI. */
  children: ReactNode;
};

/** Only for a repo with the permission for this computer. All others run in CI, without a question. */
export function PlaceChoice({ repo, number, place, onPlace, children }: Props) {
  const { data } = useLocal(repo);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<LocalState>();
  const [problem, setProblem] = useState<string>();
  /** Looks at this computer and at the story as it is now. It starts nothing. */
  async function look() {
    setBusy(true);
    setProblem(undefined);
    setBlocked(undefined);
    onPlace(() => ({}));
    try {
      const state = await call<LocalState>(localPath(repo));
      if (!state.service || state.checks.some(({ problem }) => problem)) {
        setBlocked(state);
        return;
      }
      const plan = await call<LocalPlan>(`${localPath(repo)}/stories/${number}/check`, "POST");
      onPlace((now) => now && { plan });
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }
  if (!data?.grant && !place) return children;
  const name = `${repo}#${number} place`;
  return (
    <>
      <fieldset className="mt-4 grid gap-2">
        <legend className="mb-1.5 font-semibold">Where it runs</legend>
        <Card
          title="In CI"
          about="GitHub Actions starts from the base branch, runs your tests and opens a draft pull request."
          name={name}
          checked={!place}
          onChange={() => onPlace(() => undefined)}
        />
        <Card
          title="On this computer"
          about="The service of Forge does it. Nothing goes to GitHub until you read the patch and publish it."
          name={name}
          checked={!!place}
          disabled={busy}
          onChange={look}
        />
      </fieldset>
      {!place && children}
      {place && (
        <div className="mt-4">
          {busy && (
            <Loading shape="text" count={3}>
              Looking at this computer
            </Loading>
          )}
          {problem && <Problem text={problem} retry={look} />}
          {blocked && !busy && (
            <>
              <p className="mb-3">Something is missing here, so this story cannot start yet.</p>
              <LocalChecks state={blocked} />
              <Button className="mt-4" onClick={look}>
                Look again
              </Button>
            </>
          )}
          {place.plan && <Plan {...place.plan} />}
        </div>
      )}
    </>
  );
}

const AGENTS: Record<LocalPlan["agent"]["runtime"], string> = {
  ...{ "claude-code": "Claude Code", copilot: "Copilot", codex: "Codex", opencode: "OpenCode" },
};

const Plan = ({ base, sha, agent, limit, minutes, commands, tools, isReviewed }: LocalPlan) => (
  <dl className="grid grid-cols-[120px_1fr] gap-x-6 gap-y-2 border-t border-ink pt-4 wrap-anywhere @max-md:grid-cols-1">
    <dt className="text-quiet">Starts from</dt>
    <dd>
      <Code>{base}</Code> at <Code>{sha.slice(0, 7)}</Code>
    </dd>
    <dt className="text-quiet">Agent</dt>
    <dd>
      {AGENTS[agent.runtime]} with <Code>{agent.model}</Code>, as forge.yml says
    </dd>
    <dt className="text-quiet">Limit</dt>
    <dd>
      ${limit.toFixed(2)} for all rounds and reviews together, {minutes} minutes for each round
    </dd>
    <dt className="text-quiet">Proof</dt>
    <dd className="grid gap-1">
      {commands.map((command) => (
        <Code key={command}>{command}</Code>
      ))}
      <span>
        With {tools}, in a worker without your files.{" "}
        {isReviewed
          ? "A second agent judges each criterion."
          : "No second agent judges it, as forge.yml says."}
      </span>
    </dd>
  </dl>
);
