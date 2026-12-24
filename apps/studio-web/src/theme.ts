export type Theme = "light" | "dark";

type Store = Pick<Storage, "getItem" | "setItem">;
type Root = { dataset: DOMStringMap };

const KEY = "forge-studio-theme";

/** The theme that the person chose, or else the one of the computer. */
export function firstTheme(store: Store, systemIsDark: boolean): Theme {
  try {
    const saved = store.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // A browser can block the storage. The choice then lasts until the page is closed.
  }
  return systemIsDark ? "dark" : "light";
}

/** The page itself holds the theme, so the colors of `tokens.css` follow without React. */
export function switchTheme(root: Root, store: Store): Theme {
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  try {
    store.setItem(KEY, next);
  } catch {
    // See above.
  }
  return next;
}
