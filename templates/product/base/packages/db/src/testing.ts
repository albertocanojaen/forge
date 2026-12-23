import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "./generated/client.ts";
import type { Database } from "./index.ts";

const MIGRATIONS = new URL("../prisma/migrations/", import.meta.url);

/** A new, empty Postgres inside this process, with all migrations. It needs no Docker. */
export async function testDatabase(): Promise<{ db: Database; close: () => Promise<void> }> {
  const postgres = new PGlite();
  const folders = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((one) =>
    one.isDirectory(),
  );
  for (const { name } of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    await postgres.exec(readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS), "utf8"));
  }
  const db = new PrismaClient({ adapter: new PrismaPGlite(postgres) });
  return {
    db,
    close: async () => {
      await db.$disconnect();
      await postgres.close();
    },
  };
}
