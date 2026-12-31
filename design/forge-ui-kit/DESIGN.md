# Forge Studio UI

Read this before you build or change any screen of Forge Studio.

## What is in this folder

| Path | Use |
| --- | --- |
| `screens/*.html` | The source of truth. Exact sizes, spacing, copy and icons. Add `?theme=dark` for dark mode. |
| `reference/light`, `reference/dark` | The same screens as PNG, 1440 × 900. |
| `tokens.css` | Every color, for both themes. |
| `fonts/` | Archivo and IBM Plex Mono, both under the Open Font License. |
| `check.mjs` | Compares your running app with a screen, pixel by pixel. |

When this file and a screen disagree, the screen wins.

## How to build a screen

1. Open the HTML of the screen and read its values. Do not estimate them from the PNG.
2. Build it from the shared components below. Colors come only from `tokens.css`.
3. Serve the sample data of the screen from a fixture, so that text wraps the same way.
4. Run the check in both themes:
   `node check.mjs session http://127.0.0.1:4317/w/tea-shop/s/12 light`
5. Open the diff image, fix the largest area first, and repeat until it passes.

Never raise the limit of the check to make it pass.

Build order: tokens and fonts, shell, buttons and fields, table, then `health`, `harness-overview`, `harness-packs`, `harness-mcp`, `harness-roles`, `sprint`, `review`, `session`, `spec`, `new-workspace`. The first ones are lists, so they prove the shell and the table before the harder screens.

With shadcn/ui: set the radius to 0, remove every shadow, and map its variables to these tokens. Do not keep its default heights.

## Rules of the look

- Flat. No shadows, no gradients, no rounded corners. Lines of 1 px separate things.
- `signal` (yellow) means one thing: a person must decide. Never use it for warnings or decoration.
- `good` (green) is only for lines that a change adds, and `bad-soft` for lines that it removes. Something that went well has the check icon in `ink`.
- `bad` (red) means failed. A warning uses the warning icon in `ink`.
- The `agreed` panel is dark in both themes. It holds only what the person agreed: the spec and its stories.
- One main button for each area. Its label says what happens: "Merge into develop", not "Confirm".
- State is never color alone. It always has an icon or a word.

## Measures

| Part | Pixels |
| --- | --- |
| Frame of the references | 1440 × 900 |
| Sidebar width | 264, with a 1 px line on the right |
| Top bar, sidebar header and foot | 56 high |
| Story panel / spec panel / decision column | 376 / 440 / 340 wide |
| Page padding | 32 top, 40 sides |
| Sidebar row / session row | 36 / 52 high |
| Table head / table row | 40 / 44 to 68 high |
| Button | 40 high, 44 beside a field, 16 side padding |
| Field | 44 high |
| Harness tab | 44 high, 28 gap, 3 px line under the current one |
| Answer | at least 68 high, 1 px `edge`; the recommended one 2 px `ink` |
| Icon | 24 grid drawn at 14, 16 or 18, stroke 2, square ends |

## Type

| Name | Size / line | Weight | Width |
| --- | --- | --- | --- |
| title | 28 / 34, spacing -0.015em | 750 | 112% |
| question in a session | 22 / 28, spacing -0.01em | 700 | 112% |
| section | 18 / 24 | 700 | 112% |
| body | 15 / 24 | 400 | 100% |
| ui | 14 / 20 | 400, 600 or 650 | 100% |
| meta | 13 / 20 | 400 | 100% |
| code | 13 / 20, IBM Plex Mono | 400 or 500 | |

## States that the screens do not show

