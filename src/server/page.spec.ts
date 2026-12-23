import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerType } from "@hono/node-server";
import { expect, test } from "@playwright/test";
import { ExplainedError, failureComment } from "../core/failure.js";
import { createApi } from "../github/api.js";
import { proofComment } from "../report/proof-comment.js";
import { startUi } from "./ui.js";

const web = "https://github.com/o/shop";
const bot = { login: "github-actions", __typename: "Bot" };
const TITLE = "Show <img src=x onerror=alert(1)> as text";

/** What the fake GitHub knows. A test can change it while the page is open. */
let github: { login: boolean; running: boolean };
let folder: string;
let server: ServerType | undefined;
let url: string;

const issue = (number: number, title: string, blocked = false) => ({
  number,
  title,
  url: `${web}/issues/${number}`,
  state: "OPEN",
  createdAt: "2026-01-02T00:00:00Z",
  labels: { nodes: blocked ? [{ name: "forge:blocked" }] : [] },
  comments: {
    nodes: blocked
      ? [
          {
            author: bot,
            body: failureComment({
              job: "implement",
              cancelled: false,
              reason: "The agent reached its limit of 60 turns.",
              runUrl: `${web}/actions/runs/70/attempts/1`,
            }),
          },
        ]
      : [],
  },
});
const passed = { name: "AC1 x", status: "passed" as const, criteria: ["AC1"] };
const proof = proofComment({
  criteria: [{ id: "AC1", text: "Given a cart, when it is empty, then the page says so." }],
  results: { report: { passed: 1, failed: 0, skipped: 0, tests: [passed] } },
  screenshots: { saved: ["AC1-cart.png"], skipped: [], complete: true },
  run: { costUsd: 0.42, durationMs: 90_000 },
  commit: "abc",
  runUrl: `${web}/actions/runs/71/attempts/1`,
  resultsUrl: undefined,
  screenshotsUrl: undefined,
});

const answer: typeof fetch = async (address, init) => {
  const path = String(address);
  if (path.includes("/user/repos")) {
    return Response.json([
      { full_name: "o/shop", private: true, archived: false },
      { full_name: "o/site", private: false, archived: false },
    ]);
  }
  if (path.includes("/actions/runs?")) {
    const run = {
      html_url: `${web}/actions/runs/71`,
      display_title: "Say when the cart is empty",
      path: ".github/workflows/forge.yml",
      status: github.running ? "in_progress" : "completed",
      conclusion: github.running ? null : "success",
      created_at: "2026-01-03T00:00:00Z",
    };
    return Response.json({ workflow_runs: [run] });
  }
  const { query } = JSON.parse(String(init?.body));
  const issues = [issue(1, "Say when the cart is empty"), issue(2, TITLE, true)];
  const pull = {
    number: 12,
    url: `${web}/pull/12`,
    state: "OPEN",
    isCrossRepository: false,
    comments: { nodes: [{ author: bot, body: proof }] },
  };
  const repository = query.includes("issues(")
    ? { issues: { nodes: issues } }
    : { i1: { nodes: github.running ? [] : [pull] }, i2: { nodes: [] } };
  return Response.json({ data: { repository } });
};

test.beforeEach(async () => {
  github = { login: true, running: true };
  folder = mkdtempSync(join(tmpdir(), "forge-page-"));
  const token = async () => {
    if (github.login) return "t";
    throw new ExplainedError("You are not logged in to GitHub. Run `gh auth login` in a terminal.");
  };
  server = await startUi({
    args: [],
    log: () => {},
    port: 0,
    folder: join(import.meta.dirname, "../../dist/ui"),
    config: join(folder, "config.yaml"),
    api: createApi({ token, fetch: answer }),
    open: async (address) => {
      url = address;
      return true;
    },
  });
  expect(server).toBeDefined();
});
test.afterEach(() => {
  server?.close();
  rmSync(folder, { recursive: true, force: true });
});
const withShop = () => writeFileSync(join(folder, "config.yaml"), "repos: [o/shop]\n");

test("AC1 adds a repo from the list, which is still there after a reload", async ({ page }) => {
  await page.goto(url);
  await page.getByLabel("Find a repo").fill("sho");
  await expect(page.getByRole("button", { name: "Add o/site" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add o/shop" }).click();
  await expect(page.getByRole("heading", { name: "o/shop" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "o/shop" })).toBeVisible();
  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByRole("heading", { name: "Add a repo" })).toBeVisible();
});

test("AC2 AC3 shows a run that ends, with its proof and links, without a reload", async ({
  page,
}) => {
  withShop();
  await page.clock.install();
  await page.goto(url);
  const story = page.getByRole("listitem").filter({ hasText: "Say when the cart is empty" });
  await expect(story).toContainText("Running");
  github.running = false;
  await page.clock.runFor(9_000);
  await expect(story).toContainText("Ready to review");
  await expect(story).toContainText("1 of 1 proven");
  await expect(story).toContainText("$0.42");
  await story.locator("summary").click();
  await expect(story).toContainText("Proven by AC1 x · Screenshots: AC1-cart.png");
  await expect(story.getByRole("link", { name: "Pull request #12" })).toHaveAttribute(
    "href",
    `${web}/pull/12`,
  );
  await expect(story.getByRole("link", { name: "Run" })).toHaveAttribute(
    "href",
    `${web}/actions/runs/71`,
  );
});

test("AC2 says why a run stopped, and shows a title as text", async ({ page }) => {
  withShop();
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.goto(url);
  const story = page.getByRole("listitem").filter({ hasText: TITLE });
  await expect(story).toContainText("Stopped");
  await story.locator("summary").click();
  await expect(story).toContainText("implement: The agent reached its limit of 60 turns.");
  await expect(page.locator("img")).toHaveCount(0);
  // Also nothing that the content security policy stopped.
  expect(problems).toEqual([]);
});

test("AC4 says what to do without a login, and goes on after it", async ({ page }) => {
  withShop();
  github.login = false;
  await page.goto(url);
  await expect(page.getByRole("alert")).toContainText("Run gh auth login in a terminal");
  github.login = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Say when the cart is empty")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("AC4 keeps what it had and says it when Forge stops", async ({ page }) => {
  withShop();
  await page.clock.install();
  await page.goto(url);
  await expect(page.getByText("Say when the cart is empty")).toBeVisible();
  server?.close();
  if (server && "closeAllConnections" in server) server.closeAllConnections();
  await page.clock.runFor(9_000);
  await expect(page.getByRole("alert")).toContainText("Start forge ui again");
  await expect(page.getByText("Say when the cart is empty")).toBeVisible();
});
