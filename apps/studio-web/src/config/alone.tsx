import { useState } from "react";
import type { Backlog, BacklogIssue } from "../../../../src/github/starter.js";
import type { UnattendedState } from "../../../../src/local/unattended.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Fold, Loading, Out, Plain, Problem, Section, Text } from "../components/parts.js";
import { notify } from "../components/toasts.js";

const TITLE = "Start stories here by itself";

/** Lets the service start stories on this computer, each one with the text that a person approved. */
export function AloneView({ repo }: { repo: string }) {
  const path = `repos/${repo}/local/unattended`;
  const { data, error, reload } = useLoad<UnattendedState>(path, () => 20);
  const [limit, setLimit] = useState<number>();
  const [problem, setProblem] = useState<string>();
  /** Which button was pressed. */
  const [busy, setBusy] = useState<string>();
  if (!data) {
    if (error) return <Problem text={error} retry={reload} />;
    return (
      <Section title={TITLE}>
        <Loading shape="text" count={1}>
          Reading the settings
        </Loading>
      </Section>
    );
  }
  const { settings, next, why } = data;
  const send = async (name: string, said: string, method: string, part = "", body?: unknown) => {
    setBusy(name);
    setProblem(undefined);
    try {
      await call(`${path}${part}`, method, body);
      setLimit(undefined);
      notify(said);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      reload();
    }
  };
  const allow = (name: string, dollars: number) =>
    send(name, "The service starts what you approve.", "PUT", "", {
      max_per_day: dollars,
      confirmed: true,
    });
  const off = busy !== undefined;
  return (
    <Section
      title={TITLE}
      aside={
        limit === undefined && (
          <span className="flex flex-wrap gap-2">
            {settings?.stopped && (
              <Button
                busy={busy === "again"}
                disabled={off}
                onClick={() => allow("again", settings.max_per_day)}
              >
                Start again
              </Button>
            )}
            {(settings || !data.problem) && (
              <Button disabled={off} onClick={() => setLimit(settings?.max_per_day ?? 10)}>
                {settings ? "Change" : "Set up"}
              </Button>
            )}
            {settings && (
              <Button
                busy={busy === "off"}
                disabled={off}
                onClick={() => send("off", "Nothing starts here by itself any more.", "DELETE")}
              >
                Switch off
              </Button>
            )}
          </span>
        )
      }
    >
      {limit !== undefined ? (
        <form
          className="grid max-w-[480px] gap-5 border-t border-ink pt-5"
          onSubmit={(event) => {
            event.preventDefault();
            allow("on", limit);
          }}
        >
          <Field label="Most for 24 hours, in dollars">
            <Input
              type="number"
              min={0.01}
              max={10_000}
              step="any"
              required
              value={limit || ""}
              onChange={({ target }) => setLimit(target.valueAsNumber || 0)}
            />
          </Field>
          <p className="text-quiet">
            Runs then cost money without asking you, one story after the other. It starts only a
            story whose exact text you approved, and each one once. It stops after two failed runs
            in a row. It never publishes a patch: you read it, and you decide.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="main" busy={busy === "on"} disabled={off}>
              Switch on
            </Button>
            <Button onClick={() => setLimit(undefined)}>Cancel</Button>
          </div>
        </form>
      ) : (
        !settings && (
          <p className="text-quiet wrap-anywhere">
            Off. You start each story. {data.problem && <Text>{data.problem}</Text>}
          </p>
        )
      )}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {settings && limit === undefined && (
        <>
          <p role="status" className="wrap-anywhere">
            <span className="font-semibold">At most ${settings.max_per_day} for 24 hours.</span>{" "}
            {next ? `Next: #${next.number} ${next.title}` : <Text>{why ?? ""}</Text>}
          </p>
          <Approvals repo={repo} settings={settings} busy={busy} send={send} />
        </>
      )}
    </Section>
  );
}

type ApprovalsProps = {
  repo: string;
  settings: NonNullable<UnattendedState["settings"]>;
  busy: string | undefined;
  send: (name: string, said: string, method: string, part: string, body?: unknown) => void;
};

function Approvals({ repo, settings, busy, send }: ApprovalsProps) {
  const { data, error, reload } = useLoad<Backlog>(`repos/${repo}/backlog`, () => 60);
  const found = data?.repos[0];
  if (error || found?.error) return <Problem text={error ?? found?.error ?? ""} retry={reload} />;
  if (!found) return <Loading count={2}>Reading the stories</Loading>;
  const stories = found.issues.filter(({ problem }) => !problem);
  const approvalOf = ({ number }: BacklogIssue) =>
    settings.approved.find((one) => one.number === number);
  if (stories.length === 0) {
    return <p className="mt-6 text-quiet">No open issue is ready for an agent.</p>;
  }
  return (
    <ul className="mt-6 border-t border-ink">
      {stories.map((story) => {
        const { number, title, text, url, digest, waitsFor } = story;
        const approval = approvalOf(story);
        const isApproved = approval?.digest === digest;
        const state = isApproved ? "Approved" : approval ? "Changed after you approved it" : "";
        const wait = waitsFor.length > 0 ? `Waits for ${waitsFor.join(", ")}` : "";
        const name = `${number}`;
        return (
          <li key={`${number} ${digest}`} className="border-b border-line">
            <Fold
              title={
                <>
                  <span className="min-w-0 font-semibold wrap-anywhere">{title}</span>
                  <span className="flex-none text-quiet">
                    {[state, wait].filter(Boolean).join(". ")}
                  </span>
                </>
              }
            >
              <Plain>{text}</Plain>
              <div className="mt-3 flex flex-wrap items-center gap-4">
                {isApproved ? (
                  <Button
                    busy={busy === name}
                    disabled={!!busy}
                    onClick={() =>
                      send(name, "It does not start by itself.", "DELETE", `/stories/${number}`)
                    }
                  >
                    Take the approval back
                  </Button>
                ) : (
                  <Button
                    busy={busy === name}
                    disabled={!!busy}
                    onClick={() =>
                      send(name, "The text is approved.", "POST", "/stories", { number, digest })
                    }
                  >
                    Approve this text
                  </Button>
                )}
                <Out href={url}>Issue #{number}</Out>
              </div>
            </Fold>
          </li>
        );
      })}
    </ul>
  );
}
