import { ExplainedError } from "./failure.js";

/** Where the bundle `design` of the harness saves the design of an app. */
export const DESIGN_FILES = { tokens: "design/tokens.css", rules: "design/DESIGN.md" } as const;

/** The names are those that the harness writes. Each one has the prefix that Tailwind gives it. */
export const KIT_COLORS = [
  ...["background", "surface", "text", "quiet", "line"],
  ...["main", "on-main", "good", "warning", "bad"],
] as const;
const FONTS = ["font-text", "font-title", "font-code"];
const SIZES = [
  ...["text-small", "text-body", "text-section", "text-title"],
  ...["spacing", "radius-control", "radius-card"],
];

export type KitColor = { light: string; dark: string };
export type DesignKit = {
  /** By the name without `--color-`. Only those that are right. */
  colors: Record<string, KitColor>;
  /** Fonts and sizes, by the name without `--`. Only those that are right. */
  values: Record<string, string>;
  /** What is missing or cannot be shown, each with its name. */
  problems: string[];
};

const COLOR = "`light-dark(#1f5a45, #8fd3b6)`";
const HEX = "#[0-9a-fA-F]{6}";
const ONE = new RegExp(`^${HEX}$`);
const TWO = new RegExp(`^light-dark\\(\\s*(${HEX})\\s*,\\s*(${HEX})\\s*\\)$`);
/** No parentheses, so there is no address in it that a browser would load. */
export const KIT_FONT = /^[A-Za-z0-9 ,'"_-]{1,200}$/;
const SIZE = /^\d{1,3}(\.\d{1,4})?(rem|px)$/;

/** Spaces take the place of a comment, so that everything else stays where it was. */
const withoutComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (comment) => " ".repeat(comment.length));

const DECLARATION = /(?<![\w-])--([a-z-]+)\s*:([^;{}]*)/g;

function readColor(value: string): KitColor | undefined {
  if (ONE.test(value)) return { light: value, dark: value };
  const [, light, dark] = TWO.exec(value) ?? [];
  return light && dark ? { light, dark } : undefined;
}

/** The form of a value by its name, or `undefined` for a name that Forge does not know. */
function formOf(
  name: string,
): { isRight: (value: string) => boolean; example: string } | undefined {
  if (KIT_COLORS.some((color) => name === `color-${color}`)) {
    return { isRight: (value) => readColor(value) !== undefined, example: COLOR };
  }
  if (FONTS.includes(name)) {
    return { isRight: (value) => KIT_FONT.test(value), example: "`Inter, sans-serif`" };
  }
  if (SIZES.includes(name)) {
    return { isRight: (value) => SIZE.test(value), example: "`1rem` or `16px`" };
  }
  return undefined;
}

type Found = { name: string; value: string; start: number };

function declarationsOf(css: string): Found[] {
  return [...withoutComments(css).matchAll(DECLARATION)].map((match) => {
    const [all, name = "", value = ""] = match;
    const room = value.length - value.trimStart().length;
    return { name, value: value.trim(), start: match.index + all.length - value.length + room };
  });
}

/** Reads the values that Forge knows. The file is of the repo, so nothing else of it gets out. */
export function parseKit(css: string): DesignKit {
  const kit: DesignKit = { colors: {}, values: {}, problems: [] };
  const found = Map.groupBy(declarationsOf(css), ({ name }) => name);
  const names = [...KIT_COLORS.map((name) => `color-${name}`), ...FONTS, ...SIZES];
  for (const name of names) {
    const form = formOf(name);
    const [first, ...more] = found.get(name) ?? [];
    if (!first) {
      kit.problems.push(`\`--${name}\` is missing.`);
      continue;
    }
    if (!form?.isRight(first.value)) {
      kit.problems.push(
        `\`--${name}\` has a value that Forge cannot show. Write it as ${form?.example}.`,
      );
      continue;
    }
    const color = readColor(first.value);
    if (color) kit.colors[name.slice("color-".length)] = color;
    else kit.values[name] = first.value;
    if (more.length > 0) {
      kit.problems.push(`\`--${name}\` is there ${more.length + 1} times. This is the first one.`);
    }
  }
  return kit;
}

/** Puts new values in the file, by the name without `--`. Every other letter stays as it is. */
export function editKit(css: string, changes: Record<string, string>): string {
  const missing: string[] = [];
  const places: (Found & { next: string })[] = [];
  const found = declarationsOf(css);
  for (const [name, next] of Object.entries(changes)) {
    const form = formOf(name);
    if (!form) throw new ExplainedError(`Forge does not know the value \`--${name}\`.`);
    if (!form.isRight(next)) {
      throw new ExplainedError(
        `Forge cannot save this value of \`--${name}\`. Write it as ${form.example}.`,
      );
    }
    const place = found.find((one) => one.name === name);
    if (place) places.push({ ...place, next });
    else missing.push(`  --${name}: ${next};\n`);
  }
  // From the end, so that the places before it stay right.
  const edited = places
    .toSorted((a, b) => b.start - a.start)
    .reduce(
      (text, { start, value, next }) =>
        text.slice(0, start) + next + text.slice(start + value.length),
      css,
    );
  if (missing.length === 0) return edited;
  return `${edited.trimEnd()}\n\n:root {\n${missing.join("")}}\n`;
}
