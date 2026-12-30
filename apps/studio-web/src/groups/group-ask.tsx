import { useState } from "react";
import type { AgentChoice, TerminalState } from "../../../../src/agent/terminal.js";
import type { AskAgent, AskServer } from "../../../../src/core/ask.js";
import type { AskState } from "../../../../src/server/ask.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Spinner } from "../components/icon.js";
import { Code, Command, Loading, Problem, Section } from "../components/parts.js";
import { Screen, SIZE } from "../plans/screen.js";

/** An agent of this computer that knows all repos of the workspace. */
export function GroupAsk({ name }: { name: string }) {
  const path = `ask/${encodeURIComponent(name)}`;
  const { data, error, reload } = useLoad<AskState>(path);
  const agents = useLoad<{ agents: AgentChoice[] }>("agents");
  const problem = error ?? agents.error;
  const retry = () => {
    reload();
    agents.reload();
  };
  if (problem) return <Problem text={problem} retry={retry} />;
  if (!data || !agents.data) {
    return <Loading shape="rows">Reading what the agent gets from each repo</Loading>;
  }
  return <Ask path={path} ask={data} agents={agents.data.agents} reload={reload} />;
}

type Props = { path: string; ask: AskState; agents: AgentChoice[]; reload: () => void };

function Ask({ path, ask, agents, reload }: Props) {
  const place = `${ask.place}/1`;
  const state = useLoad<TerminalState>(`plans/${place}/agent`, () => 2);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  // Another start needs another terminal, also when it is the same agent.
  const [turn, setTurn] = useState(0);
  const send = async (what: string, to: string, body?: object) => {
    setBusy(what);
    setProblem(undefined);
    try {
      await call(to, "POST", body);
      if (body) setTurn((old) => old + 1);
    } catch (reason) {
      setProblem(messageOf(reason));
      reload();
    } finally {
      setBusy(undefined);
      state.reload();
    }
  };
  const own = agents.flatMap((one) =>
    one.id === "codex" ? [] : [{ ...one, id: one.id satisfies AskAgent }],
  );
  const { running, agent, folder } = state.data ?? {};
  const nameOf = (id: string) => agents.find((one) => one.id === id)?.name ?? id;
  return (
    <div className="mt-7 grid gap-4">
      {running && agent ? (
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-2">
            <Spinner size={16} />
            {nameOf(agent)} is running.
          </span>
          <Button busy={busy === "stop"} onClick={() => send("stop", `plans/${place}/agent/stop`)}>
            {busy === "stop" ? "Stopping" : "Stop"}
          </Button>
        </div>
      ) : (
        <p className="type-body max-w-[780px]">
          Ask about all repos of this workspace at once. The agent gets a new copy of their code,
          with their rules, skills, MCP servers, stories and plans. Your own folders are not
          touched, and changes in the copy never reach GitHub.
        </p>
      )}
      {problem && <Problem text={problem} />}
      {agent && <Screen key={turn} place={place} fresh={turn > 0} onEnd={state.reload} />}
      {folder && agent && (
        <p className="text-quiet">
          Works in <Code>{folder}</Code> with your login. You decide what it may do.
        </p>
      )}
      {state.error && <Problem text={state.error} retry={state.reload} />}
      {state.data &&
        !running &&
        own.map(({ id, name, install, installed }) => {
          const { servers, problems, digest } = ask.agents[id];
          return (
            <Section key={id} title={name}>
              {problems.map((text) => (
                <Problem key={text} text={text} />
              ))}
              <Servers servers={servers} />
              {id === "claude" && installed && (
                <p className="mb-4 max-w-[780px]">
                  The first time, it asks if you trust the folder. Without a yes, it does not use
                  the rules, skills and MCP servers of your repos.
                </p>
              )}
              {installed ? (
                <Button
                  busy={busy === id}
                  disabled={busy !== undefined}
                  onClick={() => send(id, path, { agent: id, digest, ...SIZE })}
                >
                  {busy === id ? "Copying the repos" : `Ask ${name}`}
                </Button>
              ) : (
                <>
                  <p className="mb-1.5 text-quiet">
                    {name} is not installed. Install it in a terminal:
                  </p>
                  <Command>{install}</Command>
                </>
              )}
            </Section>
          );
        })}
    </div>
  );
}

const Servers = ({ servers }: { servers: AskServer[] }) =>
  servers.length === 0 ? (
    <p className="mb-4 text-quiet">These repos have no MCP servers for it.</p>
  ) : (
    <>
      <p className="mb-3">These MCP servers of your repos start with it:</p>
      <ul className="mb-4 border-t border-ink">
        {servers.map(({ name, repos, does, isLocal, needs }) => (
          <li key={name} className="grid gap-1 border-b border-line py-2.5">
            <span className="font-semibold">{name}</span>
            <span className="wrap-anywhere">
              {isLocal ? "Runs on this computer: " : "Connects to "}
              <Code>{does}</Code>
            </span>
            <span className="text-quiet">From {repos.join(", ")}</span>
            {needs.length > 0 && (
              <span>
                Does not work yet. Set {needs.join(", ")} in the terminal where you start Forge.
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
