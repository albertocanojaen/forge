import { useState } from "react";
import type { VersionState } from "../../../src/core/version.js";
import { call, messageOf, refresh, useLoad } from "./api.js";
import { Button } from "./components/button.js";
import { Code, Out, Problem, Section } from "./components/parts.js";

/** npm gets the question, so it is a rare one. */
export const useVersion = () => useLoad<VersionState>("version", () => 3_600);

/** Which Forge is here, which one runs, and the way to a newer one. */
export function VersionPart({ onChange }: { onChange: () => void }) {
  const { data, error, reload } = useVersion();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState<"update" | "restart">();
  const [problem, setProblem] = useState<string>();
  async function act(what: "update" | "restart", send: () => Promise<unknown>) {
    setBusy(what);
    setProblem(undefined);
    try {
      await send();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(undefined);
      setAsked(false);
      await refresh("version");
      onChange();
    }
  }
  if (error) return <Problem text={error} retry={reload} />;
  if (!data) return null;
  const { own, installed, newest, notes, service } = data;
  const isOldPage = own !== installed;
  return (
    <Section title="Version">
      {problem && <Problem text={problem} />}
      <p>
        Forge {installed} is installed.
        {newest && (
          <>
            {" "}
            Forge {newest} is available. {notes && <Out href={notes}>What is new</Out>}
          </>
        )}
      </p>
      {data.problem && <p className="mt-2 text-quiet">{data.problem}</p>}
      {newest && !data.problem && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {asked ? (
            <>
              <Button
                variant="main"
                busy={busy === "update"}
                onClick={() => act("update", () => call("version", "POST", { version: newest }))}
              >
                {busy === "update"
                  ? "Installing"
                  : `Install ${newest}${service.running ? " and restart the service" : ""}`}
              </Button>
              <Button disabled={busy !== undefined} onClick={() => setAsked(false)}>
                Not now
              </Button>
            </>
          ) : (
            <Button variant="main" onClick={() => setAsked(true)}>
              Update to {newest}
            </Button>
          )}
        </div>
      )}
      {isOldPage && (
        <p role="alert" className="mt-4">
          This page still runs Forge {own}. Press Ctrl+C in the terminal of <Code>forge ui</Code>,
          and start it again. An agent that you talk to on the page ends then.
        </p>
      )}
      {service.isOld && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p>
            The service still runs{" "}
            {service.version ? `Forge ${service.version}` : "an older version"}.
          </p>
          <Button
            busy={busy === "restart"}
            disabled={busy !== undefined}
            onClick={() => act("restart", () => call("daemon/restart", "POST"))}
          >
            Start it with {installed}
          </Button>
        </div>
      )}
    </Section>
  );
}
