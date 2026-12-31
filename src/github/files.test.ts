import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { readBranches, readFile, readTree } from "./files.js";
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

it("AC1 AC3 of #405 lists all branches, the default one first", async () => {
  const pages = [
    { nodes: [{ name: "a/b" }, { name: "main" }], next: "p2" },
    { nodes: [{ name: "zoo" }], next: null },
  ];
  const seen: unknown[] = [];
  const many = (last: string | null) =>
    createApi({
      token: async () => "t",
      fetch: async (_, init) => {
        const { variables } = JSON.parse(String(init?.body));
        seen.push(variables.after);
        const { nodes = [], next = last } = pages[seen.length - 1] ?? {};
        const pageInfo = { hasNextPage: next !== null, endCursor: next };
        const refs = { nodes, pageInfo };
        return Response.json({
          data: { repository: { defaultBranchRef: { name: "main" }, refs } },
        });
      },
    });
  expect(await readBranches(many(null), "o/shop")).toEqual({
    branches: ["main", "a/b", "zoo"],
    cut: false,
  });
  expect(seen).toEqual([null, "p2"]);
  seen.push(...Array(8).fill("before"));
  expect(await readBranches(many("more"), "o/shop")).toMatchObject({ cut: true });
});

it("AC2 AC4 of #405 reads another branch, and says when it is gone", async () => {
  asked.length = 0;
  expect((await readTree(api, "o/shop", "staging")).branch).toBe("staging");
  await readFile(api, "o/shop", "README.md", "fix/a&b");
  expect(asked.at(-1)).toMatch(/README\.md\?ref=refs%2Fheads%2Ffix%2Fa%26b$/);
  await expect(readTree(api, "o/shop", "old")).rejects.toThrow("The branch old is not in o/shop");
  await expect(readFile(api, "o/shop", "gone.ts", "staging")).rejects.toThrow(
    "There is no file gone.ts on the branch staging",
  );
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
