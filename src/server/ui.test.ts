import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerType } from "@hono/node-server";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openers } from "./open.js";
import { startUi } from "./ui.js";

let folder: string;
let servers: ServerType[];

beforeEach(() => {
  servers = [];
  folder = mkdtempSync(join(tmpdir(), "forge-ui-"));
  mkdirSync(join(folder, "assets"));
  writeFileSync(join(folder, "index.html"), "<p>page</p>");
  writeFileSync(join(folder, "assets/a.js"), "1;");
});
afterEach(() => {
  for (const server of servers) server.close();
  rmSync(folder, { recursive: true, force: true });
});

async function start(port = 0, opens = true) {
  const lines: string[] = [];
  const opened: string[] = [];
  const open = async (url: string) => {
    opened.push(url);
    return opens;
  };
  const server = await startUi({ args: [], log: (line) => lines.push(line), folder, port, open });
  if (!server) throw new Error(lines.join("\n"));
  servers.push(server);
  const address = server.address() as AddressInfo;
  return { address, log: lines.join("\n"), url: opened[0] ?? "" };
}

/** `fetch` does not let a test choose the host. */
const request = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number | undefined; body: string; headers: object }>((resolve, reject) => {
    get(url, { headers, agent: false }, (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () =>
        resolve({ status: response.statusCode, body, headers: response.headers }),
      );
    }).on("error", reject);
  });

it("AC1 listens on 127.0.0.1 only, and prints and opens the address", async () => {
  const { address, log, url } = await start();
  expect(address.address).toBe("127.0.0.1");
  expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${address.port}/[\\w-]{43}/$`));
  expect(log).toContain(url);
  expect(await request(url)).toMatchObject({
    status: 200,
    body: "<p>page</p>",
    headers: {
      "content-security-policy": expect.stringContaining("default-src 'none'"),
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
    },
  });
  expect(await request(`${url}assets/a.js`)).toMatchObject({ status: 200, body: "1;" });
});

it("AC1 says it when no browser can be started, and goes on", async () => {
  const { log, url } = await start(0, false);
  expect(log).toContain("Open the address yourself");
  expect((await request(url)).status).toBe(200);
});

it("AC1 opens the browser of Windows from WSL2", () => {
  const programs = (environment: NodeJS.ProcessEnv) =>
    openers({ platform: "linux", environment }).map(([program]) => program);
  expect(programs({ WSL_DISTRO_NAME: "Ubuntu" })[0]).toBe("rundll32.exe");
  expect(programs({})).toEqual(["xdg-open"]);
});

it("AC2 refuses another host, another origin, and a request without the token", async () => {
  const { url, address } = await start();
  const { url: other } = await start();
  const own = `127.0.0.1:${address.port}`;
  const token = new URL(url).pathname;
  const bad: [string, Record<string, string>][] = [
    [url, { host: `evil.test:${address.port}` }],
    [url, { host: "127.0.0.1" }],
    [url, { host: `127.0.0.1:${address.port + 1}` }],
    [url, { origin: "http://evil.test" }],
    [url, { origin: "null" }],
    [url, { origin: `https://${own}` }],
    [`http://${own}/`, {}],
    [`http://${own}/assets/a.js`, {}],
    [`http://${own}${new URL(other).pathname}`, {}],
    [`http://${own}/x${token}`, {}],
    [`http://${own}/?token=${token}`, {}],
  ];
  for (const [address, headers] of bad) {
    const { status, body } = await request(address, headers);
    expect([address, headers, status]).toEqual([address, headers, 403]);
    expect(body).not.toContain("page</p>");
    expect(body).not.toContain(token.replaceAll("/", ""));
  }
  expect((await request(url, { origin: `http://${own}` })).status).toBe(200);
  const local = url.replace("127.0.0.1", "localhost");
  expect((await request(url, { host: new URL(local).host })).status).toBe(200);
});

it("AC2 gives no file from outside the page", async () => {
  const { url } = await start();
  for (const path of ["../ui.ts", "%2e%2e/ui.ts", "..%2fui.ts", "assets", "toString"])
    expect((await request(url + path)).status).not.toBe(200);
});

it("AC4 takes a free port when its own is in use", async () => {
  const { address } = await start();
  const second = await start(address.port);
  expect(second.address.port).not.toBe(address.port);
  expect((await request(second.url)).status).toBe(200);
});

it("says what to do when the page is not built or an option is unknown", async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  expect(await startUi({ args: [], log, folder: join(folder, "assets") })).toBeUndefined();
  expect(await startUi({ args: ["--public"], log, folder })).toBeUndefined();
  expect(lines).toEqual([
    expect.stringContaining('run "pnpm build"'),
    expect.stringContaining('takes no options, but got "--public"'),
  ]);
});
