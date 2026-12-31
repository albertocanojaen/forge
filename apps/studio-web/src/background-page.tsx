import { useState } from "react";
import type { Background } from "../../../src/server/app.js";
import { call, messageOf, useLoad } from "./api.js";
import { Button } from "./components/button.js";
import { Field, Select } from "./components/form.js";
import { Icon } from "./components/icon.js";
import {
  Command,
  Empty,
  Loading,
  Page,
  PageHeader,
  Plain,
  Problem,
  Section,
} from "./components/parts.js";
import { notify } from "./components/toasts.js";
import { VersionPart } from "./version.js";

const STATES = {
  running: { word: "Running", icon: "check", color: "" },
  stopped: { word: "Stopped", icon: "minus", color: "" },
  failed: { word: "Failed", icon: "close", color: "text-bad" },
} as const;

/** The service of `forge daemon`. This page is another process, so it can also start it again. */
export function BackgroundPage() {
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
  async function allow(workers: number) {
    setProblem(undefined);
    try {
      await call("daemon/workers", "PUT", { workers });
      notify(workers === 1 ? "One story runs here at a time." : `${workers} stories can run here.`);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      reload();
    }
  }
  const { room = 1, now = 1 } = data?.workers ?? {};
  // A choice from a bigger computer, or from the file, stays visible.
  const choices = Array.from({ length: Math.max(room, now) }, (_, i) => i + 1);
  const running = data?.state === "running";
  const state = data?.installed ? STATES[data.state] : undefined;
  return (
    <Page>
      <PageHeader
        title="Background"
        intro="As a service in WSL2, Forge watches your repos while you do something else."
      >
        {data?.installed && (
          <Button
            variant={running ? "plain" : "main"}
            busy={busy}
            onClick={() => change(running ? "stop" : "start")}
          >
            {running ? "Stop" : "Start"}
          </Button>
        )}
      </PageHeader>
      <VersionPart onChange={reload} />
      {problem && <Problem text={problem} />}
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="rows" count={1}>
          Asking the service
        </Loading>
      )}
      {data && !data.installed && (
        <Empty text="Forge does not run in the background. Run this in a terminal. It asks before it changes anything in Windows.">
          <Command>forge daemon install</Command>
        </Empty>
      )}
      {data && state && (
        <>
          <p
            role="status"
            className={`mt-7 flex min-h-13 items-center gap-3 border-t border-b border-t-ink border-b-line ${state.color}`}
          >
            <Icon name={state.icon} />
            <span className="font-[650]">{state.word}</span>
            {data.since && <span className="text-quiet">since {data.since}</span>}
          </p>
          <Section title="Stories on this computer">
            <Field
              label="Runs at once"
              hint={`This computer has room for ${room}. Runs here and in CI share the limit of their workspace.`}
              className="max-w-[372px]"
            >
              <Select value={now} onChange={({ target }) => allow(Number(target.value))}>
                {choices.map((count) => (
                  <option key={count}>{count}</option>
                ))}
              </Select>
            </Field>
          </Section>
          <Section title="Log">
            <Plain>{data.log || "The log is empty."}</Plain>
          </Section>
        </>
      )}
    </Page>
  );
}
