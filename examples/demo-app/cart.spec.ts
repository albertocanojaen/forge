import { expect, test } from "@playwright/test";
import { formatPrice, readCart, totalCents } from "./cart.ts";

test("adds up price times quantity", () => {
  const cart = readCart(new URLSearchParams("apple=3&cheese=1"));
  expect(formatPrice(totalCents(cart))).toBe("€7.50");
});

test("counts a quantity that is not 0 to 99 as 0", () => {
  const cart = readCart(new URLSearchParams("apple=-1&bread=100&cheese=x"));
  expect(totalCents(cart)).toBe(0);
});
