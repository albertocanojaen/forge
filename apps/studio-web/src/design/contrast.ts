import type { DesignKit } from "../../../../src/core/design-kit.js";

export const HEX = /^#[0-9a-f]{6}$/i;
/** What the harness asks for too. */
const ENOUGH = 4.5;
const PAIRS = [
  ...["text", "quiet", "good", "warning", "bad"].flatMap((one) => [
    [one, "background"] as const,
    [one, "surface"] as const,
  ]),
  ["on-main", "main"] as const,
];

/** How light a color is for the eye, as WCAG says it. */
function lightOf(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastOf(one: string, other: string): number {
  const [low = 0, high = 0] = [lightOf(one), lightOf(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

/** A sentence for each text that is hard to read on its background. */
export const hardToRead = (colors: DesignKit["colors"]): string[] =>
  PAIRS.flatMap(([text, on]) =>
    (["light", "dark"] as const).flatMap((mode) => {
      const [front = "", back = ""] = [colors[text]?.[mode], colors[on]?.[mode]];
      if (!HEX.test(front) || !HEX.test(back)) return [];
      const found = contrastOf(front, back);
      if (found >= ENOUGH) return [];
      // Down, because 4.49 is not enough and must not read as 4.5.
      const shown = (Math.floor(found * 10) / 10).toFixed(1);
      return `${text} on ${on} is hard to read in ${mode}. Its contrast is ${shown}, and it needs ${ENOUGH}.`;
    }),
  );
