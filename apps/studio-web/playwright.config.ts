import { defineConfig } from "@playwright/test";

/** Forge Studio in a real browser: `pnpm test:studio`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "../../test-results/studio",
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4317" },
  webServer: {
    command: "pnpm studio",
    cwd: "../..",
    url: "http://127.0.0.1:4317",
    reuseExistingServer: !process.env.CI,
  },
});
