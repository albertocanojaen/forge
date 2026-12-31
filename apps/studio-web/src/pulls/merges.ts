import { useState } from "react";
import type { Merges, OpenPull } from "../../../../src/github/merges.js";
import { call, messageOf, refresh, useLoad } from "../api.js";
import { notify } from "../components/toasts.js";

export type Row = OpenPull & { blocker?: string };
type Answer = Omit<Merges, "pulls"> & { pulls: Row[] };

export const useMerges = (repo: string, enabled = true) =>
  useLoad<Answer>(`repos/${repo}/merges`, () => 10, enabled);

/** Merges a pull request or opens the release, and then reads again what is open. */
export function useMergeActions(repo: string) {
  /** The number of the pull request that merges, minus it for a change of its draft, or 0 for the release. */
  const [busy, setBusy] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const act = async (id: number, path: string, body: unknown) => {
    setBusy(id);
    setProblem(undefined);
    try {
      notify((await call<{ text: string }>(`repos/${repo}/${path}`, "POST", body)).text);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      refresh(`repos/${repo}/merges`);
      refresh(`repos/${repo}/stories`);
    }
  };
  return {
    busy,
    problem,
    /** `yes` when the person was asked about missing checks and open criteria. */
    merge: ({ number, sha, checks, open }: Row, yes = false) =>
      act(number, `merges/${number}`, {
        sha,
        ...(yes && { unchecked: checks === "none", open: open?.map(({ id }) => id) }),
      }),
    turn: ({ number, draft }: Row) => act(-number, `merges/${number}/draft`, { draft: !draft }),
    release: () => act(0, "release", {}),
  };
}

// The page takes only types from the server, so the names of the buttons are here again.
export const BUTTONS = { squash: "Squash and merge", merge: "Create a merge commit" } as const;
