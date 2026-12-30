// Builds the public site from site/ into site-dist/, with the colors, fonts and logo of the UI kit.
// It stops when a link to a page, a section or a file leads nowhere.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const from = join(root, "site");
const out = join(root, "site-dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(join(from, "img"), join(out, "img"), { recursive: true });
for (const file of ["site.css", "site.js"]) cpSync(join(from, file), join(out, file));
cpSync(join(root, "design/forge-ui-kit/tokens.css"), join(out, "tokens.css"));
cpSync(join(root, "design/forge-ui-kit/fonts"), join(out, "fonts"), { recursive: true });
cpSync(join(root, "assets/logo"), join(out, "logo"), { recursive: true });

const shot = (_, name, caption) => {
  const alt = caption.replaceAll('"', "&quot;");
  return `<figure class="shot"><a href="img/${name}-light.webp"><picture><source media="(prefers-color-scheme: dark)" srcset="img/${name}-dark.webp"><img src="img/${name}-light.webp" alt="Forge Studio: ${alt}" width="1920" height="1200" loading="lazy"></picture></a><figcaption>${caption}</figcaption></figure>`;
};
const layout = readFileSync(join(from, "layout.html"), "utf8");
const pages = new Map();
for (const file of readdirSync(join(from, "pages"))) {
  const [, title, description, text] =
    /^title: (.+)\ndescription: (.+)\n([\s\S]+)$/.exec(readFileSync(join(from, "pages", file), "utf8")) ?? [];
  if (!text) throw new Error(`${file} needs a title and a description in its first two lines.`);
  const main = text.replace(/^\[\[(\S+) (.+)\]\]$/gm, shot);
  const links = [...main.matchAll(/<h2 id="([^"]+)">(.+?)<\/h2>/g)]
    .map(([, id, name]) => `<li><a href="#${id}">${name}</a></li>`)
    .join("");
  const name = file.replace(".html", "");
  const body =
    name === "index"
      ? `<main id="main">${main}</main>`
      : `<div class="with-side"><nav class="side-nav" aria-label="On this page"><ol>${links}</ol></nav><details class="small-nav"><summary>On this page</summary><ol>${links}</ol></details><main id="main" class="read">${main}</main></div>`;
  const values = { title, description, name, body };
  const html = layout
    .replace(/\{\{(\w+)\}\}/g, (_, key) => values[key])
    .replace(`<a href="${file}">`, `<a href="${file}" aria-current="page">`);
  pages.set(file, html);
  writeFileSync(join(out, file), html);
}

const broken = [];
for (const [file, html] of pages) {
  for (const [, link] of html.matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
    if (/^https:/.test(link)) continue;
    const [path, id] = link.split("#");
    const isThere = existsSync(join(out, path || file));
    const page = pages.get(path || file);
    if (!isThere || (id && !page?.includes(`id="${id}"`))) broken.push(`${file}: ${link}`);
  }
}
if (broken.length > 0) {
  console.error(`These links lead nowhere:\n${broken.join("\n")}`);
  process.exit(1);
}
console.log(`${pages.size} pages are in site-dist/`);
