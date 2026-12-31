import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openJournal } from "./journal.js";
import { createProject, now } from "./local.fake.js";
import { cleanUp } from "./recovery.js";
import { keepCommit, sourceOf } from "./source.js";
import { prepareWorkspace } from "./workspace.js";

let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject({ "a.txt": "a" });
});
afterEach(() => project.remove());
const journal = () => openJournal({ data: project.data, now });

it("AC4 of #256 gets a commit without files, hooks or the login, and a worker can start from it", async () => {
  const { data, repo, git } = project;
  const get = (sha: string) =>
    keepCommit({ ...{ data, repo: "o/r", sha, token: "secret-token" }, url: `file://${repo}` });
  const folder = await get(project.baseSha);
  expect(folder).toBe(sourceOf(data, "O/R"));
  git("commit", "--quiet", "--allow-empty", "--message", "next");
  const next = git("rev-parse", "HEAD");
  await get(next);
  expect(readdirSync(folder)).toEqual([".git"]);
  const basic = Buffer.from("x-access-token:secret-token").toString("base64");
  // It looked everywhere and found nothing.
  expect(spawnSync("grep", ["-rlE", `secret-token|${basic}`, folder]).status).toBe(1);
  // The older commit is still there, for a run that began with it.
  for (const [i, baseSha] of [project.baseSha, next].entries()) {
    const id = { run: 5 + i, attempt: 1 };
    const { checkout } = prepareWorkspace({ data, id, source: folder, baseSha });
    expect(existsSync(join(checkout, "a.txt"))).toBe(true);
  }
});

it("AC4 of #256 forgets the commits that nobody needs after a while", async () => {
  const [used, unused] = [sourceOf(project.data, "o/r"), sourceOf(project.data, "o/s")];
  for (const folder of [used, unused]) {
    mkdirSync(folder, { recursive: true });
    utimesSync(folder, 1, 1);
  }
  const { lease, workItem } = project.previewed({ "b.txt": "b" });
  const { request } = lease.entry();
  lease.release();
  journal().claim({
    ...{ repository: "o/r", runtime: "claude-code", limit: 1 },
    ...{ workItem: { ...workItem, issue: 10 }, request: { ...request, clone: used } },
  });
  await cleanUp({ data: project.data, journal: journal(), now: now() });
  expect([existsSync(used), existsSync(unused)]).toEqual([true, false]);
});
