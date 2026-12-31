import { readFileSync } from "node:fs";
import type { Changed, ChangedFile } from "../github/session.js";
import type { LoadedCandidate } from "./candidate.js";

/** More text than this makes the page slow. The files are all in the list. */
const MOST_TEXT = 1_000_000;

/** What a checked patch changes, in the form of a pull request. */
export function changesOf({ candidate, patchFile }: LoadedCandidate): Changed {
  // Each line of a file has a sign before it, so only Git itself writes this at the start of one.
  const parts = readFileSync(patchFile, "utf8")
    .split(/^(?=diff --git )/m)
    .filter(Boolean);
  let room = MOST_TEXT;
  const files = parts.map((part, i): ChangedFile => {
    const start = part.search(/^@@ /m);
    const head = start < 0 ? part : part.slice(0, start);
    const diff = start < 0 ? undefined : part.slice(start);
    const count = (sign: string) => diff?.split("\n").filter((one) => one.startsWith(sign)).length;
    const isShown = diff !== undefined && diff.length <= room;
    if (isShown) room -= diff.length;
    return {
      // Git lists both in the same order.
      path: candidate.paths[i] ?? head.split("\n", 1)[0] ?? "",
      status: /^new file /m.test(head)
        ? "added"
        : /^deleted file /m.test(head)
          ? "removed"
          : "modified",
      ...{ added: count("+") ?? 0, removed: count("-") ?? 0 },
      ...(isShown && { diff }),
    };
  });
  return { files, more: false };
}
