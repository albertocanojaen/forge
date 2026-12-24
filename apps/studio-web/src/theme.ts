import { useSyncExternalStore } from "react";
import { remember, remembered } from "./remember.js";

export const THEMES = [
  ["system", "Same as this computer"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;
export type Theme = (typeof THEMES)[number][0];

const root = document.documentElement;
const system = matchMedia("(prefers-color-scheme: dark)");
const watchers = new Set<() => void>();
let theme: Theme = THEMES.find(([name]) => name === remembered("theme"))?.[0] ?? "system";

/** The page itself has the attribute, so `tokens.css` follows without React. */
const paint = () => {
  root.dataset.theme = theme === "system" ? (system.matches ? "dark" : "light") : theme;
};
// Before the first picture of the page.
paint();
system.addEventListener("change", paint);

export function chooseTheme(next: Theme) {
  theme = next;
  paint();
  remember("theme", next);
  for (const tell of watchers) tell();
}

export const useTheme = () =>
  useSyncExternalStore(
    (tell) => {
      watchers.add(tell);
      return () => watchers.delete(tell);
    },
    () => theme,
  );
