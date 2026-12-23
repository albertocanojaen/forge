import { defineConfig } from "@playwright/test";

/** The local page in a real browser. It needs the built page, so run `pnpm test:ui`. */
export default defineConfig({
  testDir: "src/server",
  testMatch: "*.spec.ts",
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: "list",
});
