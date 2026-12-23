import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "@app/db";
import { runNextJob } from "@app/jobs";
import { z } from "zod";
import { createHandlers } from "./handlers.ts";

const { DATABASE_URL, WORKER_PORT } = z
  .object({ DATABASE_URL: z.url(), WORKER_PORT: z.coerce.number().int().positive().default(4001) })
  .parse(process.env);
const db = connect(DATABASE_URL);
const handlers = createHandlers(db);

// Healthy as long as it can read the jobs, or works on one.
let lastPoll = Date.now();
const health = createServer((_, response) => {
  response.writeHead(Date.now() - lastPoll < 11 * 60_000 && !broken ? 200 : 503).end();
}).listen(WORKER_PORT);

let broken = false;
const stop = new AbortController();
// The job that runs now is finished first.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop.abort());

console.log("The worker waits for jobs.");
while (!stop.signal.aborted) {
  let result: "none" | "done" | "failed" = "none";
  try {
    lastPoll = Date.now();
    result = await runNextJob(db, handlers);
    broken = false;
    if (result === "failed") console.error("A job failed. The table jobs says why.");
  } catch (error) {
    broken = true;
    console.error("The worker cannot reach the database.", error);
  }
  if (result === "none") await sleep(1_000, undefined, { signal: stop.signal }).catch(() => {});
}
health.close();
await db.$disconnect();
