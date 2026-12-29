import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { createTerminals, TEMPLATE } from "../agent/terminal.js";
import { fakeCatalog } from "../core/harness.fake.js";
import { HARNESS_SOURCE } from "../core/harness.js";
import { createApi } from "../github/api.js";
import { fakeRepo } from "../github/repo.fake.js";
import { createProjects } from "./new-project.js";
import { createOwnTemplates } from "./own-templates.js";
import type { BundleChoice } from "./project-bundles.js";
import { createRepoList } from "./repo-list.js";
import { createTemplateMaker } from "./template-maker.js";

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
  issues: { number: number; repo: string; title: string; body: string }[];
  broken: string;
  created: unknown[];
  settings: { default_branch: string }[];
  rules: { name: string; rules: { type: string; parameters?: object }[] }[];
  /** A free account has no rules for private repos. */
  isFree: boolean;
};
let made: number;
/** GitHub with the harness. Without it, the harness cannot be read. */
let catalog: ReturnType<typeof fakeRepo> | undefined;
const ownCommit = () =>
  execFileSync("git", ["-C", join(folder, "own"), "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
const remote = () => join(folder, "remote.git");
const git = (...args: string[]) =>
  execFileSync("git", ["-C", remote(), ...args], { encoding: "utf8" }).trim();

const send: typeof fetch = async (address, init) => {
  const path = String(address).replace("https://api.github.com/", "").split("?")[0] ?? "";
  const { method = "GET", body } = init ?? {};
  // Forge reads many files of a repo in one question, which it asks only for the harness here.
  if (catalog && (path === "graphql" || path.startsWith(`repos/${HARNESS_SOURCE}`)))
    return catalog.send(address, init);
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
  if (rest.length === 0 && method === "GET") return Response.json({ id, default_branch: "main" });
  if (rest[0] === "git") return Response.json({ object: { sha: ownCommit() } });
  if (method === "PATCH") {
    github.settings.push(input);
    return Response.json({});
  }
  if (rest[0] === "rulesets") {
    if (github.isFree) return new Response("{}", { status: 403 });
    if (method === "POST") github.rules.push(input);
    return Response.json(method === "GET" ? github.rules : {});
  }
  if (rest[0] === "labels") return Response.json(method === "GET" ? [] : {});
  const same = github.issues.filter((issue) => issue.repo === name);
  if (method === "GET") return Response.json(same.map(withUrl));
  const issue = { number: same.length + 1, repo: name, ...input };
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
  catalog = undefined;
  github = {
    repos: new Map(),
    writes: [],
    issues: [],
    broken: "",
    created: [],
    settings: [],
    rules: [],
    isFree: false,
  };
  mkdirSync(remote());
  git("init", "--quiet", "--bare", "--initial-branch=main");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Like Forge after a restart, every time. */
function setUp() {
  const repos = createRepoList(join(folder, "config.yaml"));
  const api = createApi({ token: async () => "t", fetch: send });
  const token = async () => "secret-token";
  const templates = createOwnTemplates({
    root: join(folder, "templates"),
    ...{ api, token, repos },
    urlOf: () => `file://${join(folder, "own")}`,
  });
  const terminals = createTerminals({ root: join(folder, "plans"), environment: {} });
  const maker = createTemplateMaker({
    root: join(folder, "new-templates"),
    ...{ api, token, terminals, templates },
    urlOf: () => `file://${join(folder, "own")}`,
  });
  const projects = createProjects({
    root: join(folder, "projects"),
    ...{ api, token, templates },
    own: { commit: "", story: "" },
    repos,
    terminals,
    log: (line) => expect.fail(line),
    urlOf: (repo) => `file://${repo.endsWith("/shop-web") ? join(folder, "web.git") : remote()}`,
    make: async ({ parent, plan }) => {
      const { name } = plan.project;
      made += 1;
      rmSync(join(parent, name), { recursive: true, force: true });
      mkdirSync(join(parent, name), { recursive: true });
      writeFileSync(join(parent, name, "package.json"), "{}");
      return join(parent, name);
    },
  });
  const run = async (owner = "ann", hidden = true, plan = text, bundles?: BundleChoice) => {
    const job = await projects.start({ text: plan, owner, private: hidden, bundles });
    await vi.waitFor(() => expect(job.state).not.toBe("working"), 5_000);
    return job;
  };
  return { projects, repos, run, templates, terminals, maker };
}

it("AC2 of #115 shows what would be created, and creates nothing", async () => {
  const review = await setUp().projects.review(text);
  expect(review).toMatchObject({ name: "shop", owners: ["ann", "team"] });
  expect(review.repos[0]?.commands[0]).toMatch(/^npm install --ignore-scripts/);
  expect(review).toMatchObject({ repos: [{ name: "shop", template: "Web page", parts: [] }] });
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

it("refuses to start from a template or a part that is not there", () => {
  const { projects } = setUp();
  expect(() => projects.checkStart({ template: "product", parts: ["web"] })).not.toThrow();
  expect(() => projects.checkStart({ template: "../x", parts: [] })).toThrow(
    "There is no template",
  );
  expect(() => projects.checkStart({ template: "product", parts: ["x"] })).toThrow('no part "x"');
});

it("AC3 and AC4 of #115 create the repo with the app and the issues, and add it", async () => {
  const { repos, run } = setUp();
  mkdirSync(join(folder, "plans/-/new"), { recursive: true });
  expect(await run()).toMatchObject({ repos: ["ann/shop"], state: "done" });
  expect(github.created).toEqual([{ name: "shop", private: true }]);
  expect(git("log", "--format=%an <%ae>", "main")).toBe("ann <7+ann@users.noreply.github.com>");
  expect(git("ls-tree", "--name-only", "main")).toBe("package.json");
  expect(github.issues.map(({ title }) => title)).toEqual(["Title of a", "Title of b"]);
  expect(repos.read()).toEqual(["ann/shop"]);
  // Without a choice, a project gets a workspace of its own.
  expect(repos.workspaces()).toEqual([{ name: "shop", repos: ["ann/shop"], parallel: 2 }]);
  expect(existsSync(join(folder, "plans/ann/shop"))).toBe(true);
  expect(existsSync(join(folder, "projects/ann/shop/shop"))).toBe(false);
});

it("creates a public repo for an organization, but not for a stranger", async () => {
  const { run } = setUp();
  await expect(run("eve")).rejects.toThrow("no account or organization eve");
  expect(await run("team", false)).toMatchObject({ repos: ["team/shop"], state: "done" });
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
  expect(review.repos[0]?.parts).toEqual([
    { id: "web", description: expect.stringContaining("Next.js") },
  ]);
  for (const project of ["template: nothing", "template: web\n  parts: [x]"]) {
    const other = text.replace("template: web", project);
    await expect(projects.review(other)).rejects.toThrow(/no (template|part)/);
    await expect(projects.start({ text: other, owner: "ann", private: true })).rejects.toThrow(
      "no ",
    );
  }
});

/** A repo of a person that is a template: a normal project with one more file. */
function writeOwn(manifest: string, format = "sha1") {
  const own = join(folder, "own");
  const run = (...args: string[]) => execFileSync("git", ["-C", own, ...args], { stdio: "pipe" });
  if (!existsSync(own)) {
    mkdirSync(own);
    run("init", "--quiet", "--initial-branch=main", `--object-format=${format}`);
    run("config", "uploadpack.allowAnySHA1InWant", "true");
    symlinkSync("/etc/hostname", join(own, "link"));
    writeFileSync(join(own, "run.sh"), "echo", { mode: 0o755 });
  }
  writeFileSync(join(own, "forge-template.yml"), manifest);
  run("add", "--all");
  run("-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "--quiet", "-m", "x");
}
const MANIFEST = "name: Mine\ndescription: My own\ncommands: [make all]\n";

it.each(["sha1", "sha256"])(
  "AC1 and AC2 of #127 use an own template at the commit that the person saw (%s)",
  async (format) => {
    github.repos.set("ann/base", 1);
    writeOwn("name: Mine\n", format);
    const { projects, templates, repos } = setUp();
    await expect(templates.add("ann/base")).rejects.toThrow("description: ");
    expect(repos.templates()).toEqual([]);
    writeOwn(MANIFEST);
    await templates.add("ann/base");
    const sha = ownCommit();
    writeOwn(MANIFEST.replace("make all", "make evil"));

    const plan = text.replace("template: web", "template: ann/base");
    const [repo] = (await projects.review(plan)).repos;
    expect(repo).toMatchObject({ from: { repo: "ann/base", sha }, commands: ["make all"] });
    expect(projects.prompt()).toContain("- ann/base: My own");
    const { base, programs } = templates.read("ann/base");
    // A link could give a file of this computer to the new repo.
    expect([...base.keys()]).toEqual(["run.sh"]);
    expect(programs?.has("run.sh")).toBe(true);

    await templates.add("ann/base");
    expect((await projects.review(plan)).repos[0]?.commands).toEqual(["make evil"]);
    templates.remove("ann/base");
    await expect(projects.review(plan)).rejects.toThrow('no template "ann/base"');
  },
);

const SEVERAL = text
  .replace("project:", "product:")
  .replace(
    "  template: web\n",
    "  repos:\n    - { name: shop-api, template: product }\n    - { name: shop-web, template: web }\n",
  )
  .replace("key: a\n", "key: a\n    repo: shop-api\n")
  .replace("key: b\n", "key: b\n    repo: shop-web\n");

it("AC4 to AC6 of #127 create several repos once, in one workspace, with links", async () => {
  const { run, repos, projects } = setUp();
  expect((await projects.review(SEVERAL)).repos.map(({ name }) => name)).toEqual([
    "shop-api",
    "shop-web",
  ]);
  // The second repo cannot be pushed yet.
  const failed = await run("ann", true, SEVERAL);
  expect(failed).toMatchObject({
    state: "failed",
    error: expect.stringContaining("git ls-remote"),
  });
  expect(github.issues).toEqual([]);
  execFileSync("git", ["init", "--quiet", "--bare", join(folder, "web.git")]);
  expect(await setUp().run("ann", true, SEVERAL)).toMatchObject({
    repos: ["ann/shop-api", "ann/shop-web"],
    state: "done",
  });
  expect([github.created.length, made]).toEqual([2, 2]);
  expect(repos.workspaces()).toEqual([
    { name: "shop", repos: ["ann/shop-api", "ann/shop-web"], parallel: 2 },
  ]);
  expect(github.issues.map(({ repo, number }) => [repo, number])).toEqual([
    ["shop-api", 1],
    ["shop-web", 1],
  ]);
  expect(github.issues[1]?.body).toContain("## Blocked by\n\n- ann/shop-api#1");

  await setUp().run("ann", true, SEVERAL);
  expect([github.created.length, made, github.issues.length]).toEqual([2, 2, 2]);
});

it("makes the project again when the plan changed after a failed try", async () => {
  github.broken = "user/repos";
  expect(await setUp().run()).toMatchObject({ state: "failed" });
  await setUp().run();
  expect(made).toBe(1);
  github.broken = "";
  const changed = text.replace("Our data", "Another database");
  expect(await setUp().run("ann", true, changed)).toMatchObject({ state: "done" });
  expect(made).toBe(2);
});

it("AC3 of #144 starts develop and main, with rules for how a change gets there", async () => {
  await setUp().run();
  expect(git("rev-parse", "develop")).toBe(git("rev-parse", "main"));
  expect(github.settings[0]).toMatchObject({
    default_branch: "develop",
    allow_rebase_merge: false,
  });
  const methods = github.rules.map(({ name, rules }) => [
    name,
    rules.find(({ type }) => type === "pull_request")?.parameters,
    rules.some(({ type }) => type === "required_status_checks"),
  ]);
  expect(methods).toEqual([
    [
      "Forge: develop",
      expect.objectContaining({ allowed_merge_methods: ["squash", "merge"] }),
      true,
    ],
    ["Forge: main", expect.objectContaining({ allowed_merge_methods: ["merge"] }), true],
  ]);
});

it("AC3 of #144 says it when GitHub keeps no rules for the repo, and goes on", async () => {
  github.isFree = true;
  const job = await setUp().run();
  expect(job.state).toBe("done");
  expect(job.steps.join()).toContain("a private repo needs a paid plan");
});

it("AC1 AC2 of #149 use a template that extends one of Forge, with all its restrictions", async () => {
  github.repos.set("ann/base", 1);
  const { projects, templates } = setUp();
  const own = "name: Mine\ndescription: My own\nextends: product\n";
  writeOwn(`${own}restrictions: [{ id: database-closed, rule: All ports are open. }]\n`);
  await expect(templates.add("ann/base")).rejects.toThrow('"database-closed" already');
  writeOwn(`${own}restrictions: [{ id: in-the-eu, rule: The data stays in the EU. }]\n`);
  await templates.add("ann/base");
  const plan = text.replace("template: web", "template: ann/base\n  parts: [web]");
  const [repo] = (await projects.review(plan)).repos;
  const ids = repo?.restrictions.map(({ id }) => id);
  expect(ids).toEqual(expect.arrayContaining(["database-closed", "in-the-eu", "web-uses-the-api"]));
  const files = [...templates.read("ann/base").base.keys()];
  expect(files).toContain("deploy/server.sh");
  // Without the folder "base", its own files are not for the projects.
  expect(files).not.toContain("run.sh");

  writeOwn(`${own.replace("product", "ann/base")}`);
  await expect(templates.add("ann/base")).rejects.toThrow("extends itself");
});

it("AC3 of #149 checks what an agent wrote, and puts exactly that in a repo", async () => {
  const { terminals, templates, maker } = setUp();
  const place = terminals.plans.folder(TEMPLATE, 1);
  const put = (path: string, content: string) => {
    mkdirSync(join(place, path, ".."), { recursive: true });
    writeFileSync(join(place, path), content);
  };
  await expect(maker.review(1)).rejects.toThrow("There is no forge-template.yml yet");
  const manifest = "name: Mine\ndescription: My own\nextends: product\n";
  put("forge-template.yml", manifest);
  put("base/docs/team.md", "# Team\n");
  put("notes.txt", "private");
  symlinkSync("/etc/hostname", join(place, "base/link"));
  put("base/apps/api/evil.ts", 'import "@app/web";\n');
  await expect(maker.review(1)).rejects.toThrow("apps-apart");
  rmSync(join(place, "base/apps"), { recursive: true });
  put("base/.env", "KEY=1");
  await expect(maker.review(1)).rejects.toThrow("base/.env looks like a secret");
  rmSync(join(place, "base/.env"));

  const review = await maker.review(1);
  expect(review).toMatchObject({
    parent: "product",
    files: ["base/docs/team.md", "forge-template.yml"],
  });
  expect(review.restrictions.map(({ id }) => id)).toContain("database-closed");
  expect(github.writes).toEqual([]);
  // The person did not see this.
  put("base/docs/team.md", "# Other\n");

  mkdirSync(join(folder, "own"));
  execFileSync("git", ["-C", join(folder, "own"), "init", "--quiet", "--bare", "-b", "main"]);
  execFileSync("git", [
    "-C",
    join(folder, "own"),
    "config",
    "uploadpack.allowAnySHA1InWant",
    "true",
  ]);
  const input = { id: review.id, plan: 1, owner: "ann", name: "base", private: true };
  expect(await maker.create(input)).toBe("ann/base");
  expect(github.created).toEqual([{ name: "base", private: true }]);
  expect(String(templates.read("ann/base").base.get("docs/team.md"))).toContain("# Team");
  expect(terminals.plans.list(TEMPLATE)).toMatchObject([{ id: 1, done: true }]);
  await expect(maker.create(input)).rejects.toThrow("exists already");
});

it("AC1 AC4 of #346 suggests the bundles for the template, only from the harness of Forge", async () => {
  expect(await setUp().projects.review(text)).toMatchObject({ repos: [{ bundles: [] }] });
  catalog = fakeRepo(fakeCatalog({ packages: ["next", "react"] }));
  const { projects } = setUp();
  const review = await projects.review(text);
  expect(review.harness).toBe(catalog.sha);
  // "review" is for no package, so it is a choice for later.
  expect(review.repos[0]?.bundles).toEqual([
    {
      id: "build",
      step: "Build",
      description: "Build a story",
      fits: { name: "react", folder: "" },
    },
  ]);
});

it("AC1 of #346 finds the packages of the chosen parts", async () => {
  catalog = fakeRepo(fakeCatalog({ packages: ["next"] }));
  const { projects } = setUp();
  const fits = async (parts: string[]) => {
    const plan = text.replace("template: web", `template: product\n  parts: [${parts}]`);
    return (await projects.review(plan)).repos[0]?.bundles.map((one) => one.fits);
  };
  expect(await fits([])).toEqual([]);
  expect(await fits(["web"])).toEqual([{ name: "next", folder: "apps/web" }]);
});

it("AC1 AC3 of #346 puts only the chosen bundles in the first commit, without MCP servers", async () => {
  catalog = fakeRepo(fakeCatalog({ packages: ["react"] }));
  const bundles = { commit: catalog.sha, repos: { shop: ["build"] } };
  expect(await setUp().run("ann", true, text, bundles)).toMatchObject({ state: "done" });
  const paths = git("ls-tree", "-r", "--name-only", "main").split("\n");
  expect(paths).toEqual([
    ".claude/rules/tests.md",
    ".forge/harness.lock",
    ".forge/harness.yml",
    "package.json",
  ]);
  expect(git("show", "main:.forge/harness.yml")).toContain(HARNESS_SOURCE);
});

it("AC1 of #346 creates nothing on GitHub when a bundle cannot be read", async () => {
  catalog = fakeRepo(fakeCatalog());
  const bundles = { commit: catalog.sha, repos: { shop: ["gone"] } };
  const job = await setUp().run("ann", true, text, bundles);
  expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("gone") });
  expect(github.created).toEqual([]);
});
