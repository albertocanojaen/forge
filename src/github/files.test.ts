import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { readFile, readTree } from "./files.js";
import { fakeRepo } from "./repo.fake.js";

const { send } = fakeRepo(
  {
    "src/a b#.ts": "const a = 1;\n",
    "logo.svg": "<svg/>",
    "x.bin": "a\0b",
    "README.md": "# Shop\n",
  },
  {
    "contents/big.csv": { type: "file", encoding: "none", content: "" },
    "contents/latin.txt": { type: "file", encoding: "base64", content: "6Q==" },
    "contents/src": [{ type: "file" }],
  },
);
const asked: string[] = [];
const api = createApi({
  token: async () => "t",
  fetch: (address, init) => {
    asked.push(String(address));
    return send(address, init);
  },
});

it("AC1 of #135 lists all files of the default branch", async () => {
  expect(await readTree(api, "o/shop")).toEqual({
    branch: "main",
    files: ["src/a b#.ts", "logo.svg", "x.bin", "README.md"],
    cut: false,
  });
});

it("AC3 and AC4 of #135 give text, a picture, or why there is none", async () => {
  const kind = async (path: string) => (await readFile(api, "o/shop", path)).kind;
  expect(await readFile(api, "o/shop", "src/a b#.ts")).toEqual({
    kind: "text",
    text: "const a = 1;\n",
  });
  expect(await readFile(api, "o/shop", "logo.svg")).toEqual({
    kind: "image",
    url: "data:image/svg+xml;base64,PHN2Zy8+",
  });
  expect(await kind("x.bin")).toBe("binary");
  expect(await kind("latin.txt")).toBe("binary");
  expect(await kind("big.csv")).toBe("large");
  await expect(kind("gone.ts")).rejects.toThrow("There is no file gone.ts");
  await expect(kind("src")).rejects.toThrow("There is no file src");
});

it.each(["../../user", "a/../../b", "./a", "/a", "a//b", ""])(
  "AC5 of #135 refuses the path %j and asks GitHub nothing",
  async (path) => {
    asked.length = 0;
    await expect(readFile(api, "o/shop", path)).rejects.toThrow("not the path of a file");
    expect(asked).toEqual([]);
  },
);
