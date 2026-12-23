// Makes a real project from a template, with real packages, and runs all its checks:
// node scripts/try-template.mjs FOLDER TEMPLATE [PART...]
// Needs `pnpm build` first, and the network.
import { TOPICS } from "../dist/core/plan.js";
import { scaffold } from "../dist/scaffold.js";
import { createTemplates } from "../dist/templates.js";

const [parent, id, ...parts] = process.argv.slice(2);
if (!parent || !id) throw new Error("Give a folder and the name of a template.");
const start = Date.now();
const onStep = (step) => console.log(`${((Date.now() - start) / 1000).toFixed(1)}s ${step}`);
const decisions = Object.keys(TOPICS).map((topic) => ({ topic, choice: "A test", why: "A test" }));
const folder = await scaffold({
  parent,
  plan: { brief: "", project: { name: "try-it", template: id, parts }, decisions, restrictions: [], stories: [] },
  template: createTemplates().read(id),
  own: { commit: "0".repeat(64), story: "" },
  onStep,
});
onStep(`Done: ${folder}`);
