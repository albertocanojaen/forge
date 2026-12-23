import { useState } from "react";
import type { ServiceState } from "../daemon/service.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem, Skeleton } from "./parts.js";

type Background = ServiceState & { log: string };

const WORDS = { running: "Running", stopped: "Stopped", failed: "Failed" };
const ICONS = { running: "review", stopped: "closed", failed: "stopped" } as const;

/** The service of `forge daemon`. This page is another process, so it can also start it again. */
export function BackgroundView() {
  const { data, error, reload } = useLoad<Background>("daemon", () => 5);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function change(action: "start" | "stop") {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`daemon/${action}`, "POST");
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
      reload();
    }
  }
  const running = data?.state === "running";
  return (
    <>
      <div className="heading">
        <h2>Background</h2>
        {data?.installed && (
          <button type="button" disabled={busy} onClick={() => change(running ? "stop" : "start")}>
            {running ? "Stop" : "Start"}
          </button>
        )}
      </div>
      {problem && <Problem text={problem} />}
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && !data.installed && (
        <div className="empty">
          <h3>Forge does not run in the background</h3>
          <p>
            As a service in WSL2 it watches your repos while you do something else. Run this in a
            terminal. It asks before it changes anything in Windows.
          </p>
          <code className="command">forge daemon install</code>
        </div>
      )}
      {data?.installed && (
        <>
          <p className={`state ${ICONS[data.state]}`} role="status">
            <Icon name={ICONS[data.state]} />
            {WORDS[data.state]}
            {data.since && <span className="quiet">since {data.since}</span>}
          </p>
          <section>
            <h3>Log</h3>
            <pre className="log">{data.log || "The log is empty."}</pre>
          </section>
        </>
      )}
    </>
  );
}
