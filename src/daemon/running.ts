import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const schema = z.object({ pid: z.int().positive(), version: z.string().max(100) });
const fileIn = (data: string) => join(data, "service.json");

/** The service says which version it is, because npm can replace its files while it runs. */
export function writeRunning(data: string, version: string, pid = process.pid): void {
  mkdirSync(data, { recursive: true });
  const file = fileIn(data);
  writeFileSync(`${file}.new`, JSON.stringify({ pid, version }));
  renameSync(`${file}.new`, file);
}

/** `undefined` when this process did not say it, as before Forge had this file. */
export function readRunning(data: string, pid: number): string | undefined {
  try {
    const found = schema.parse(JSON.parse(readFileSync(fileIn(data), "utf8")));
    return found.pid === pid ? found.version : undefined;
  } catch {
    return undefined;
  }
}
