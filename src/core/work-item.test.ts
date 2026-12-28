import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseWorkItem, WorkItemError, workItemSchema } from "./work-item.js";

const root = join(import.meta.dirname, "../..");
const baseSha = "0123456789abcdef0123456789abcdef01234567";

const parse = (body: string | null, title = "A title") =>
  parseWorkItem({ issue: 5, title, body, baseSha });
const criteriaOf = (section: string) => parse(`## Acceptance criteria\n\n${section}`).criteria;

function errorFor(body: string | null, title?: string): string {
  try {
    parse(body, title);
  } catch (error) {
    expect(error).toBeInstanceOf(WorkItemError);
    return (error as WorkItemError).message;
  }
  throw new Error("expected parseWorkItem to fail");
}

describe("the story template", () => {
  it("AC1 gives the title, the story and every criterion with its id", () => {
    const body = readFileSync(join(root, "examples/demo-app/stories/new-test.md"), "utf8");
    const item = parse(body, " Discount on a large cart ");
    expect(item).toEqual({
      issue: 5,
      title: "Discount on a large cart",
      story:
        "As a customer, I want a discount on a large cart, so that I have a reason to buy more.",
      criteria: [
        {
          id: "AC1",
          text: "Given a cart of €20.00 or more, when the total is calculated, then it is 10% lower: 8 breads cost €18.00.",
        },
        {
          id: "AC2",
          text: "Given a cart below €20.00, when the total is calculated, then it does not change: 39 apples cost €19.50.",
        },
        {
          id: "AC3",
          text: 'Given 8 breads in the cart, when I look at the demo shop, then the page shows "Discount: €2.00".',
        },
      ],
      readFirst:
        "- `examples/demo-app/cart.ts`\n- `examples/demo-app/cart.spec.ts`\n- `examples/demo-app/page.spec.ts`",
      outOfScope: "- Discount codes\n- Changes outside `examples/demo-app/`",
      baseSha,
    });
    expect(workItemSchema.parse(JSON.parse(JSON.stringify(item)))).toEqual(item);
  });

  it("AC1 reads the headings of the template file, also with Windows line ends", () => {
    const template = readFileSync(join(root, ".github/ISSUE_TEMPLATE/story.md"), "utf8");
    const item = parse(template.replace(/^---[\s\S]*?---\n/, "").replaceAll("\n", "\r\n"));
    expect(item.story).toBe("As a …, I want …, so that …");
    expect(item.criteria).toEqual([
      { id: "AC1", text: "Given …, when …, then …" },
      { id: "AC2", text: "Given …, when …, then …" },
    ]);
  });

  it("AC1 keeps ids as written, with gaps, bold or lower case", () => {
    expect(criteriaOf("- **AC2:** two\n- **AC4**: four\n- [ ] ac7: seven")).toEqual([
      { id: "AC2", text: "two" },
      { id: "AC4", text: "four" },
      { id: "AC7", text: "seven" },
    ]);
  });

  it("AC1 keeps the wrapped lines and nested points of a criterion together", () => {
    expect(criteriaOf("- AC1: one\n  wrapped\n  - nested\n\n- AC2: two")).toEqual([
      { id: "AC1", text: "one wrapped - nested" },
      { id: "AC2", text: "two" },
    ]);
  });

  it("AC1 does not take a heading inside a code block for a section", () => {
    const code = "```md\n## Acceptance criteria\n- wrong\n```";
    const item = parse(`## Story\n\n${code}\n\n## Acceptance criteria\n\n- right`);
    expect(item.story).toBe(code);
    expect(item.criteria).toEqual([{ id: "AC1", text: "right" }]);
  });

  it("AC1 uses the text above the first heading when there is no story section", () => {
    expect(parse("Show the total.\n\n### Acceptance Criteria:\n- one").story).toBe(
      "Show the total.",
    );
  });

  it("AC1 rejects an id that is used twice", () => {
    expect(errorFor("## Acceptance criteria\n- AC1: one\n- AC1: two")).toContain(
      "AC1 is used more than once",
    );
  });
});

describe("Read first and Out of scope", () => {
  const criteria = "## Acceptance criteria\n- one\n";

  it("AC1 reads both sections of the template file, also with Windows line ends", () => {
    const template = readFileSync(join(root, ".github/ISSUE_TEMPLATE/story.md"), "utf8");
    expect(parse(template.replaceAll("\n", "\r\n"))).toMatchObject({
      readFirst: '- File or document section that matters, or "nothing"',
      outOfScope: "- What not to do here",
    });
  });

  it.each([
    ["both sections", "", "", ""],
    ["Read first", "## Out of scope\n- b", "", "- b"],
    ["Out of scope", "## Read first\n- a", "- a", ""],
    ["the text of both", "## Read first\n\n## Out of scope\n", "", ""],
  ])("AC2 accepts an issue without %s", (_name, sections, readFirst, outOfScope) => {
    expect(parse(criteria + sections)).toMatchObject({ readFirst, outOfScope });
  });

  it("AC3 removes HTML comments and zero-width characters", () => {
    const body = `${criteria}## Read\u200b first\n- a\u200b.ts<!-- x\n- y -->\n## Out of <!-- z -->scope\n- b\ufeff<!-- c -->`;
    expect(parse(body)).toMatchObject({ readFirst: "- a.ts", outOfScope: "- b" });
  });
});

