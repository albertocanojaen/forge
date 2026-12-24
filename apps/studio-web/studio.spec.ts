import { expect, test } from "@playwright/test";

const HEALTH = "/w/tea-shop/health";

test("health shows each check with its state in words", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(HEALTH);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Two things need a fix");
  const rows = page.getByRole("main").getByRole("listitem");
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: "Failed" })).toHaveCount(2);
  await expect(rows.filter({ hasText: "Warning" })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Health" })).toHaveAttribute("aria-current", "page");
});

test("a workspace without checks says so", async ({ page }) => {
  await page.goto("/w/forge/health");
  await expect(page.getByText("No check has run in this workspace yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check now" })).toBeVisible();
});

test("the theme stays after a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(HEALTH);
  await page.getByRole("button", { name: "Switch theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("under 860 px the sidebar is a drawer and nothing is cut off", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(HEALTH);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const cutOff = await page
    .getByRole("main")
    .evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(cutOff).toBe(0);
  await expect(page.getByRole("navigation")).toBeHidden();
  await page.getByRole("button", { name: "Open the sidebar" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Spec" }).click();
  await expect(page).toHaveURL("/w/tea-shop/spec");
  await expect(page.getByRole("navigation")).toBeHidden();
});
