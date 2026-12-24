import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import type { AgentChoice, AgentId, TerminalState } from "../agent/terminal.js";
import { call, type Loaded, messageOf, useLoad } from "./api.js";
import { Command, Icon, Problem, Skeleton } from "./parts.js";

/** Until the page knows how much room there is. */
const SIZE = { cols: 80, rows: 24 };

/** What another part of the page asked for. Not in the address, so a link can never start an agent. */
let asked: { place: string; agent: AgentId } | undefined;
export const startOn = (place: string, agent: AgentId) => {
  asked = { place, agent };
};

type Props = { place: string; state: Loaded<TerminalState> };

/** Starts an agent of this computer and shows its terminal. */
export function AgentView({ place, state: { data, error, reload } }: Props) {
  const choices = useLoad<{ agents: AgentChoice[] }>("agents");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Another start needs another terminal, also when it is the same agent.
  const [turn, setTurn] = useState(0);
  const send = async (action: string, body?: unknown) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`plans/${place}/agent/${action}`, "POST", body);
      if (action === "start") setTurn((old) => old + 1);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const ready = !!data && !!choices.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: it starts once, when it can.
  useEffect(() => {
    if (!ready || asked?.place !== place) return;
    const { agent } = asked;
    asked = undefined;
    if (!data.running) send("start", { agent, ...SIZE });
  }, [ready, place]);
  if (!data || !choices.data) {
    const text = error ?? choices.error;
    const retry = () => {
      reload();
      choices.reload();
    };
    return text ? <Problem text={text} retry={retry} /> : <Skeleton rows={2} />;
  }
  const { agents } = choices.data;
  const missing = agents.filter(({ installed }) => !installed);
  const nameOf = (id: string) => agents.find((one) => one.id === id)?.name ?? id;
  return (
    <div className="form agent">
      {data.running && data.agent ? (
        <p className="links">
          <span>{nameOf(data.agent)} is running.</span>
          <button type="button" disabled={busy} onClick={() => send("stop")}>
            {busy ? "Stopping…" : "Stop"}
          </button>
        </p>
      ) : (
        <>
          <p className="links">
            {agents
              .filter(({ installed }) => installed)
              .map(({ id, name }) => (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  onClick={() => send("start", { agent: id, ...SIZE })}
                >
                  Start {name}
                </button>
              ))}
          </p>
          {missing.length > 0 &&
            (missing.length === agents.length ? (
              <Missing agents={missing} />
            ) : (
              <details className="fold">
                <summary>
                  <Icon name="open" />
                  Install another agent
                </summary>
                <Missing agents={missing} />
              </details>
            ))}
        </>
      )}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {data.agent && <Screen key={turn} place={place} fresh={turn > 0} onEnd={reload} />}
      <p className="quiet">
        It works in <code>{data.folder}</code> with your login, and can do what you allow it to do.
      </p>
    </div>
  );
}

const Missing = ({ agents }: { agents: AgentChoice[] }) =>
  agents.map(({ id, name, install }) => (
    <div key={id} className="missing">
      <p className="quiet">{name} is not installed. Install it in a terminal:</p>
      <Command>{install}</Command>
    </div>
  ));

type ScreenProps = {
  place: string;
  /** This page started the agent, so nobody has answered what it asks the terminal. */
  fresh: boolean;
  onEnd: () => void;
};

function Screen({ place, fresh, onEnd }: ScreenProps) {
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    if (!box.current) return;
    const stop = new AbortController();
    const terminal = new Terminal({
      ...SIZE,
      fontSize: 13,
      scrollback: 5_000,
      screenReaderMode: true,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(box.current);

    // One request at a time, so the keys arrive in the order of the person.
    let keys = "";
    let sending = false;
    const send = async () => {
      if (sending) return;
      sending = true;
      while (keys) {
        const data = keys;
        keys = "";
        try {
          await call(`plans/${place}/agent/keys`, "POST", { data });
        } catch (error) {
          if (!stop.signal.aborted) setProblem(messageOf(error));
        }
      }
      sending = false;
    };
    const resize = ({ cols, rows }: { cols: number; rows: number }) =>
      // It fails only after the agent ended, and then the size does not matter.
      call(`plans/${place}/agent/size`, "POST", { cols, rows }).catch(() => {});

    const read = async () => {
      const response = await fetch(`../api/plans/${place}/agent/output`, { signal: stop.signal });
      const reader = response.body?.getReader();
      if (!response.ok || !reader) throw new Error("Forge cannot show the terminal. Reload.");
      const listen = () =>
        terminal.onData((data) => {
          keys += data;
          send();
        });
      if (fresh) listen();
      const first = await reader.read();
      const { value } = first;
      if (value) await new Promise<void>((done) => terminal.write(value, done));
      if (stop.signal.aborted) return;
      // An earlier terminal answered what is in the old output. The agent must not get it twice.
      if (!fresh) listen();
      terminal.onResize(resize);
      fit.fit();
      resize(terminal);
      terminal.focus();
      for (let part = first; !part.done; ) {
        part = await reader.read();
        if (part.value) terminal.write(part.value);
      }
      terminal.options.disableStdin = true;
      onEnd();
    };
    read().catch((error) => {
      if (!stop.signal.aborted) setProblem(messageOf(error));
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(box.current);
    return () => {
      stop.abort();
      observer.disconnect();
      terminal.dispose();
    };
  }, [place, fresh, onEnd]);
  return (
    <>
      <div ref={box} className="screen" />
      {problem && <Problem text={problem} />}
    </>
  );
}
