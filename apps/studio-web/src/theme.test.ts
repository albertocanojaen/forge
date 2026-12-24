import { expect, it } from "vitest";
import { firstTheme, switchTheme } from "./theme.js";

const memory = () => {
  const saved = new Map<string, string>();
  return {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
};

it("starts with the theme of the computer, and then with the one the person chose", () => {
  const store = memory();
  const root = { dataset: { theme: firstTheme(store, true) } };
  expect(root.dataset.theme).toBe("dark");
  switchTheme(root, store);
  expect(root.dataset.theme).toBe("light");
  expect(firstTheme(store, true)).toBe("light");
});

it("still switches when the browser blocks the storage", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  const store = { getItem: blocked, setItem: blocked };
  const root = { dataset: { theme: firstTheme(store, false) } };
  expect(switchTheme(root, store)).toBe("dark");
});
