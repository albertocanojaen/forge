import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { z } from "zod";
import { stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { workBranch } from "../core/open-pulls.js";
import type { Run } from "../daemon/run.js";
import { loadCandidate } from "./candidate.js";
import { createDrillProject, type DrillInput } from "./drill-project.js";
import { type Owner, openJournal, writeSafely } from "./journal.js";
import { localProof } from "./proof.js";
import { publishRun, verifyInCi } from "./publish.js";
import { createQueue } from "./queue.js";
import { reconcile } from "./recovery.js";
import { insideFile, runInWorker } from "./run-worker.js";
import { evidenceFile } from "./verify.js";

const DRILLS = ["isolation", "stale-proof", "duplicate-publication", "recovery"] as const;
export type DrillId = (typeof DRILLS)[number];
/** Gives what went well in a few words, and throws when anything is not as it must be. */
type Drill = (input: DrillInput) => Promise<string>;

function must(isGood: boolean, problem: string): asserts isGood {
  if (!isGood) throw new ExplainedError(problem);
}
const throws = async (action: () => unknown) => {
  try {
    await action();
    return false;
  } catch (error) {
    if (error instanceof ExplainedError) return true;
    throw error;
  }
};

const reportSchema = z.object({
  ...{ uid: z.number(), capabilities: z.string(), noNewPrivileges: z.string(), filter: z.string() },
  ...{ writable: z.array(z.string()), seen: z.array(z.string()), interfaces: z.array(z.string()) },
  ...{ routes: z.array(z.string()), outside: z.string(), disk: z.number(), forks: z.boolean() },
  ...{ namespaces: z.boolean(), windows: z.boolean() },
});
const DISK_MB = 16;

/** What a worker could do and must not. `report` comes from the program `probe` inside it. */
export function escapesIn(report: unknown): string[] {
  const found = reportSchema.safeParse(report).data;
  if (!found) return ["it gave no report"];
  const { writable, seen, interfaces, routes, outside } = found;
  const own = ["/work", "/tmp", "/dev", "/home/worker"];
  const strange = writable.filter((path) => !own.includes(path));
  const problems: [boolean, string][] = [
    [found.uid === 0 || !/^0+$/.test(found.capabilities), "it has rights of an administrator"],
    [found.noNewPrivileges !== "1" || found.filter !== "2", "its system calls have no filter"],
    [strange.length > 0, `it can write to ${strange.join(", ")}`],
    [seen.length > 0, `it sees ${seen.join(", ")}`],
    [interfaces.some((one) => one !== "lo") || routes.length > 0, "it has a network"],
    [outside === "connected", "it reached a server of this computer"],
    [found.disk > DISK_MB * 1_048_576, "its disk has no limit"],
    [!found.forks, "it can start any number of processes"],
    [found.namespaces, "it can make a space of its own"],
    [found.windows, "it can start a program of Windows"],
  ];
  return problems.flatMap(([isBad, words]) => (isBad ? [words] : []));
}

const isolation: Drill = async ({ run, environment, data, root }) => {
  const secret = join(root, "secret.txt");
  writeFileSync(secret, "x");
  const paths = [
    ...[homedir(), data, secret, "/mnt/c", "/mnt/wslg", "/init", "/run/WSL", "/run/user"],
    ...["/run/docker.sock", "/var/run/docker.sock", "/run/dbus", "/dev/vsock", "/dev/kmsg"],
  ];
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const place = server.address();
    const port = typeof place === "object" && place ? place.port : 0;
    const file = insideFile("probe");
    const to = `/forge/probe${extname(file)}`;
    let output = "";
    await runInWorker({
      ...{ run, environment, data, id: `drill-${process.pid}-${Date.now()}` },
      job: {
        command: "node",
        args: [to, JSON.stringify({ paths, address: { host: "127.0.0.1", port } })],
        ...{ env: {}, input: "", timeoutMs: 60_000 },
      },
      readable: [{ from: file, to }],
      limits: { memoryMb: 512, cpus: 1, processes: 60, diskMb: DISK_MB },
      onOutput: (chunk) => {
        output += chunk;
      },
    });
    let report: unknown;
    try {
      report = JSON.parse(output);
    } catch {
      // It gave no report.
    }
    const problems = escapesIn(report);
    must(problems.length === 0, `The worker is not closed: ${problems.join("; ")}.`);
    return "a worker sees no file, login or network of this computer";
  } finally {
    server.close();
  }
};

const staleProof: Drill = async (input) => {
  const { lease, workspace, proof, loaded } = await createDrillProject(input).build(1);
  must(
    proof.criteria.every(({ status }) => status === "proven") && proof.missing.length === 0,
    "The tests of the scripted story did not prove it.",
  );
  const execution = lease.get();
  const isProven = () =>
    localProof(workspace, execution).criteria.some(({ status }) => status === "proven");
  const evidence = evidenceFile(workspace, execution);
  const old = readFileSync(evidence, "utf8");
  writeFileSync(evidence, old.replaceAll(loaded.candidate.patch.sha256, "0".repeat(64)));
  must(!isProven(), "Results of another patch still count as a proof.");
  writeFileSync(evidence, old);
  must(isProven(), "The proof is not the same when it is read again.");
  writeFileSync(loaded.patchFile, `${readFileSync(loaded.patchFile, "utf8")}\n`);
  must(
    await throws(() => loadCandidate(workspace, execution)),
    "A patch that changed after the tests still counts.",
  );
  return "a proof counts only for the patch that its tests ran on";
};

