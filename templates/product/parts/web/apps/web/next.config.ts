import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

const root = join(import.meta.dirname, "../..");
const file = join(root, ".env");
if (existsSync(file)) process.loadEnvFile(file);

export default {
  // The rules for agents are in the root folder.
  agentRules: false,
  experimental: { agentUpgrade: false },
  output: "standalone",
  outputFileTracingRoot: root,
  // As on the server, where Caddy does this: the browser finds the API at /api.
  rewrites: async () => [
    { source: "/api/:path*", destination: `${process.env.API_URL ?? "http://localhost:4000"}/:path*` },
  ],
  transpilePackages: ["@app/contracts"],
} satisfies NextConfig;