- Hover: main button to `quiet`; button to `soft` with an `ink` border; sidebar row underlined; tab text to `ink`.
- Focus: 2 px outline in the text color, 2 px away. A field gets a 2 px `ink` border instead.
- Off: `line` background, `quiet` text, no pointer.
- Loading: gray lines (`line`) in the shape of what comes, after 200 ms, so that a fast answer shows none. A screen reader hears what loads. What runs longer says its step in words next to the busy icon, for example "Starting playwright".
- Code: a file, a change or a log longer than 480 px scrolls in its own frame. A change has green and red lines with "+", "−" and the line number.
- Sending: the pressed button shows the turning `busy` icon and a word, such as "Saving". Nobody can press it again.
- Notification: at the bottom right, 1 px `ink` border, for 7 seconds. It says what worked. What can be taken back has "Undo", for 15 seconds. An error is never a notification of its own: it stays next to the button.
- Sections: the tabs of a screen stay at its top while the rest scrolls.
- Changed form: a bar with the main button and "Discard" stays at the bottom while something is not saved.
- What ended well is folded behind one line, such as "All 6 steps are done". What failed is open.
- Empty: one sentence, and the button that ends the emptiness.
- Under 1200 px: the right panel becomes a drawer. Under 860 px: the sidebar becomes a drawer too, and rows stack.
- Running: the turning `busy` icon is next to the repo, the story and the step that runs now. The time of that step goes on each second.
- Reduced motion: the `busy` icon turns three times slower, because a still one says that nothing works, and nothing else moves. Otherwise only that icon turns, the gray lines of what loads pulse, and a notification comes in.

## Screens and routes

| Screen | Route | Reads | Writes |
| --- | --- | --- | --- |
| `session` | `/w/:ws/s/:issue` | run log, story | the story, then the run |
| `spec` | `/w/:ws/spec` | `specs/` | `specs/` |
| `sprint` | `/w/:ws/sprint/:n` | board, runs | board |
| `review` | `/w/:ws/review/:pr` | `forge-report.json` | the pull request |
| `harness-overview` | `/w/:ws/harness` | `forge.yml`, `.forge/env.lock` | files, after a diff |
| `harness-packs` | `/w/:ws/harness/packs` | `forge.yml`, `.forge/env.lock` | the same two |
| `harness-roles` | `/w/:ws/harness/roles/:role` | `.forge/prompts/` | `.forge/prompts/` |
| `harness-mcp` | `/w/:ws/harness/mcp` | `forge.yml`, `.forge/env.lock` | the same two, and the keychain |
| `health` | `/w/:ws/health` | `forge doctor --json` | nothing until a fix is accepted |
| `new-workspace` | `/new` | the folder | nothing until the diff is accepted |

## The harness

The harness is everything an agent gets before it starts: instructions, rules, roles, skills, MCP servers and hooks. It is declared once in the repo and has two readers that never mix:

- **You, in Claude Code or Codex.** You read the committed files that `forge env sync` writes.
- **A run of Forge.** The runner builds a pack for one role from the base commit and ignores the agent files in the checkout.

### Packs (proposal, not in the architecture document yet)

A pack is a versioned folder that brings parts of the harness together, so that a team does not configure each repo by hand.

```yaml
# forge.yml
harness:
  packs:
    - gh:forge/packs#core
    - gh:forge/packs#web-app     # brings evidence
    - gh:forge/packs#postgres
```

```text
packs/web-app/
  pack.yml        # name, needs: [evidence]
  skills/<name>/SKILL.md
  mcp.yml
  rules.md
```

1. **Order.** A pack that another pack needs comes first, then the packs in the order of the list, then the project. The later one wins.
2. **Conflict.** Two packs that define the same name with other content stop the sync. Forge asks and never merges silently.
3. **Lock.** `.forge/env.lock` keeps the commit and a content hash of each pack.
4. **Update.** Always a diff, then a pull request. Never automatic.
5. **Remove.** A pack that another pack brought has no remove button. Remove the one that brought it.
6. **Trust.** A pack cannot give a server access to CI or to secrets. Only `forge.yml` of the project can.
7. **Protected.** An agent never changes the harness it runs in. A pull request that touches these files goes to a person.

### Who gets what

| Part | You | Refiner | Implementer | Reviewer |
| --- | --- | --- | --- | --- |
| Instructions, `AGENTS.md` | yes | yes | yes | yes |
| Rules | all | all | all | all |
| Skills | all | by role | by role | by role |
| MCP servers | `scope: local` | by role | by role | only servers that cannot change anything |
| Hooks of Forge | no | yes | yes | yes |

The numbers in the screens (tokens, prices, tools) are sample data.
