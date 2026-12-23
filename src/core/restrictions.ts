import { posix } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { protectedMatcher, quote } from "./protected-paths.js";

const line = z
  .string()
  .trim()
  .min(1, "write a text")
  .max(400)
  .refine((text) => !/[\r\n\u2028\u2029]/.test(text), "write it on one line");
const lines = z.array(line).min(1).max(50);
const paths = z
  .array(
    line.refine(
      (path) => !/[{}\\!]|(^|\/)\.\.(\/|$)/.test(path),
      'use only names, "*", "**" and "?"; write one path per line',
    ),
  )
  .min(1)
  .max(50);

/** What a machine can check, from the text of the files alone. Nothing of the repo runs. */
const checkSchema = z.discriminatedUnion("kind", [
  /** Files in `in` import none of `never`, unless it is in `except`: packages, or paths of the repo. */
  z.strictObject({
    kind: z.literal("imports"),
    in: paths,
    never: lines,
    except: lines.optional(),
  }),
  /** No package.json asks for these packages. */
  z.strictObject({ kind: z.literal("packages"), never: lines }),
  /** Files in `in` do not have these texts. */
  z.strictObject({ kind: z.literal("text"), in: paths, never: lines }),
  /** There are no such files. */
  z.strictObject({ kind: z.literal("files"), never: paths, except: paths.optional() }),
  /** Such a file is never changed or deleted after it was added. */
  z.strictObject({ kind: z.literal("frozen"), files: paths }),
  /** In these Docker Compose files, only these services open a port to the world. */
  z.strictObject({ kind: z.literal("ports"), in: paths, only: z.array(line).max(50) }),
]);
export type Check = z.infer<typeof checkSchema>;

export const restrictionSchema = z.strictObject({
  id: z
    .string()
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use small letters, digits and "-"'),
  /** What always holds, for people and agents. */
  rule: line,
  why: line.optional(),
  /** Without it, a person checks the restriction in the review. */
  checks: z.array(checkSchema).min(1).max(20).optional(),
});
export type Restriction = z.infer<typeof restrictionSchema>;

/** The ids are the names of the restrictions, so each one is there once. */
export const restrictionsSchema = z
  .array(restrictionSchema)
  .max(60)
  .superRefine((all, context) => {
    all.forEach(({ id }, i) => {
      if (all.findIndex((one) => one.id === id) === i) return;
      context.addIssue({
        code: "custom",
        path: [i, "id"],
        message: `"${id}" is there twice. A restriction cannot be replaced, only added`,
      });
    });
  });

/** A file before and after a change. `undefined` means that it is not there. */
export type FileChange = { path: string; before?: string | undefined; after?: string | undefined };
export type Broken = { id: string; rule: string; path: string; detail: string };

/** What a change breaks. What was wrong before does not count, so an old repo can start with it. */
export function findBroken(restrictions: Restriction[], changes: FileChange[]): Broken[] {
  return restrictions.flatMap(({ id, rule, checks = [] }) =>
    checks.map(checkerOf).flatMap((check) =>
      changes.flatMap(({ path, before, after }) => {
        const old = new Set(before === undefined ? [] : check.problems(path, before));
        const found = [
          ...(after === undefined
            ? []
            : check.problems(path, after).filter((one) => !old.has(one))),
          ...(before === undefined || before === after ? [] : (check.changed?.(path) ?? [])),
        ];
        return [...new Set(found)].map((detail) => ({ id, rule, path, detail }));
      }),
    ),
  );
}

type Checker = {
  problems: (path: string, text: string) => string[];
  /** For a file that was there before. */
  changed?: (path: string) => string[];
};

function checkerOf(check: Check): Checker {
  if (check.kind === "files") {
    const isWrong = protectedMatcher(check.never);
    const isFine = protectedMatcher(check.except ?? []);
    return {
      problems: (path) => (isWrong(path) && !isFine(path) ? ["this file must not exist"] : []),
    };
  }
  if (check.kind === "frozen") {
    const isFrozen = protectedMatcher(check.files);
    return {
      problems: () => [],
      changed: (path) => (isFrozen(path) ? ["it must stay as it was when it was added"] : []),
    };
  }
  if (check.kind === "packages") {
    return {
      problems: (path, text) =>
        posix.basename(path) === "package.json"
          ? packagesIn(text)
              .filter((name) => check.never.some((never) => isPackage(name, never)))
              .map((name) => `it asks for the package ${quote(name)}`)
          : [],
    };
  }
  const isIn = protectedMatcher(check.in);
  if (check.kind === "text") {
    return {
      problems: (path, text) =>
        isIn(path)
          ? check.never
              .filter((never) => text.includes(never))
              .map((never) => `it has the text ${quote(never)}`)
          : [],
    };
  }
  if (check.kind === "ports") {
    return {
      problems: (path, text) =>
        isIn(path)
          ? openPorts(text)
              .filter((service) => !check.only.includes(service))
              .map((service) => `the service ${quote(service)} opens a port`)
          : [],
    };
  }
  const matcher = (list: string[]) => {
    const isPath = protectedMatcher(list.map((path) => `/${path}`));
    return (name: string, from: string) =>
      /^\.{1,2}(\/|$)/.test(name)
        ? isPath(posix.join(posix.dirname(from), name))
        : isPath(name) || list.some((one) => isPackage(name, one));
  };
  const isWrong = matcher(check.never);
  const isFine = matcher(check.except ?? []);
  return {
    problems: (path, text) =>
      isIn(path)
        ? importsIn(path, text)
            .filter((name) => isWrong(name, path) && !isFine(name, path))
            .map((name) => `it imports ${quote(name)}`)
        : [],
  };
}

