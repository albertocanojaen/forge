import { useState } from "react";
import type { Unapproved } from "../../../../src/github/autopilot.js";
import type { AutopilotState } from "../../../../src/server/app.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input, Select } from "../components/form.js";
import { Fold, LINK, Loading, Out, Plain, Problem, Section, Text } from "../components/parts.js";
import { Signal } from "../components/sidebar.js";
import { notify, notifyUndo, type Undoable } from "../components/toasts.js";
import { BACKGROUND } from "../links.js";

type Choice = { goal: string; max_per_day: number; max_open_pulls: number };

/** Lets the service start the next story of a goal, and says why it does not. */
export function AutopilotView({ repo }: { repo: string }) {
  const path = `repos/${repo}/autopilot`;
  const { data, error, reload } = useLoad<AutopilotState>(path, () => 120);
  const [choice, setChoice] = useState<Choice>();
  const [problem, setProblem] = useState<string>();
  /** Which button was pressed. */
  const [busy, setBusy] = useState<string>();
  const off = busy !== undefined;
  if (!data) {
    if (error) return <Problem text={error} retry={reload} />;
    return (
      <Section title="Start stories automatically" className="mt-12">
        <Loading shape="text" count={1}>
          Reading the settings
        </Loading>
      </Section>
    );
  }

  const { settings, goals, service, next, why, stopped, unapproved = [] } = data;
  const send = async (name: string, method: string, body?: unknown, place = path) => {
    setBusy(name);
    setProblem(undefined);
    try {
      const answer = await call<Partial<Undoable>>(place, method, body);
      setChoice(undefined);
      if (answer.undo) {
        const loads = [path];
        notifyUndo("Stories do not start automatically any more.", { undo: answer.undo }, loads);
      } else {
        notify(method === "PUT" ? "Stories start automatically now." : "The text is approved.");
      }
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      reload();
    }
  };
  const now: Choice = settings
    ? {
        goal: settings.goal,
        max_per_day: settings.max_per_day,
        max_open_pulls: settings.max_open_pulls,
      }
    : { goal: goals[0] ?? "", max_per_day: 10, max_open_pulls: 2 };
  const wrong = problem ?? data.error ?? error;
  return (
    <Section
      title="Start stories automatically"
      className="mt-12"
      aside={
        !choice && (
          <span className="flex flex-wrap gap-2">
            {stopped && (
              <Button
                busy={busy === "again"}
                disabled={off}
                onClick={() => send("again", "PUT", now)}
              >
                Start again
              </Button>
            )}
            {(settings || goals.length > 0) && (
              <Button disabled={off} onClick={() => setChoice(now)}>
                {settings ? "Change" : "Set up"}
              </Button>
            )}
            {settings && (
              <Button busy={busy === "off"} disabled={off} onClick={() => send("off", "DELETE")}>
                Switch off
              </Button>
            )}
          </span>
        )
      }
    >
      {!settings && !choice && (
        <p className="text-quiet">
          {goals.length > 0
            ? "Off. You start each story."
            : "Off. It works on the stories of a sprint, and this repo has no open one."}
        </p>
      )}
      {choice && (
        <form
          className="grid max-w-[480px] gap-5 border-t border-ink pt-5"
          onSubmit={(event) => {
            event.preventDefault();
            send("on", "PUT", choice);
          }}
        >
          <Field label="Sprint">
            <Select
              value={choice.goal}
              onChange={({ target }) => setChoice({ ...choice, goal: target.value })}
            >
              {[...new Set([choice.goal, ...goals])].map((goal) => (
                <option key={goal}>{goal}</option>
              ))}
            </Select>
          </Field>
          <Field label="Most for 24 hours, in dollars (in credits with Copilot)">
            <Input
              type="number"
              min={0.01}
              max={10_000}
              step="any"
              required
              value={choice.max_per_day || ""}
              onChange={({ target }) =>
                setChoice({ ...choice, max_per_day: target.valueAsNumber || 0 })
              }
            />
          </Field>
          <Field label="Most open pull requests of Forge">
            <Input
              type="number"
              min={1}
              max={50}
              required
              value={choice.max_open_pulls || ""}
              onChange={({ target }) =>
                setChoice({ ...choice, max_open_pulls: target.valueAsNumber || 0 })
              }
            />
          </Field>
          <p className="text-quiet">
            Runs then cost money without asking you. It starts one story after the other, and stops
            after two failed runs in a row. It never merges.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="main" busy={busy === "on"}>
              Switch on
            </Button>
            <Button onClick={() => setChoice(undefined)}>Cancel</Button>
          </div>
        </form>
      )}
      {wrong && <Problem text={wrong} />}
      {settings && !choice && (
        <>
          {!service && (
            <p className="mb-3 border border-line px-4 py-3">
              The service does not run, so nothing starts.{" "}
              <a href={BACKGROUND} className={LINK}>
                Open the service
              </a>
            </p>
          )}
          <p role="status">
            <span className="font-semibold">{settings.goal}.</span>{" "}
            {next ? `Next: #${next.number} ${next.title}` : <Text>{why ?? ""}</Text>}
          </p>
        </>
      )}
      {unapproved.length > 0 && !choice && (
        <>
          <p className="mt-6 mb-3 text-quiet">
            These are from people without write access, so they wait for you.
          </p>
          <ul className="border-t border-ink">
            {unapproved.map((one) => (
              <Waiting
                key={`${one.number} ${one.digest}`}
                story={one}
                busy={busy === one.digest}
                disabled={off}
                approve={() =>
                  send(
                    one.digest,
                    "POST",
                    { number: one.number, digest: one.digest },
                    `${path}/approve`,
                  )
                }
              />
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

type WaitingProps = { story: Unapproved; busy: boolean; disabled: boolean; approve: () => void };

const Waiting = ({
  story: { number, title, author, text, url },
  busy,
  disabled,
  approve,
}: WaitingProps) => (
  <li className="border-b border-line">
    <Fold
      title={
        <>
          <span className="min-w-0 font-semibold wrap-anywhere">{title}</span>
          <span className="flex flex-none items-center gap-1.5">
            <Signal />
            From {author}
          </span>
        </>
      }
    >
      <Plain>{text}</Plain>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Button busy={busy} disabled={disabled} onClick={approve}>
          Approve this text
        </Button>
        <Out href={url}>Issue #{number}</Out>
      </div>
    </Fold>
  </li>
);
