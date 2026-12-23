import { useSyncExternalStore } from "react";
import logoDark from "../../assets/logo/logo-dark.svg";
import logoLight from "../../assets/logo/logo-light.svg";
import { Icon } from "./parts.js";
import { remember, remembered } from "./remember.js";
import "./theme.css";

const THEMES = [
  ["system", "Same as this computer"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;
type Theme = (typeof THEMES)[number][0];

const root = document.documentElement;
const system = matchMedia("(prefers-color-scheme: dark)");
const watchers = new Set<() => void>();
let theme: Theme = THEMES.find(([name]) => name === remembered("theme"))?.[0] ?? "system";
// Before the first picture of the page. The colors are in `style.css`.
root.dataset.theme = theme;

const watch = (tell: () => void) => {
  watchers.add(tell);
  system.addEventListener("change", tell);
  return () => {
    watchers.delete(tell);
    system.removeEventListener("change", tell);
  };
};
const choose = (next: Theme) => {
  theme = next;
  root.dataset.theme = next;
  remember("theme", next);
  for (const tell of watchers) tell();
};

export function Logo() {
  const dark = useSyncExternalStore(watch, () =>
    theme === "system" ? system.matches : theme === "dark",
  );
  return <img src={dark ? logoDark : logoLight} alt="Forge" width="94" height="28" />;
}

export function ThemeChoice() {
  const now = useSyncExternalStore(watch, () => theme);
  return (
    <fieldset className="themes">
      <legend className="hidden">Colors</legend>
      {THEMES.map(([name, text]) => (
        <label key={name} title={text}>
          <input
            type="radio"
            name="theme"
            className="hidden"
            checked={name === now}
            onChange={() => choose(name)}
          />
          <Icon name={name} />
          <span className="hidden">{text}</span>
        </label>
      ))}
    </fieldset>
  );
}
