// Puts src/main.ts and the packages of this repo in dist/main.js. Packages from npm stay outside.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { build } = createRequire(join(process.cwd(), "package.json"))("esbuild");
const { dependencies = {} } = JSON.parse(readFileSync("package.json", "utf8"));
await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  // Also their inner paths, such as "@prisma/client/runtime/client".
  external: Object.keys(dependencies)
    .filter((name) => !name.startsWith("@app/"))
    .flatMap((name) => [name, `${name}/*`]),
});
