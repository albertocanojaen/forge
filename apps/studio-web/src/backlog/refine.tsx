import { useState } from "react";
import type { AgentChoice, AgentId } from "../../../../src/agent/terminal.js";
import { call, messageOf, refresh } from "../api.js";
import { Button } from "../components/button.js";
import { Problem } from "../components/parts.js";
import { planLink } from "../links.js";
import { startOn } from "../plans/asked.js";

/** Opens a plan for one issue, and starts the agent of the person on it. */
export function Refine({ repo, number }: { repo: string; number: number }) {
  const [agents, setAgents] = useState<AgentChoice[]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const open = async (agent?: AgentId) => {
    const { id } = await call<{ id: number }>(`repos/${repo}/issues/${number}/refine`, "POST");
    if (agent) startOn(`${repo}/${id}`, agent);
    await refresh(`plans/${repo}`);
    location.hash = planLink(repo, id);
  };
  const choose = () =>
    run(async () => {
      const found = (await call<{ agents: AgentChoice[] }>("agents")).agents;
      const installed = found.filter((one) => one.installed);
      // Without an agent, the plan says how to install one.
      if (installed.length > 1) setAgents(installed);
      else await open(installed[0]?.id);
    });
  return (
    <>
      {agents ? (
        agents.map(({ id, name }) => (
          <Button key={id} disabled={busy} onClick={() => run(() => open(id))}>
            Refine with {name}
          </Button>
        ))
      ) : (
        <Button disabled={busy} onClick={choose}>
          Refine
        </Button>
      )}
      {problem && <Problem text={problem} />}
    </>
  );
}
