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

const HEX = "#[0-9a-fA-F]{6}";
const ONE = new RegExp(`^${HEX}$`);
const TWO = new RegExp(`^light-dark\\(\\s*(${HEX})\\s*,\\s*(${HEX})\\s*\\)$`);
/** No parentheses, so there is no address in it that a browser would load. */
const FONT = /^[A-Za-z0-9 ,'"_-]{1,200}$/;
const SIZE = /^\d{1,3}(\.\d{1,4})?(rem|px)$/;

function withoutComments(css: string): string {
  const [first = "", ...others] = css.split("/*");
  return [first, ...others.map((part) => part.split("*/").slice(1).join("*/"))].join(" ");
}

function readColor(value: string): KitColor | undefined {
  if (ONE.test(value)) return { light: value, dark: value };
  const [, light, dark] = TWO.exec(value) ?? [];
  return light && dark ? { light, dark } : undefined;
}

/** Reads the values that Forge knows. The file is of the repo, so nothing else of it gets out. */
export function parseKit(css: string): DesignKit {
  const kit: DesignKit = { colors: {}, values: {}, problems: [] };
  const found = new Map<string, string[]>();
  for (const [, name = "", value = ""] of withoutComments(css).matchAll(
    /(?<![\w-])--([a-z-]+)\s*:([^;{}]*)/g,
  )) {
    found.set(name, [...(found.get(name) ?? []), value.trim()]);
  }
  const read = (name: string, use: (value: string) => boolean, example: string) => {
    const [value, ...more] = found.get(name) ?? [];
    if (value === undefined) kit.problems.push(`\`--${name}\` is missing.`);
    else if (!use(value)) {
      kit.problems.push(
        `\`--${name}\` has a value that Forge cannot show. Write it as ${example}.`,
      );
    } else if (more.length > 0) {
      kit.problems.push(`\`--${name}\` is there ${more.length + 1} times. This is the first one.`);
    }
  };
  for (const name of KIT_COLORS) {
    const use = (value: string) => {
      const color = readColor(value);
      if (color) kit.colors[name] = color;
      return color !== undefined;
    };
    read(`color-${name}`, use, "`light-dark(#1f5a45, #8fd3b6)`");
  }
  const keep = (name: string, form: RegExp) => (value: string) => {
    if (form.test(value)) kit.values[name] = value;
    return form.test(value);
  };
  for (const name of FONTS) read(name, keep(name, FONT), "`Inter, sans-serif`");
  for (const name of SIZES) read(name, keep(name, SIZE), "`1rem` or `16px`");
  return kit;
}
