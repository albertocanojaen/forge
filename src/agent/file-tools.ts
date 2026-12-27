import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, matchesGlob, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

/**
 * The tools that Codex reads files with, because its own way is a shell. This is a small MCP server
 * that only knows one folder. It changes nothing, starts nothing and opens no connection.
 */

const MAX_FILE = 5_000_000;
const MAX_TEXT = 60_000;
const MAX_LINES = 2_000;
const MAX_LINE = 500;
const MAX_FOUND = 200;
const SKIPPED = new Set([".git", "node_modules"]);
const IMAGES = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const path = z.string().min(1).max(1_000);
const line = z.int().positive();
const inputs = {
  read_file: z.strictObject({
    path: path.describe("Path of the file, from the root of the repo"),
    from: line.optional().describe("First line to read, counted from 1"),
    lines: line.max(MAX_LINES).optional().describe(`How many lines, at most ${MAX_LINES}`),
  }),
  list_files: z.strictObject({
    glob: path.optional().describe('Only paths that match, such as "src/**/*.ts"'),
  }),
  search_text: z.strictObject({
    text: z.string().min(1).max(500).describe("Exact text to find, not a pattern"),
    glob: path.optional().describe('Only in files that match, such as "src/**/*.ts"'),
  }),
};
const ABOUT = {
  read_file:
    "Read a file of the repo with the numbers of its lines, or look at an image. Search first, and read only the lines that you need.",
  list_files: "List the files of the repo.",
  search_text: "Find the lines that have a text, in all files of the repo.",
};
type Name = keyof typeof inputs;
export const FILE_TOOLS = Object.keys(inputs) as Name[];

/** What each tool does in one folder. Throws an error with a text for the agent. */
export function createFileTools(folder: string) {
  const root = realpathSync(folder);

  /** Follows links first, so that none of them leads out of the folder. */
  function open(name: string): string {
    let real: string;
    try {
      real = realpathSync(resolve(root, name));
    } catch {
      throw new Error("There is no such file. Use list_files to see what there is.");
    }
    const inside = relative(root, real);
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new Error("This path is outside the repo. Only files of the repo can be read.");
    }
    if (inside.split(sep).includes(".git")) throw new Error("The folder .git cannot be read.");
    const stat = statSync(real);
    if (!stat.isFile()) throw new Error("This is not a file. Use list_files to see what there is.");
    if (stat.size > MAX_FILE) throw new Error("This file is larger than 5 MB.");
    return real;
  }

  function paths(glob: string | undefined): string[] {
    const found: string[] = [];
    const walk = (inside: string) => {
      for (const entry of readdirSync(join(root, inside), { withFileTypes: true })) {
        if (SKIPPED.has(entry.name)) continue;
        const one = inside ? `${inside}/${entry.name}` : entry.name;
        // A link is no folder and no file here, so it is not followed.
        if (entry.isDirectory()) walk(one);
        else if (entry.isFile() && (!glob || matchesGlob(one, glob))) found.push(one);
      }
    };
    walk("");
    return found.sort();
  }

  const tools: { [N in Name]: (input: z.infer<(typeof inputs)[N]>) => Content } = {
    read_file({ path: name, from = 1, lines = MAX_LINES }) {
      const file = open(name);
      const mimeType = IMAGES.get(extname(file).toLowerCase());
      const bytes = readFileSync(file);
      if (mimeType) return { type: "image", data: bytes.toString("base64"), mimeType };
      if (bytes.includes(0)) throw new Error("This file is not text.");
      const all = bytes.toString("utf8").replace(/\n$/, "").split("\n");
      const part = all.slice(from - 1, from - 1 + lines).map((text, i) => `${from + i}\t${text}`);
      const end = Math.min(all.length, from - 1 + lines);
      const rest =
        end < all.length ? `\n[${all.length} lines in all. Read on from ${end + 1}.]` : "";
      return text(part.join("\n") + rest);
    },
    list_files({ glob }) {
      return text(paths(glob).join("\n") || "No file matches.");
    },
    search_text({ text: wanted, glob }) {
      const found: string[] = [];
      for (const one of paths(glob)) {
        const file = join(root, one);
        if (statSync(file).size > MAX_FILE) continue;
        const bytes = readFileSync(file);
        if (bytes.includes(0)) continue;
        for (const [i, content] of bytes.toString("utf8").split("\n").entries()) {
          if (!content.includes(wanted)) continue;
          if (found.length === MAX_FOUND) {
            return text(`${found.join("\n")}\n[There are more. Use a longer text or a glob.]`);
          }
          found.push(`${one}:${i + 1}\t${content.slice(0, MAX_LINE)}`);
        }
      }
      return text(found.join("\n") || "Nothing found.");
    },
  };

  return (name: Name, input: unknown): Content => {
    const wrong = (error: z.ZodError) => new Error(`Wrong input. ${z.prettifyError(error)}`);
    const read = <N extends Name>(one: N): Content => {
      const result = inputs[one].safeParse(input);
      if (!result.success) throw wrong(result.error);
      return tools[one](result.data as z.infer<(typeof inputs)[N]>);
    };
    return read(name);
  };
}

const text = (content: string): Content => ({
  type: "text",
  text:
    content.length > MAX_TEXT
      ? `${content.slice(0, MAX_TEXT)}\n[Cut off here. Ask for less at once.]`
      : content,
});

const messageSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.unknown(),
});
const startSchema = z.object({ protocolVersion: z.string() });
const callSchema = z.object({ name: z.string(), arguments: z.unknown() });

/** The answer to one message of MCP, or `undefined` for a message that wants none. */
export function answer(
  run: ReturnType<typeof createFileTools>,
  source: string,
): string | undefined {
  let message: z.infer<typeof messageSchema>;
  try {
    message = messageSchema.parse(JSON.parse(source));
  } catch {
    return undefined;
  }
  const { id, method, params } = message;
  if (id === undefined) return undefined;
  const reply = (body: object) => JSON.stringify({ jsonrpc: "2.0", id, ...body });
  const say = (content: Content, isError = false) =>
    reply({ result: { content: [content], isError } });
  switch (method) {
    case "initialize":
      return reply({
        result: {
          protocolVersion: startSchema.safeParse(params).data?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "files", version: "1" },
        },
      });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({
        result: {
          tools: FILE_TOOLS.map((name) => ({
            name,
            description: ABOUT[name],
            inputSchema: z.toJSONSchema(inputs[name]),
            annotations: { readOnlyHint: true, openWorldHint: false },
          })),
        },
      });
    case "tools/call": {
      const call = callSchema.safeParse(params).data;
      const name = FILE_TOOLS.find((one) => one === call?.name);
      if (!name) return say(text("There is no such tool."), true);
      try {
        return say(run(name, call?.arguments ?? {}));
      } catch (error) {
        return say(text(error instanceof Error ? error.message : String(error)), true);
      }
    }
    default:
      return reply({ error: { code: -32601, message: "Unknown method" } });
  }
}

// Codex starts this file as a program, with the folder as its only argument.
if (import.meta.main) {
  const run = createFileTools(process.argv[2] ?? "");
  createInterface({ input: process.stdin }).on("line", (source) => {
    const reply = answer(run, source);
    if (reply) process.stdout.write(`${reply}\n`);
  });
}
