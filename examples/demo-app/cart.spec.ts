import { expect, test } from "@playwright/test";
import { formatPrice, readCart, totalCents } from "./cart.ts";

test("adds up price times quantity", () => {
  const cart = readCart(new URLSearchParams("apple=3&cheese=1"));
  expect(formatPrice(totalCents(cart))).toBe("€7.50");
});

test("AC1 takes 10% off a cart of €20.00 or more", () => {
  const cart = readCart(new URLSearchParams("bread=8"));
  expect(formatPrice(totalCents(cart))).toBe("€18.00");
});

test("AC2 does not change a cart below €20.00", () => {
  const cart = readCart(new URLSearchParams("apple=39"));
  expect(formatPrice(totalCents(cart))).toBe("€19.50");
});

test("counts a quantity that is not 0 to 99 as 0", () => {
  const cart = readCart(new URLSearchParams("apple=-1&bread=100&cheese=x"));
  expect(totalCents(cart)).toBe(0);
});
