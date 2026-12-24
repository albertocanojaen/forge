// Compares a page of the running app with a screen of this kit.
// Setup: npm i -D playwright pixelmatch pngjs && npx playwright install chromium
// Usage: node check.mjs <screen> <url> [light|dark] [limit in %, default 0.02]
// Both pages render in the same browser, so fonts look the same on every system.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const [screen, url, theme = "light", limit = "0.02"] = process.argv.slice(2);
if (!screen || !url || !["light", "dark"].includes(theme) || !(Number(limit) >= 0)) {
  console.error("Usage: node check.mjs <screen> <url> [light|dark] [limit in %]");
  process.exit(2);
}
const size = { width: 1440, height: 900 };
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
let failed = true;
try {
  const page = await browser.newPage({ viewport: size, reducedMotion: "reduce", colorScheme: theme });
  const shoot = async (address) => {
    const response = await page.goto(address, { waitUntil: "load" });
    if (response && !response.ok() && response.status() !== 304) throw new Error(`${address} answered ${response.status()}`);
    await page.evaluate(async (t) => {
      document.documentElement.dataset.theme = t;
      await document.fonts.ready;
    }, theme);
    return PNG.sync.read(await page.screenshot({ animations: "disabled", caret: "hide" }));
  };
  const want = await shoot(new URL(`./screens/${screen}.html`, import.meta.url).href);
  const got = await shoot(url);
  const diff = new PNG(size);
  const pixels = pixelmatch(want.data, got.data, diff.data, size.width, size.height, { threshold: 0.1 });
  const percent = (pixels / (size.width * size.height)) * 100;
  const folder = new URL("./diff/", import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(new URL(`${screen}-${theme}.png`, folder), PNG.sync.write(diff));
  failed = percent > Number(limit);
  console.log(`${failed ? "FAIL" : "PASS"} ${screen} ${theme}: ${percent.toFixed(3)}% of pixels differ, limit ${limit}%. See diff/${screen}-${theme}.png`);
} finally {
  await browser.close();
}
process.exitCode = failed ? 1 : 0;
