import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { createTerminals } from "../agent/terminal.js";
import { createApi } from "../github/api.js";
import { createTemplates } from "../templates.js";
import { createProjects } from "./new-project.js";
import { createRepoList } from "./repo-list.js";

const story = (key: string, needs: string[] = []) => ({
  key,
  title: `Title of ${key}`,
  story: "I want it.",
  criteria: ["Given a, then b."],
  needs,
});
const text = stringify({
  project: { name: "shop", template: "web" },
  decisions: ["shape", "apps", "data", "services", "delivery"].map((topic) => ({
    topic,
    choice: `Our ${topic}`,
    why: "It is enough.",
  })),
  stories: [story("a"), story("b", ["a"])],
});

let folder: string;
/** GitHub with the repos that are there. `broken` names a request that fails. */
let github: {
  repos: Map<string, number>;
  writes: string[];
  issues: { number: number; title: string; body: string }[];
  broken: string;
  created: unknown[];
};
let made: number;
const remote = () => join(folder, "remote.git");
const git = (...args: string[]) =>
  execFileSync("git", ["-C", remote(), ...args], { encoding: "utf8" }).trim();

const send: typeof fetch = async (address, init) => {
  const path = String(address).replace("https://api.github.com/", "").split("?")[0] ?? "";
  const { method = "GET", body } = init ?? {};
  if (method !== "GET") {
    if (path === github.broken) return new Response("{}", { status: 500 });
    github.writes.push(path);
  }
  const input = body ? JSON.parse(String(body)) : undefined;
  if (path === "user") return Response.json({ login: "ann", id: 7 });
  if (path === "user/orgs") return Response.json([{ login: "team" }]);
  if (path === "user/repos" || path === "orgs/team/repos") {
    github.created.push(input);
    const id = 100 + github.created.length;
    github.repos.set(`${path === "user/repos" ? "ann" : "team"}/${input.name}`, id);
    return Response.json({ id }, { status: 201 });
  }
  const [, owner, name, ...rest] = path.split("/");
  const id = github.repos.get(`${owner}/${name}`);
  if (id === undefined) return new Response("{}", { status: 404 });
  if (rest.length === 0) return Response.json({ id });
  if (rest[0] === "labels") return Response.json(method === "GET" ? [] : {});
  if (method === "GET") return Response.json(github.issues.map(withUrl));
  const issue = { number: github.issues.length + 1, ...input };
  github.issues.push(issue);
  return Response.json(withUrl(issue));
};
const withUrl = (issue: { number: number }) => ({
  ...issue,
  html_url: `https://github.com/x/shop/issues/${issue.number}`,
});

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-project-"));
  made = 0;
  github = { repos: new Map(), writes: [], issues: [], broken: "", created: [] };
  mkdirSync(remote());
  git("init", "--quiet", "--bare", "--initial-branch=main");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Like Forge after a restart, every time. */
function setUp() {
  const repos = createRepoList(join(folder, "config.yaml"));
  const projects = createProjects({
    root: join(folder, "projects"),
    api: createApi({ token: async () => "t", fetch: send }),
    token: async () => "secret-token",
    own: { commit: "", story: "" },
    repos,
    terminals: createTerminals({ root: join(folder, "plans"), environment: {} }),
    templates: createTemplates(),
    log: (line) => expect.fail(line),
    urlOf: () => `file://${remote()}`,
    make: async ({ parent, plan }) => {
      const { name } = plan.project;
      made += 1;
      mkdirSync(join(parent, name), { recursive: true });
      writeFileSync(join(parent, name, "package.json"), "{}");
      return join(parent, name);
    },
  });
  const run = async (owner = "ann", hidden = true) => {
    const job = await projects.start({ text, owner, private: hidden });
    await vi.waitFor(() => expect(job.state).not.toBe("working"), 5_000);
    return job;
  };
  return { projects, repos, run };
}

it("AC2 of #115 shows what would be created, and creates nothing", async () => {
  const review = await setUp().projects.review(text);
  expect(review).toMatchObject({ name: "shop", owners: ["ann", "team"] });
  expect(review.commands[0]).toMatch(/^npm install --ignore-scripts/);
  expect(review).toMatchObject({ template: "Web page", parts: [] });
  expect(review.decisions[0]).toEqual({
    topic: "shape",
    choice: "Our shape",
    why: "It is enough.",
  });
  expect(review.stories.map(({ key }) => key)).toEqual(["a", "b"]);
  expect([github.writes, made]).toEqual([[], 0]);
  const other = stringify({ stories: [story("a")] });
  await expect(setUp().projects.review(other)).rejects.toThrow('has no "project"');
});

