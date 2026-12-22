import { join } from "node:path";
import { expect, test } from "@playwright/test";

// The stories number their criteria from AC1. AC9 shows the naming rule without proving one of them.
test("AC1 shows the bread note for any cart", async ({ page }) => {
  const note = "Today's \"fresh\" bread costs `less` than $(cheese).";
  await page.goto("/");
  await expect(page.getByText(note, { exact: true })).toBeVisible();

  await page.getByLabel("Bread").fill("1");
  await page.getByRole("button", { name: "Update cart" }).click();
  await expect(page.getByText(note, { exact: true })).toBeVisible();
  await page.screenshot({ path: join(import.meta.dirname, "evidence/AC1-cart.png") });
});

test("AC9 shows the total of the cart", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Apple").fill("2");
  await page.getByLabel("Bread").fill("1");
  await page.getByRole("button", { name: "Update cart" }).click();

  await expect(page.getByRole("status")).toHaveText("€3.50");
  await page.screenshot({ path: join(import.meta.dirname, "evidence/AC9-cart.png") });
});
