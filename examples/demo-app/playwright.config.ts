import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4310";

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["junit", { outputFile: "reports/junit.xml" }]],
  use: { baseURL },
  webServer: { command: "node server.ts", url: baseURL, env: { PORT: "4310" } },
});
