import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { PLAN_FILE, type ProjectStart, startSchema } from "../core/plan.js";
import { readUntrustedFile } from "../report/untrusted-file.js";

/** Stands for a project that has no repo yet. No owner on GitHub can have the name "-". */
export const DRAFT = "-/new";
/** The same for a template that is not in a repo yet. */
export const TEMPLATE = "-/template";
/** Stands for a whole workspace, by its name, which can have any characters. */
export const askPlace = (workspace: string) =>
  `-/ask-${createHash("sha256").update(workspace).digest("hex").slice(0, 16)}`;
export const isAsk = (place: string) => place.startsWith("-/ask-");

const titleSchema = z
  .string()
  .trim()
  .regex(/^[^\p{C}]{1,80}$/u, "A plan needs a title of 1 to 80 characters.");
const listSchema = z.array(
  z.object({
    id: z.int().positive(),
    title: titleSchema,
    done: z.boolean().default(false),
    /** The number of the issue that this plan refines. */
    issue: z.int().positive().optional(),
    /** What a new project starts from. Without it, the agent recommends something. */
    start: startSchema.optional(),
  }),
);
type Saved = z.infer<typeof listSchema>[number];
export type PlanEntry = Saved & {
  /** The milestone on GitHub, from the file of the plan. */
  sprint?: string | undefined;
  /** How many stories the file has. */
  stories: number;
};
export type Plans = ReturnType<typeof createPlans>;

const fileSchema = z.object({
  sprint: z
    .object({ name: z.string().max(200) })
    .optional()
    .catch(undefined),
  stories: z.array(z.unknown()).catch([]),
});
const MAX_PLAN = 1_000_000;

/**
 * The plans of each repo, one after the other. The first one is in the folder that Forge always
 * had for a repo, so nothing has to move. The others are next to it, where its agent cannot see them.
 */
export function createPlans(root: string) {
  const low = (repo: string) => repo.toLowerCase().split("/").slice(0, 2);
  const more = (repo: string) => join(`${root}-more`, ...low(repo));
  const folder = (repo: string, id: number) =>
    id === 1 ? join(root, ...low(repo)) : join(more(repo), String(id));

  function read(repo: string): Saved[] {
    const file = join(more(repo), "plans.json");
    let saved: Saved[] = [];
    if (existsSync(file)) {
      try {
        saved = listSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      } catch {
        throw new ExplainedError(
          `Forge cannot read ${file}. Correct it, or move it away to start a new list. The plans are in the folders next to it.`,
        );
      }
    }
    return saved.some(({ id }) => id === 1)
      ? saved
      : [
          { id: 1, title: repo === TEMPLATE ? "First template" : "First plan", done: false },
          ...saved,
        ];
  }
  function write(repo: string, plans: Saved[]) {
    const file = join(more(repo), "plans.json");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.new`, JSON.stringify(plans, null, 2));
    renameSync(`${file}.new`, file);
  }
  const titleOf = (text: string) => {
    const title = titleSchema.safeParse(text);
    if (title.success) return title.data;
    throw new ExplainedError("A plan needs a title of 1 to 80 characters. Write one.");
  };

  return {
    folder,
    /** The newest first. */
    list: (repo: string): PlanEntry[] =>
      read(repo)
        .map((plan) => ({ ...plan, ...look(folder(repo, plan.id)) }))
        .reverse(),
    has: (repo: string, id: number) => read(repo).some((one) => one.id === id),
    /** Starts one more plan. The others stay as they are. */
    add(repo: string, title: string): number {
      const plans = read(repo);
      const id = Math.max(...plans.map((one) => one.id)) + 1;
      write(repo, [...plans, { id, title: titleOf(title), done: false }]);
      return id;
    },
    /** The open plan that refines an issue, which is made when it is not there. */
    refine(repo: string, issue: number, title: string): number {
      const plans = read(repo);
      const open = plans.findLast((one) => one.issue === issue && !one.done);
      if (open) return open.id;
      const id = Math.max(...plans.map((one) => one.id)) + 1;
      const visible = title.replace(/\p{C}/gu, "");
      const short = [...`#${issue} ${visible}`].slice(0, 80).join("").trim();
      write(repo, [...plans, { id, title: titleOf(short), done: false, issue }]);
      return id;
    },
    /** The issue that a plan refines, if it does. */
    issueOf: (repo: string, id: number) => read(repo).find((one) => one.id === id)?.issue,
    startOf: (repo: string, id: number) => read(repo).find((one) => one.id === id)?.start,
    change(
      repo: string,
      id: number,
      change: {
        title?: string | undefined;
        done?: boolean | undefined;
        /** `null` leaves the choice to the agent. */
        start?: ProjectStart | null | undefined;
      },
    ) {
      const plans = read(repo);
      if (!plans.some((one) => one.id === id)) throw new ExplainedError("There is no such plan.");
      const { title, done, start } = change;
      const next = {
        ...(title !== undefined && { title: titleOf(title) }),
        ...(done !== undefined && { done }),
        ...(start !== undefined && { start: start ?? undefined }),
      };
      write(
        repo,
        plans.map((one) => (one.id === id ? { ...one, ...next } : one)),
      );
    },
    /** The draft becomes the first plan of its new repo. */
    adopt(id: number, repo: string) {
      const [from, to] = [folder(DRAFT, id), folder(repo, 1)];
      if (!existsSync(from) || existsSync(to)) return;
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(from, to);
      const drafts = read(DRAFT);
      const title = drafts.find((one) => one.id === id)?.title;
      if (title && id !== 1) write(repo, [{ id: 1, title, done: false }]);
      write(
        DRAFT,
        drafts.filter((one) => one.id !== id),
      );
    },
  };
}

/** What the list says about a plan. A file that is not ready yet counts as empty. */
function look(folder: string): Pick<PlanEntry, "sprint" | "stories"> {
  try {
    const { sprint, stories } = fileSchema.parse(
      parse(readUntrustedFile(folder, PLAN_FILE, MAX_PLAN) ?? ""),
    );
    return { sprint: sprint?.name, stories: stories.length };
  } catch {
    return { stories: 0 };
  }
}
