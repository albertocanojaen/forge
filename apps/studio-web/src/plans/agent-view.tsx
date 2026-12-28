import { useEffect, useState } from "react";
import type { AgentChoice, TerminalState } from "../../../../src/agent/terminal.js";
import { call, type Loaded, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Code, Command, Fold, Loading, Problem } from "../components/parts.js";
import { WrittenFiles } from "../files/written-files.js";
import { takeAsked } from "./asked.js";
import { Screen, SIZE } from "./screen.js";

type Props = {
  place: string;
  state: Loaded<TerminalState>;
  /** What it does with the person. It is there until one has started. */
  about: string;
  /** An agent starts, also when another screen asked for it. */
  onStart?: () => void;
};

/** Starts an agent of this computer, and shows its terminal and its files. */
export function AgentView({ place, state: { data, error, reload }, about, onStart }: Props) {
  const choices = useLoad<{ agents: AgentChoice[] }>("agents");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<string>();
  // Another start needs another terminal, also when it is the same agent.
  const [turn, setTurn] = useState(0);
  const send = async (action: string, body?: { agent: string }) => {
    setBusy(body?.agent ?? action);
    setProblem(undefined);
    if (action === "start") onStart?.();
    try {
      await call(`plans/${place}/agent/${action}`, "POST", body);
      if (action === "start") setTurn((old) => old + 1);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      reload();
    }
  };
  const ready = !!data && !!choices.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: it starts once, when it can.
  useEffect(() => {
    if (!ready) return;
    const agent = takeAsked(place);
    if (agent && !data.running) send("start", { agent, ...SIZE });
  }, [ready, place]);
  if (!data || !choices.data) {
    const text = error ?? choices.error;
    const retry = () => {
      reload();
      choices.reload();
    };
    return text ? (
      <Problem text={text} retry={retry} />
    ) : (
      <Loading shape="text" count={2}>
        Looking for your agents
      </Loading>
    );
  }
  const { agents } = choices.data;
  const installed = agents.filter((one) => one.installed);
  const missing = agents.filter((one) => !one.installed);
  const nameOf = (id: string) => agents.find((one) => one.id === id)?.name ?? id;
  return (
    <div className="grid gap-4">
      {!data.agent && <p className="type-body max-w-[780px]">{about}</p>}
      {data.running && data.agent ? (
        <div className="flex items-center justify-between gap-4">
          <span>{nameOf(data.agent)} is running.</span>
          <Button busy={busy === "stop"} onClick={() => send("stop")}>
            {busy === "stop" ? "Stopping" : "Stop"}
          </Button>
        </div>
      ) : (
        <>
          {installed.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {installed.map(({ id, name }) => (
                <Button
                  key={id}
                  busy={busy === id}
                  disabled={busy !== undefined}
                  onClick={() => send("start", { agent: id, ...SIZE })}
                >
                  Start {name}
                </Button>
              ))}
            </div>
          )}
          {missing.length > 0 &&
            (installed.length === 0 ? (
              <Missing agents={missing} />
            ) : (
              <Fold title="Install another agent">
                <Missing agents={missing} />
              </Fold>
            ))}
        </>
      )}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {data.agent && <Screen key={turn} place={place} fresh={turn > 0} onEnd={reload} />}
      <p className="text-quiet">
        Works in <Code>{data.folder}</Code> with your login. You decide what it may do.
      </p>
      <WrittenFiles place={place} written={data.written} />
    </div>
  );
}

const Missing = ({ agents }: { agents: AgentChoice[] }) => (
  <div className="grid gap-4">
    {agents.map(({ id, name, install }) => (
      <div key={id} className="grid gap-1.5">
        <p className="text-quiet">{name} is not installed. Install it in a terminal:</p>
        <Command>{install}</Command>
      </div>
    ))}
  </div>
);
