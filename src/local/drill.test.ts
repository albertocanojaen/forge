import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OWN_VERSION } from "../update.js";
import { drillProblem, escapesIn } from "./drill.js";
import { canRun, createProject } from "./local.fake.js";

let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject({ "forge.yml": "agent: { max_usd: 1 }\n" });
});
afterEach(() => project.remove());

const fine = async () => "fine";
const ALL = {
  ...{ isolation: fine, "stale-proof": fine, "duplicate-publication": fine, recovery: fine },
};
const saved = () => readFileSync(join(project.data, "drills.json"), "utf8");

describe.skipIf(!canRun)("forge local drill", () => {
  it("AC1 AC5 of #259 rehearses a run here without a key, a network or money", async () => {
    const environment = { PATH: process.env.PATH, XDG_CONFIG_HOME: join(project.root, "none") };
    const { code, text, asked } = await project.forge(["drill"], "", {
      environment,
      fetch: () => {
        throw new Error("Nothing may use the network.");
      },
    });
    expect(text).toContain("✓ isolation: ");
    expect(text).toContain("✓ stale-proof: ");
    expect(text).toContain("✓ duplicate-publication: ");
    expect(text).toContain("✓ recovery: ");
    expect([code, asked]).toEqual([0, []]);
    expect(drillProblem(project.data, OWN_VERSION)).toBeUndefined();
    // Nothing of it is left, and it is no run of this computer.
    expect(readdirSync(project.data).filter((name) => name.startsWith("drill-"))).toEqual([]);
    expect(existsSync(join(project.data, "journal"))).toBe(false);
  }, 60_000);

  it.each(Object.keys(ALL))("AC4 of #259 names the drill %s when it fails", async (id) => {
    const drills = {
      ...ALL,
      [id]: async () => {
        throw new Error("It is broken.");
      },
    };
    const { code, text } = await project.forge(["drill"], "", { drills });
    expect(code).toBe(1);
    expect(text).toContain(`✗ ${id}: It is broken.`);
    expect(text).toContain(`No story may start by itself here. The drill "${id}" failed.`);
    expect(drillProblem(project.data, OWN_VERSION)).toContain(`The drill "${id}" failed.`);
  });

  it("AC5 of #259 a result counts only for its version of Forge, and only in full", async () => {
    expect(drillProblem(project.data, OWN_VERSION)).toContain("Run `forge local drill`");
    await project.forge(["drill"], "", { drills: ALL });
    expect(drillProblem(project.data, OWN_VERSION)).toBeUndefined();
    expect(drillProblem(project.data, "9.9.9")).toContain("and this is 9.9.9");
    const { drills, ...rest } = JSON.parse(saved());
    const file = join(project.data, "drills.json");
    writeFileSync(file, JSON.stringify({ ...rest, drills: drills.slice(1) }));
    expect(drillProblem(project.data, OWN_VERSION)).toContain('The drill "isolation" failed.');
    writeFileSync(file, "{");
    expect(drillProblem(project.data, OWN_VERSION)).toContain("No drill showed yet");
  });
});

it("AC4 of #259 says what a worker could do and must not", () => {
  const good = {
    ...{ uid: 1000, capabilities: "0000", noNewPrivileges: "1", filter: "2", writable: ["/work"] },
    ...{ seen: [], interfaces: ["lo"], routes: [], outside: "ECONNREFUSED", disk: 1, forks: true },
    ...{ namespaces: false, windows: false },
  };
  expect(escapesIn(good)).toEqual([]);
  expect(escapesIn({ ...good, seen: ["/home/ana"], outside: "connected" })).toEqual([
    "it sees /home/ana",
    "it reached a server of this computer",
  ]);
  expect(escapesIn({ ...good, windows: true, writable: ["/etc"] })).toHaveLength(2);
  expect(escapesIn("")).toEqual(["it gave no report"]);
});