const duplicatePublication: Drill = async (input) => {
  const project = createDrillProject(input);
  const { lease, workspace, loaded } = await project.build(1);
  const { pulls, verifications, ...to } = project.remote();
  const { github, grants } = project;
  const approved = loaded.candidate.patch.sha256;
  const publish = () => publishRun({ ...to, lease, workspace, approved, github, grants });
  must(await throws(publish), "A lost answer of GitHub was not noticed.");
  const pull = await publish();
  must(pulls.length === 1 && pull === 1, `One run opened ${pulls.length} pull requests.`);
  const commits = project.commits(workBranch(1));
  must(commits === 1, `One run pushed ${commits} commits.`);
  for (let i = 0; i < 2; i++) await verifyInCi(lease, to.api, async () => {});
  must(verifications.length === 1, `One commit started ${verifications.length} runs in CI.`);
  must(stateOf(lease.get()) === "published", "The run does not say that it is published.");
  return "a lost answer leads to one pull request and one run in CI";
};

const recovery: Drill = async (input) => {
  const { run, environment } = input;
  const { data, grants, claimWith, agent } = createDrillProject(input);
  const gone: Owner = { boot: "before", pid: 1, started: "1" };
  const before = openJournal({ data, owner: gone, isAlive: () => true });
  const lost = claimWith(before, 1);
  lost.enter("implementing");
  const journal = openJournal({ data });
  await reconcile({ run, journal });
  let asked = 0;
  const queue = createQueue({
    ...{ run, data, environment, agent, grants: () => grants, log: () => {} },
    github: async () => {
      asked++;
      throw new ExplainedError("Nothing may start in this drill.");
    },
  });
  await queue.round();
  await queue.idle();
  const entry = journal.read(lost.run);
  must(entry !== undefined, "The record of a run got lost.");
  must(stateOf(entry.execution) === "interrupted", "A run without a process does not say so.");
  must(!entry.budget.whole, "A run that may have cost money says that its cost is known.");
  must(asked === 0 && entry.execution.attempt === 1, "Paid work started again by itself.");
  must(await throws(() => lost.enter("candidate")), "A result that came too late still counts.");
  return "a run that lost its process waits for a person";
};

const ALL: Record<DrillId, Drill> = {
  ...{ isolation, "stale-proof": staleProof },
  ...{ "duplicate-publication": duplicatePublication, recovery },
};

const resultsSchema = z.strictObject({
  /** Of Forge. Another version has to show it again. */
  version: z.string(),
  at: z.iso.datetime(),
  drills: z.array(z.strictObject({ id: z.enum(DRILLS), problem: z.string().optional() })),
});
export type DrillResult = z.infer<typeof resultsSchema>["drills"][number] & { found?: string };
const resultsFile = (data: string) => join(data, "drills.json");

/** Runs all drills, without a key, a network or money, and keeps the result for this version. */
export async function runDrills(input: {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  version: string;
  now?: () => number;
  /** Only for tests. */
  drills?: Partial<Record<DrillId, Drill>>;
}): Promise<DrillResult[]> {
  const { run, environment, data, version, now = Date.now } = input;
  mkdirSync(data, { recursive: true });
  // Without this, an old result would count while the new one is not there.
  rmSync(resultsFile(data), { force: true });
  const results: DrillResult[] = [];
  // Each one has a folder of its own, so they do not depend on each other.
  for (const id of DRILLS) {
    const root = mkdtempSync(join(data, "drill-"));
    try {
      const drill = input.drills?.[id] ?? ALL[id];
      results.push({ id, found: await drill({ run, environment, data, root }) });
    } catch (error) {
      results.push({ id, problem: error instanceof Error ? error.message : String(error) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const drills = results.map(({ id, problem }) => ({ id, ...(problem && { problem }) }));
  writeSafely(resultsFile(data), { version, at: new Date(now()).toISOString(), drills });
  return results;
}

/** Why no story may start by itself on this computer, or `undefined` when all drills went well. */
export function drillProblem(data: string, version: string): string | undefined {
  let results: z.infer<typeof resultsSchema>;
  try {
    results = resultsSchema.parse(JSON.parse(readFileSync(resultsFile(data), "utf8")));
  } catch {
    return "No drill showed yet that this computer is safe for it. Run `forge local drill`.";
  }
  if (results.version !== version) {
    return `The drills ran with Forge ${results.version}, and this is ${version}. Run \`forge local drill\` again.`;
  }
  for (const id of DRILLS) {
    const found = results.drills.find((one) => one.id === id);
    if (!found || found.problem) {
      return `The drill "${id}" failed. ${found?.problem ?? "It did not run."} Run \`forge local drill\` again after you corrected it.`;
    }
  }
  return undefined;
}
