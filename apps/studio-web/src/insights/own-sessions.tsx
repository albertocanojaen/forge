import { type ReactNode, useState } from "react";
import type { SessionGroup, SessionNumbers } from "../../../../src/core/sessions.js";
import type { OwnSessions } from "../../../../src/server/app.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Loading, Problem, Section } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { Figure } from "../repo/stories-view.js";

/** Such as "12.8M", because nobody compares single tokens. */
const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone: "UTC" });

/** What the person used in their own sessions of Claude Code. Off until they switch it on. */
export function OwnSessionsView({ repo, days }: { repo: string; days: number }) {
  const path = `repos/${repo}/sessions`;
  const { data, error, loading, reload } = useLoad<OwnSessions>(`${path}?days=${days}`);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const change = async (method: "PUT" | "DELETE") => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(path, method);
      await reload();
      if (method === "DELETE") {
        notify("Forge does not count your sessions any more.", {
          undo: async () => {
            await call(path, "PUT");
            await reload();
          },
        });
      }
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  };
  const numbers = data?.numbers;
  const wait = busy || loading;
  return (
    <Section
      title="Your own sessions"
      aside={
        (numbers || error) && (
          <Button busy={busy} disabled={wait} onClick={() => change("DELETE")}>
            Switch off
          </Button>
        )
      }
    >
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} retry={reload} />}
      {wait && !numbers && (
        <Loading shape="rows" count={2}>
          Reading the sessions
        </Loading>
      )}
      {data && !numbers && !error && (
        <div className="flex flex-col items-start gap-4 border-t border-ink pt-5">
          <p className="max-w-[780px]">
            Forge can count the tokens of your sessions of Claude Code for this repo. It reads their
            logs on this computer, and takes only the numbers, the models and the times. Nothing is
            sent or saved.
          </p>
          <Button busy={busy} disabled={wait} onClick={() => change("PUT")}>
            Count my sessions
          </Button>
        </div>
      )}
      {numbers && <Numbers numbers={numbers} />}
    </Section>
  );
}

function Numbers({ numbers }: { numbers: SessionNumbers & { skipped: number } }) {
  const { calls, context, models, weeks, skipped } = numbers;
  const lines = skipped === 1 ? "1 line" : `${skipped} lines`;
  return (
    <>
      {calls === 0 ? (
        <p className="border-t border-ink pt-5">No session worked on this repo in this time.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 border-t border-b border-t-ink border-b-line">
            <Figure value={short.format(calls)}>{calls === 1 ? "answer" : "answers"}</Figure>
            <Figure value={context === null ? "" : short.format(context)}>
              tokens to read for an answer, in the median
            </Figure>
          </div>
          <Table title="Tokens by model" first="Model" groups={models} nameOf={(name) => name} />
          <Table
            title="Tokens by week"
            first="Week from"
            groups={weeks}
            nameOf={(name) => day.format(new Date(name))}
          />
        </>
      )}
      <p className="mt-3 max-w-[780px] text-quiet">
        Only sessions on this computer count, in folders whose origin is this repo.
        {skipped > 0 &&
          ` Forge could not read ${lines} in the logs of all repos, and left them out.`}
      </p>
    </>
  );
}

type TableProps = {
  title: string;
  first: string;
  groups: SessionGroup[];
  nameOf: (name: string) => string;
};

const Table = ({ title, first, groups, nameOf }: TableProps) => (
  // biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard can only scroll what has the focus.
  <section className="mt-5 overflow-x-auto" aria-label={title} tabIndex={0}>
    <table className="w-full min-w-[680px] table-fixed text-left">
      <thead>
        <tr className="h-10 border-b border-line text-quiet">
          <th scope="col" className="w-[30%] pr-4 font-normal">
            {first}
          </th>
          {["Answers", "New", "Saved to cache", "Read from cache", "Written"].map((name) => (
            <th key={name} scope="col" className="pr-4 font-normal">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {groups.map(({ name, calls, tokens }) => (
          <tr key={name} className="h-11 border-b border-line">
            <th scope="row" className="py-2 pr-4 font-[650] wrap-anywhere">
              {nameOf(name)}
            </th>
            <Cell>{short.format(calls)}</Cell>
            <Cell>{short.format(tokens.input)}</Cell>
            <Cell>{short.format(tokens.cacheWrite)}</Cell>
            <Cell>{short.format(tokens.cacheRead)}</Cell>
            <Cell>{short.format(tokens.output)}</Cell>
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);
const Cell = ({ children }: { children: ReactNode }) => (
  <td className="py-2 pr-4 tabular-nums">{children}</td>
);
