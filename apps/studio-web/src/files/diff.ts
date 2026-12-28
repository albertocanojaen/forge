export type DiffLine = {
  kind: "added" | "removed" | "same" | "place";
  text: string;
  /** Its number before and after the change, when the text says where it is. */
  before?: number;
  after?: number;
};

const PLACE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Reads a change as GitHub or Forge writes it: "+", "-" or a space before each line. */
export function linesOf(diff: string): DiffLine[] {
  let at: { before: number; after: number } | undefined;
  return diff
    .replace(/\n$/, "")
    .split("\n")
    .map((line): DiffLine => {
      const place = PLACE.exec(line);
      if (place) {
        at = { before: Number(place[1]), after: Number(place[2]) };
        return { kind: "place", text: line };
      }
      const text = line.slice(1);
      if (line.startsWith("+")) {
        return { kind: "added", text, ...(at && { after: at.after++ }) };
      }
      if (line.startsWith("-")) {
        return { kind: "removed", text, ...(at && { before: at.before++ }) };
      }
      // Such as "\\ No newline at end of file", or "…" where lines were left out.
      if (!line.startsWith(" ") && line !== "") return { kind: "place", text: line };
      return { kind: "same", text, ...(at && { before: at.before++, after: at.after++ }) };
    });
}