/** The package itself or a part of it, also for names with "." such as `java.sql`. */
const isPackage = (name: string, never: string) =>
  never.endsWith("*")
    ? name.startsWith(never.slice(0, -1))
    : name === never || name.startsWith(`${never}/`) || name.startsWith(`${never}.`);

/** What the names of other files look like in each language. A comment that looks so counts too. */
const IMPORTS: [files: RegExp, names: RegExp[]][] = [
  [
    /\.([cm]?[jt]sx?|vue|svelte|astro)$/i,
    [
      /\bfrom\s*["']([^"'\n]+)["']/g,
      /\bimport\s*["']([^"'\n]+)["']/g,
      /\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g,
    ],
  ],
  [/\.py$/i, [/^\s*from\s+([\w.]+)\s+import\b/gm, /^\s*import\s+([\w.]+)/gm]],
  [/\.(java|kt|kts|scala|cs|php)$/i, [/^\s*(?:import|using|use)\s+(?:static\s+)?([\w.\\]+)/gm]],
  [/\.go$/i, [/^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"\n]+)"\s*$/gm]],
];
function importsIn(path: string, text: string): string[] {
  const names = IMPORTS.find(([files]) => files.test(path))?.[1] ?? [];
  return names.flatMap((name) => [...text.matchAll(name)].map(([, found = ""]) => found));
}

const some = z.record(z.string(), z.unknown()).optional().catch(undefined);
const packageSchema = z.object({
  dependencies: some,
  devDependencies: some,
  optionalDependencies: some,
  peerDependencies: some,
});
function packagesIn(text: string): string[] {
  try {
    return Object.values(packageSchema.parse(JSON.parse(text))).flatMap((all) =>
      Object.keys(all ?? {}),
    );
  } catch {
    // Its own tools say that it is wrong.
    return [];
  }
}

const composeSchema = z.object({
  services: z.record(
    z.string(),
    z
      .object({ ports: z.array(z.unknown()).optional(), network_mode: z.unknown().optional() })
      .nullable(),
  ),
});
/** The services that others can reach from outside. Docker opens these ports also in a firewall. */
function openPorts(text: string): string[] {
  let services: z.infer<typeof composeSchema>["services"];
  try {
    ({ services } = composeSchema.parse(parse(text)));
  } catch {
    return [];
  }
  const isLocal = (port: unknown) =>
    typeof port === "string"
      ? /^(127\.0\.0\.1|localhost|\[::1\]):/.test(port)
      : z.object({ host_ip: z.enum(["127.0.0.1", "::1"]) }).safeParse(port).success;
  return Object.entries(services).flatMap(([name, service]) =>
    service?.network_mode === "host" || service?.ports?.some((port) => !isLocal(port))
      ? [name]
      : [],
  );
}

/** The same words on the issue, in CI and in a terminal. Paths and names are untrusted. */
export const brokenText = (all: Broken[]): string =>
  all
    .slice(0, 20)
    .map(({ id, path, detail }) => `- \`${quote(path)}\` breaks \`${id}\`: ${codeOf(detail)}`)
    .concat(all.length > 20 ? [`- and ${all.length - 20} more`] : [])
    .concat("", ...rulesOf(all))
    .join("\n");
/** A quoted name goes in a code span, so it cannot mention people. */
const codeOf = (detail: string) => detail.replace(/".*"/s, "`$&`");
const rulesOf = (all: Broken[]) =>
  [...new Map(all.map(({ id, rule }) => [id, rule]))].map(([id, rule]) => `\`${id}\`: ${rule}`);

/** For people and agents, in the repo. `forge.yml` has what counts. */
export function restrictionsText(restrictions: Restriction[]): string {
  const list = restrictions
    .map(({ id, rule, why, checks }) =>
      [
        `## ${id}`,
        rule,
        ...(why ? [`Why: ${why}`] : []),
        checks ? "Forge checks it in every pull request." : "A person checks it in the review.",
      ].join("\n\n"),
    )
    .join("\n\n");
  return `# Restrictions

These always hold, for people and for agents. They were agreed when the project was created, and \`forge.yml\` has them with their checks. An agent cannot change that file. A person changes a restriction in a pull request of its own, before the code that needs it.

${list}
`;
}
