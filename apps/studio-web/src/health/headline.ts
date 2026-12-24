import type { Check } from "../../../../src/github/checks.js";

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

export function headline(checks: Pick<Check, "state">[]): { title: string; intro: string } {
  const count = (state: Check["state"]) => checks.filter((one) => one.state === state).length;
  const missing = count("missing");
  const unknown = count("unknown");
  const hidden =
    unknown > 0 &&
    `Forge cannot see ${unknown === 1 ? "one setting, so look at it" : `${unknown} settings, so look at them`} on GitHub.`;
  if (missing > 0) {
    const intro = "Until then, Forge cannot do its work in this repo.";
    return {
      title: `${NUMBERS[missing] ?? missing} ${missing === 1 ? "thing needs" : "things need"} a fix`,
      intro: hidden ? `${intro} ${hidden}` : intro,
    };
  }
  if (hidden) return { title: "Nothing is missing that Forge can see", intro: hidden };
  return { title: "Everything is ready", intro: "Forge can work in this repo." };
}

export function ago(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}
