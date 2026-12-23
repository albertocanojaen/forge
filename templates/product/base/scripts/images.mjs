// Builds an image for each deploy/*.Dockerfile, but only when something in it changed:
// node scripts/images.mjs REGISTRY. Writes the exact images of this release to release.env.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const registry = process.argv[2]?.toLowerCase();
if (!registry) throw new Error("Say where the images go, such as ghcr.io/me/shop.");
const run = (program, args) =>
  execFileSync(program, args, { encoding: "utf8", maxBuffer: 1e8, stdio: ["ignore", "pipe", "pipe"] });

const { tasks } = JSON.parse(run("pnpm", ["exec", "turbo", "run", "build", "generate", "--dry=json"]));
const shared = [".dockerignore", "scripts/bundle.mjs", "package.json", "tsconfig.base.json"];
const lines = readdirSync("deploy")
  .filter((file) => file.endsWith(".Dockerfile"))
  .map((file) => {
    const name = file.replace(".Dockerfile", "");
    const taskId = name === "migrate" ? "@app/db#generate" : `@app/${name}#build`;
    const task = tasks.find((one) => one.taskId === taskId);
    if (!task) throw new Error(`deploy/${file} needs a task ${taskId}.`);
    const hash = createHash("sha256").update(task.hash);
    for (const path of [`deploy/${file}`, ...shared]) hash.update(readFileSync(path));
    const image = `${registry}/${name}`;
    const tag = `${image}:${hash.digest("hex").slice(0, 32)}`;
    const digest = () =>
      run("docker", ["buildx", "imagetools", "inspect", tag, "--format", "{{json .Manifest.Digest}}"]);
    let found;
    try {
      found = digest();
      console.log(`${name}: did not change`);
    } catch {
      console.log(`${name}: building`);
      execFileSync("docker", ["buildx", "build", "--push", "--provenance=false", "--file", `deploy/${file}`, "--tag", tag, "."], { stdio: "inherit" });
      found = digest();
    }
    return `${name.toUpperCase()}_IMAGE=${image}@${JSON.parse(found)}`;
  });
writeFileSync("release.env", `${lines.join("\n")}\n`);
