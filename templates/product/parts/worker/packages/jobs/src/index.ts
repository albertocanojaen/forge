import type { Database, Prisma } from "@app/db";
import { z } from "zod";

/** Every kind of job, with its data. Keep the data small: ids, not whole records. */
export const JOBS = {
  "note.added": z.object({ noteId: z.string() }),
} as const;
export type JobKind = keyof typeof JOBS;
export type JobData<K extends JobKind> = z.infer<(typeof JOBS)[K]>;

/** A job can run twice, for example when the worker stops at a bad moment. That must do no harm. */
export type Handlers = { [K in JobKind]: (data: JobData<K>) => Promise<void> };

export const MAX_ATTEMPTS = 5;
/** After this time a job without a result starts again, so no job may take longer. */
const LOST_MS = 10 * 60_000;
const RETRY_MS = 10_000;

/** Adds a job. Give it the transaction of the change that the job belongs to. */
export async function addJob<K extends JobKind>(
  db: Prisma.TransactionClient,
  kind: K,
  data: JobData<K>,
  runAt?: Date,
): Promise<void> {
  await db.job.create({ data: { kind, data: JOBS[kind].parse(data), ...(runAt && { runAt }) } });
}

/** Runs the next job, if one is due. Several workers never take the same one. */
export async function runNextJob(
  db: Database,
  handlers: Handlers,
  now = new Date(),
): Promise<"none" | "done" | "failed"> {
  const [job] = await db.$queryRaw<{ id: string; kind: string; data: unknown; attempts: number }[]>`
    UPDATE jobs SET attempts = attempts + 1, run_at = ${new Date(now.getTime() + LOST_MS)}
    WHERE id = (
      SELECT id FROM jobs WHERE run_at <= ${now} AND attempts < ${MAX_ATTEMPTS}
      ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING id, kind, data, attempts`;
  if (!job) return "none";
  try {
    await handle(handlers, job.kind, job.data);
    await db.job.delete({ where: { id: job.id } });
    return "done";
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // Each wait is longer: 20 seconds, then 40, 80 and 160. The last failure stays in the table.
    const runAt = new Date(now.getTime() + RETRY_MS * 2 ** job.attempts);
    await db.job.update({ where: { id: job.id }, data: { error: text.slice(0, 1_000), runAt } });
    return "failed";
  }
}

async function handle(handlers: Handlers, kind: string, data: unknown): Promise<void> {
  if (!Object.hasOwn(JOBS, kind)) throw new Error(`There is no job "${kind}".`);
  const known = kind as JobKind;
  await handlers[known](JOBS[known].parse(data));
}
