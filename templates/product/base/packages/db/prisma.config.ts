import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

const file = new URL("../../.env", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);

export default defineConfig({
  schema: "prisma/schema",
  migrations: { path: "prisma/migrations" },
  // Empty is enough to generate the client.
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
