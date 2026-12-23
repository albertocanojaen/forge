import { CHECKS } from "./plan.js";
import { TEMPLATE_FILE } from "./template.js";

/** What an agent gets that helps a person to write a template. `example` is a folder to read. */
export function templatePrompt(
  templates: { id: string; manifest: { description: string } }[],
  example: string,
): string {
  return `Help me write a template for new projects. Forge makes the repo of a project from it: the files, the tests, the CI and the restrictions that hold for every later change. Small agents then build one story at a time in such a repo, in CI, without a network, a secret or a way to install packages.

Go through these steps with me, a few questions at a time, and recommend something in each one:

1. **For whom.** Which projects start from it, and which team works on them?
2. **From what.** Extend a template when most of it fits, and start from nothing only for another stack. There is:
${templates.map(({ id, manifest }) => `   - ${id}: ${manifest.description}`).join("\n")}
3. **Restrictions.** This is the most important step. Ask what must always hold: the architecture, the data and where it may be, security, packages, names. Ask why. Give each one a check when a machine can see it in the files. Every project keeps all of them, and a template that extends another one cannot remove or change one of its restrictions.
4. **The stack.** The languages, the frameworks, the database, the tests, and where it runs. Take versions that work together.
5. **Parts.** What only some projects need, such as a worker or a login, is a part that a plan can choose.
6. **Tools.** Which MCP servers people want for their own agents.

When we agree, write these files in this folder, and nothing else:

- \`${TEMPLATE_FILE}\`:

\`\`\`yaml
name: Shop
description: One sentence, so that an agent knows when to choose it.
extends: product # or leave it out
# Run in the new project, in this order. With "extends" it can be left out. Only plain words, no quotes or pipes.
commands:
  - pnpm install
restrictions:
  - id: data-in-the-eu
    rule: Data of customers stays on servers in the EU.
    why: Our contracts say so.
  - id: no-jquery
    rule: The page uses no jQuery.
    checks:
      - { kind: packages, never: [jquery] }
mcp:
  - { id: wiki, description: The wiki of the team, url: "https://wiki.example.com/mcp", token: WIKI_TOKEN }
  - { id: browser, description: A browser, command: npx --yes @playwright/mcp@0.0.88, env: [] }
parts:
  search:
    description: Search with its own index
    needs: []
    restrictions: []
    insert:
      - { file: src/app.ts, at: imports, text: 'import "./search.ts";' }
\`\`\`

- \`base/\`: the files of every project.
- \`parts/NAME/\`: the files that a part adds. \`parts/A+B/\` is for projects with both.
- \`README.md\`: for whom the template is and what it decides.

Rules:
- The checks of a restriction are:
${CHECKS}
- \`__NAME__\` in a file becomes the name of the project. Write \`_gitignore\` for \`.gitignore\`.
- A part can add text above a line that has \`forge:imports\`, or another word after \`forge:\`, such as \`// forge:imports\`. Forge removes these lines.
- When two layers have the same file, JSON and YAML are merged, and Markdown, \`.gitignore\` and \`Caddyfile\` are put one after the other. With "extends", any other file replaces the one of the other template. Between parts, two other files with the same path are a mistake.
- \`base/package.json\` has a script "test" that runs Vitest, Playwright, Jest or the test runner of Node, with at least one test that passes. The tests use no network, no Docker and no secret. Forge runs them before it creates a repo.
- Write a small feature that goes through all layers, so that agents see how it is done here, and an \`AGENTS.md\` with the commands, the folders and the rules of the code.
- "mcp" has names of variables and never a secret. No file here has one.
- Forge adds these by itself, so leave them out: \`forge.yml\`, \`.mcp.json\`, the workflows of Forge, the rules for merging, and docs/ARCHITECTURE.md, docs/RESTRICTIONS.md and docs/PROCESS.md.
- ${example} has a complete template that you can read as an example. Change nothing there.
- Do not create a repo. I do that with Forge after I have read the files.
`;
}
