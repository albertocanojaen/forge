import { z } from "zod";
import { criterionResultSchema } from "./criteria.js";
import { toolsSchema } from "./run-record.js";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const noteSchema = z.strictObject({
  version: z.literal(1),
  run: z.int().positive(),
  /** The commit on the pull request that has exactly this patch. */
  commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  patch: sha256,
  fingerprint: sha256,
  tools: toolsSchema.optional(),
  criteria: z
    .array(criterionResultSchema.pick({ id: true, status: true }))
    .min(1)
    .max(1_000),
});
/**
 * What a person's computer says about a commit, for a program that reads the pull request. Anybody
 * who can edit the text can write it, so it is never proof, and only shown next to the one of CI.
 */
export type LocalNote = z.infer<typeof noteSchema>;

const START = "<!-- forge:local ";
const END = " -->";

/** On one line. It holds only ids and numbers, so nothing in it can end the comment. */
export const writeLocalNote = (note: LocalNote): string =>
  `${START}${JSON.stringify(noteSchema.parse(note))}${END}`;

/** The note in a text, or `undefined` when there is none or it is not right. */
export function readLocalNote(text: string): LocalNote | undefined {
  const line = text.split(/\r?\n/).findLast((one) => one.startsWith(START) && one.endsWith(END));
  if (!line) return undefined;
  try {
    return noteSchema.parse(JSON.parse(line.slice(START.length, -END.length)));
  } catch {
    return undefined;
  }
}