it("AC3 and AC4 of #115 create the repo with the app and the issues, and add it", async () => {
  const { repos, run } = setUp();
  mkdirSync(join(folder, "plans/-/new"), { recursive: true });
  expect(await run()).toMatchObject({ repo: "ann/shop", state: "done" });
  expect(github.created).toEqual([{ name: "shop", private: true }]);
  expect(git("log", "--format=%an <%ae>", "main")).toBe("ann <7+ann@users.noreply.github.com>");
  expect(git("ls-tree", "--name-only", "main")).toBe("package.json");
  expect(github.issues.map(({ title }) => title)).toEqual(["Title of a", "Title of b"]);
  expect(repos.read()).toEqual(["ann/shop"]);
  expect(existsSync(join(folder, "plans/ann/shop"))).toBe(true);
  expect(existsSync(join(folder, "projects/ann/shop/shop"))).toBe(false);
});

it("creates a public repo for an organization, but not for a stranger", async () => {
  const { run } = setUp();
  await expect(run("eve")).rejects.toThrow("no account or organization eve");
  expect(await run("team", false)).toMatchObject({ repo: "team/shop", state: "done" });
  expect(github.created).toEqual([{ name: "shop", private: false }]);
});

it("AC5 of #115 changes nothing in a repo that was there before", async () => {
  github.repos.set("ann/shop", 1);
  const job = await setUp().run();
  expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("exists already") });
  expect([github.writes, made]).toEqual([[], 0]);
});

it.each(["user/repos", "repos/ann/shop/labels", "repos/ann/shop/issues"])(
  "AC5 of #115 goes on after %s failed",
  async (path) => {
    github.broken = path;
    expect(await setUp().run()).toMatchObject({ state: "failed" });
    github.broken = "";
    expect(await setUp().run()).toMatchObject({ state: "done" });
    expect(made).toBe(1);
    expect(github.created).toHaveLength(1);
    expect(github.issues).toHaveLength(2);
    expect(git("rev-list", "--count", "main")).toBe("1");
  },
);

it("AC5 of #115 goes on after a failed push, but never over other commits", async () => {
  rmSync(remote(), { recursive: true });
  expect(await setUp().run()).toMatchObject({ state: "failed" });
  mkdirSync(remote());
  git("init", "--quiet", "--bare", "--initial-branch=main");
  const tree = git("hash-object", "-t", "tree", "-w", "/dev/null");
  const name = ["-c", "user.name=x", "-c", "user.email=x@x"];
  const other = git(...name, "commit-tree", tree, "-m", "other");
  git("update-ref", "refs/heads/main", other);
  expect(await setUp().run()).toMatchObject({ error: expect.stringContaining("other commits") });
  expect(git("rev-parse", "main")).toBe(other);
  git("update-ref", "-d", "refs/heads/main");
  expect(await setUp().run()).toMatchObject({ state: "done" });
  expect(github.created).toHaveLength(1);
});

it("AC5 of #115 does not write to another repo that got the name later", async () => {
  github.broken = "repos/ann/shop/labels";
  await setUp().run();
  github.broken = "";
  github.repos.set("ann/shop", 999);
  const before = github.writes.length;
  expect(await setUp().run()).toMatchObject({ state: "failed" });
  expect(github.writes).toHaveLength(before);
});

it("AC6 of #123 shows the parts with those that they need, and refuses unknown ones", async () => {
  const { projects } = setUp();
  const review = await projects.review(
    text.replace("template: web", "template: product\n  parts: [web]"),
  );
  expect(review.parts).toEqual([{ id: "web", description: expect.stringContaining("Next.js") }]);
  for (const project of ["template: nothing", "template: web\n  parts: [x]"]) {
    const other = text.replace("template: web", project);
    await expect(projects.review(other)).rejects.toThrow(/no (template|part)/);
    await expect(projects.start({ text: other, owner: "ann", private: true })).rejects.toThrow(
      "no ",
    );
  }
});