describe("the MVP document", () => {
  it("AC4 lists the same work item fields as the schema", () => {
    const mvp = readFileSync(join(root, "docs/MVP.md"), "utf8");
    const type = /^type WorkItem = \{\n([\s\S]*?)^\};/m.exec(mvp)?.[1] ?? "";
    const fields = [...type.matchAll(/^ {2}(\w+)\??:/gm)].map(([, name]) => name);
    expect(fields).toEqual(Object.keys(workItemSchema.shape));
    expect(fields).toEqual(expect.arrayContaining(["readFirst", "outOfScope"]));
  });
});

describe("criteria without ids", () => {
  it.each([
    ["bullets", "- one\n* two\n+ three"],
    ["numbers", "1. one\n2. two\n3) three"],
    ["checkboxes", "- [ ] one\n- [x] two\n- [ ] three"],
    ["paragraphs", "one\n\ntwo\n\nthree"],
    ["groups", "### Happy path\n- one\n- two\n### Errors\n- three"],
  ])("AC2 numbers %s in order", (_name, section) => {
    expect(criteriaOf(section)).toEqual([
      { id: "AC1", text: "one" },
      { id: "AC2", text: "two" },
      { id: "AC3", text: "three" },
    ]);
  });

  it("AC2 gives free numbers when only some criteria have an id", () => {
    const ids = criteriaOf("- one\n- AC1: two\n- three").map(({ id }) => id);
    expect(ids).toEqual(["AC2", "AC1", "AC3"]);
  });
});

describe("criteria as headings", () => {
  it("AC1 of #50 reads each heading with an id, and the text under it, as one criterion", () => {
    const section =
      "### AC1: Empty cart\n\nGiven an empty cart,\nwhen I open it:\n\n- it says so\n- it has a link\n\n### **AC2** ###\nTwo\n#### AC3 - Three\n### Notes\n- AC4: four";
    expect(criteriaOf(section)).toEqual([
      {
        id: "AC1",
        text: "Empty cart Given an empty cart, when I open it: - it says so - it has a link",
      },
      { id: "AC2", text: "Two" },
      { id: "AC3", text: "Three" },
      { id: "AC4", text: "four" },
    ]);
  });

  it("AC1 of #50 does not lose a criterion with its own id under such a heading", () => {
    expect(criteriaOf("### AC1: one\n- AC2: two\n- AC3: three")).toEqual([
      { id: "AC1", text: "one" },
      { id: "AC2", text: "two" },
      { id: "AC3", text: "three" },
    ]);
  });
});

describe("no criteria", () => {
  it.each([
    ["no body", null],
    ["no section", "## Story\n\nAs a user"],
    ["an empty section", "## Acceptance criteria\n\n## Out of scope\n\n- this"],
    ["only empty items", "## Acceptance criteria\n\n- \n- AC2:\n"],
    ["only a hidden comment", "## Acceptance criteria\n\n<!-- - AC1: hidden -->"],
  ])("AC3 explains how to add one for %s", (_name, body) => {
    const message = errorFor(body);
    expect(message).toContain("no acceptance criteria");
    expect(message).toContain("## Acceptance criteria\n\n- AC1: Given");
  });
});

describe("hidden text", () => {
  it("AC4 removes HTML comments from the title, the story and the criteria", () => {
    const item = parse(
      "## Story\nBuy<!-- a\n## b --> more\n## Acceptance criteria\n- one<!-- c -->\n<!--\n- d\n-->\n- two<!---->",
      "Cart<!-- e -->",
    );
    expect(item).toMatchObject({ title: "Cart", story: "Buy more" });
    expect(item.criteria.map(({ text }) => text)).toEqual(["one", "two"]);
  });

  it.each([
    ["zero-width space", 0x200b],
    ["zero-width joiner", 0x200d],
    ["byte order mark", 0xfeff],
    ["word joiner", 0x2060],
    ["right-to-left override", 0x202e],
    ["tag letter", 0xe0061],
    ["variation selector", 0xe0100],
  ])("AC4 removes a %s", (_name, code) => {
    const hidden = String.fromCodePoint(code);
    const item = parse(
      `## Sto${hidden}ry\nBuy${hidden}\n## Acceptance criteria\n- A${hidden}C3: o${hidden}ne`,
      `Ca${hidden}rt`,
    );
    expect(item).toMatchObject({
      title: "Cart",
      story: "Buy",
      criteria: [{ id: "AC3", text: "one" }],
    });
  });

  it.each([
    ["split by a zero-width character", "<!\u200b-- x -->"],
    ["put together by removing another one", "<!<!-- a -->-- x -->"],
  ])("AC4 removes a comment %s", (_name, comment) => {
    expect(criteriaOf(`- one${comment}`)).toEqual([{ id: "AC1", text: "one" }]);
  });

  it("AC4 keeps the visible text after an empty comment", () => {
    expect(criteriaOf("- one<!--> two <!-- x -->")).toEqual([{ id: "AC1", text: "one two" }]);
  });

  it("AC4 rejects a comment that is never closed", () => {
    expect(errorFor("## Acceptance criteria\n- one\n<!-- x\n- two")).toContain("never closed");
  });

  it("AC4 rejects a title with nothing visible in it", () => {
    expect(errorFor("## Acceptance criteria\n- one", "\u200b")).toContain("title is empty");
  });
});

