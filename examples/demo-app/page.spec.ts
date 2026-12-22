import { join } from "node:path";
import { expect, test } from "@playwright/test";

// The stories number their criteria from AC1. AC9 shows the naming rule without proving one of them.
test("AC9 shows the total of the cart", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Apple").fill("2");
  await page.getByLabel("Bread").fill("1");
  await page.getByRole("button", { name: "Update cart" }).click();

  await expect(page.getByRole("status")).toHaveText("€3.50");
  await page.screenshot({ path: join(import.meta.dirname, "evidence/AC9-cart.png") });
});

test("AC3 shows the discount for 8 breads", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Bread").fill("8");
  await page.getByRole("button", { name: "Update cart" }).click();

  await expect(page.getByText("Discount: €2.00")).toBeVisible();
  await page.screenshot({ path: join(import.meta.dirname, "evidence/AC3-cart.png") });
});
