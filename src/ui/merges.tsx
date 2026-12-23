import { useState } from "react";
import type { Merges, OpenPull } from "../github/merges.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton } from "./parts.js";
import "./merges.css";

// The page takes only types from the server, so the names of the buttons are here again.
const BUTTONS = { squash: "Squash and merge", merge: "Create a merge commit" } as const;
type Row = OpenPull & { blocker?: string };
type Answer = Omit<Merges, "pulls"> & { pulls: Row[] };

const KINDS = {
  work: "Change",
  release: "Release",
  hotfix: "Hotfix",
  sync: "Sync",
} as const;
const commits = (count: number) => (count === 1 ? "1 commit" : `${count} commits`);

/** The open pull requests, each with the one right way to merge it. */
export function MergesView({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Answer>(`repos/${repo}/merges`, () => 30);
  const [busy, setBusy] = useState<number>();
  const [done, setDone] = useState<string>();
  const [problem, setProblem] = useState<string>();
  if (!data) return error ? <Problem text={error} retry={reload} /> : <Skeleton rows={4} />;

  const act = async (id: number, path: string, body: unknown) => {
    setBusy(id);
    setProblem(undefined);
    setDone(undefined);
    try {
      setDone((await call<{ text: string }>(`repos/${repo}/${path}`, "POST", body)).text);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      reload();
    }
  };
  const { work, release } = data.branches;
  return (
    <section>
      <h3>Pull requests</h3>
      <p className="quiet">
        {release
          ? `Changes go to ${work} as one commit. A release goes from ${work} to ${release} with a merge commit, so that both keep the same history.`
          : `Every change goes to ${work} as one commit.`}
      </p>
      {done && (
        <p className="done merged-now" role="status">
          <Icon name="review" />
          <span>{done}</span>
        </p>
      )}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {data.pulls.length === 0 ? (
        <p className="empty">Nothing is open.</p>
      ) : (
        <ul className="stories merges">
          {data.pulls.map((pull) => {
            const { number, title, url, base, head, sha, draft, route, blocker } = pull;
            return (
              <li key={number} className="story">
                <div>
                  <p>
                    <Out href={url}>{title}</Out> <span className="quiet">#{number}</span>
                  </p>
                  <p className="quiet">
                    {"kind" in route && `${KINDS[route.kind]}: `}
                    <code>{head}</code> into <code>{base}</code>
                    {draft && ", draft"}
                  </p>
                  <p className="quiet">{blocker ?? ("why" in route ? route.why : "")}</p>
                </div>
                {"method" in route && (
                  <button
                    type="button"
                    disabled={blocker !== undefined || busy !== undefined}
                    onClick={() => act(number, `merges/${number}`, { sha })}
                  >
                    {busy === number ? "Merging…" : BUTTONS[route.method]}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data.waiting > 0 && (
        <div className="note release">
          <p>
            {release} does not have {commits(data.waiting)} of {work}. Look at staging before you
            release.
          </p>
          <button type="button" disabled={busy !== undefined} onClick={() => act(0, "release", {})}>
            {busy === 0 ? "Opening…" : "Open the release"}
          </button>
        </div>
      )}
    </section>
  );
}