describe("Markdown that GitHub does not show", () => {
  it.each([
    ["a comment", "[//]: # (secret)"],
    ["other quotes", "[a b]: <#> 'secret'\n[c]: http://x \"secret\""],
    ["several lines", "[//]: # (secret\nsecret)"],
    ["an address on the next line", "[x]:\n  /secret\n  'secret'"],
    ["a list and a quote", "- [//]: # (secret)\n> [//]: # (secret\n> secret)"],
    ["marks with a backslash", "[a\\]b]: # (secret \\) secret)"],
    ["Windows line ends", "[//]: # (secret)\r\n[//]: # (secret)"],
  ])("AC2 of #50 removes %s", (_name, hidden) => {
    const item = parse(
      `Before\n\n${hidden}\n\nAfter\n\n## Acceptance criteria\n\n- one\n\n${hidden}`,
    );
    expect(JSON.stringify(item)).not.toContain("secret");
    expect(item.story).toMatch(/^Before[\s\->]*After$/);
    expect(item.criteria.map(({ id }) => id)).toEqual(["AC1"]);
  });

  it("AC2 of #50 keeps text that only looks like it", () => {
    const text =
      "[Note]: this is important\n\n[ ] open\n\nsee [docs](http://x) and [a][b]\n\n[x]: # (not\n\nclosed)";
    expect(parse(`${text}\n\n## Acceptance criteria\n- one`).story).toBe(text);
  });

  it.each([
    "<span hidden>x</span>",
    "<div class='a'\nHIDDEN=''>x</div>",
    "<video>x</video>",
    "a <?php x ?> b",
    "a <!X x> b",
    "a <![CDATA[x]]> b",
    "[^1]: x",
    "> - [^note]: x",
  ])("AC3 of #50 refuses %j with a clear reason", (html) => {
    expect(errorFor(`${html}\n\n## Acceptance criteria\n- one`)).toMatch(/GitHub can hide/);
  });

  it("AC3 of #50 accepts HTML that GitHub shows", () => {
    const text =
      "<details><summary>More</summary>a <b>b</b></details> Map<string> a < b <!-- c -->";
    expect(parse(`${text}\n\n## Acceptance criteria\n- one`).story).toContain("Map<string>");
  });
});

describe("crafted text of the largest size GitHub accepts", () => {
  const SIZE = 65_536;
  const start = "## Acceptance criteria\n- a";
  const fill = (part: string, size = SIZE) => part.repeat(Math.floor(size / part.length));
  const third = SIZE / 3;

  // Each of these takes well under 100 ms; the slow versions took seconds to minutes.
  it.each([
    [
      "comments that keep joining",
      `${start}${fill("<!", third / 4)}<!-- -->${fill("-- -->", (third * 3) / 4)}${fill("<!--", third)}`,
    ],
    ["comments that are never closed", `${start}${fill("<!--")}`],
    ["a long heading", `# ${fill("#")}x\n${start}`],
    ["a heading with many spaces", `# a${fill(" ")}x\n${start}`],
    ["a list item with a line separator", `${start}\n- ${fill(" ")}x\u2028y`],
    ["many blank lines", `## Acceptance criteria\na${fill("\n ")}x`],
    ["many list items", `${start}${fill("\n- b")}`],
    [
      "definitions that never end",
      `${fill('[a]: b "\n', third)}${fill("[a]: b (\n", third)}\n${start}`,
    ],
    ["one label that never ends", `[${fill("a\n")}\n${start}`],
    ["many labels that never end", `${fill("[a\n")}\n${start}`],
    ["an address that never comes", `${fill("[a]:\n>")}\n${start}`],
    ["spaces after a label", `[a]:${fill(" ")}\n${start}`],
    ["marks of lists before nothing", `${fill("- ")}\n${fill("> ", 100)}\n${start}`],
    ["elements that never end", `${fill("<a ")}\n${start}`],
    ["backslashes in a title", `[a]: b "${fill("\\")}\n${start}`],
    ["headings with ids", `${start}${fill("\n### AC1: a")}`],
    ["a long id", `${start}\n- AC${fill("1")}x`],
  ])("AC4 parses %s in linear time", (_name, body) => {
    const before = performance.now();
    try {
      parse(body);
    } catch (error) {
      expect(error).toBeInstanceOf(WorkItemError);
    }
    expect(performance.now() - before).toBeLessThan(1_000);
  });

  it("AC4 removes comments nested to the full size", () => {
    const depth = Math.floor((SIZE - 100) / 8);
    const nested = `${"<!".repeat(depth)}<!-- x -->${"-- -->".repeat(depth)}`;
    expect(criteriaOf(`- one${nested}`)).toEqual([{ id: "AC1", text: "one" }]);
  });
});
