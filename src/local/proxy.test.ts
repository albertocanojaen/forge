import { existsSync } from "node:fs";
import { request } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { expect, it } from "vitest";
import { isPublic, type ProxyOptions, startProxy } from "./proxy.js";

/** Asks the proxy for a connection, and gives its status and what the service says. */
async function ask(options: ProxyOptions, path: string, method = "CONNECT") {
  const proxy = await startProxy(options);
  try {
    return await new Promise<{ status?: number | undefined; said: string; denied: string[] }>(
      (resolve, reject) => {
        const { socket, denied } = proxy;
        const call = request({ socketPath: socket, method, path });
        call.on("response", ({ statusCode }) => resolve({ status: statusCode, said: "", denied }));
        call.on("connect", ({ statusCode }, connection) => {
          // Nothing comes with the answer, because this service speaks only after "ping".
          if (statusCode !== 200) return resolve({ status: statusCode, said: "", denied });
          connection.on("data", (chunk) =>
            resolve({ status: statusCode, said: String(chunk), denied }),
          );
          connection.write("ping");
        });
        call.on("error", reject);
        call.end();
      },
    );
  } finally {
    proxy.close();
    expect(existsSync(proxy.socket)).toBe(false);
  }
}

it("AC2 of #224 opens only the endpoint that a person allowed", async () => {
  const service = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (chunk) => socket.write(`echo ${chunk}`));
  });
  await new Promise<void>((ready) => service.listen(0, "127.0.0.1", ready));
  const { port } = service.address() as AddressInfo;
  const options: ProxyOptions = {
    endpoints: [{ host: "model.test", port }],
    resolve: async () => ["127.0.0.1"],
    allowsAddress: () => true,
  };
  try {
    expect(await ask(options, `model.test:${port}`)).toEqual({
      ...{ status: 200, said: "echo ping", denied: [] },
    });
    for (const other of [
      ...["example.com:443", "model.test:22", `127.0.0.1:${port}`, "169.254.169.254:80"],
      ...["metadata.google.internal:80", `model.test.evil.com:${port}`, `localhost:${port}`],
    ]) {
      expect(await ask(options, other)).toEqual({ status: 403, said: "", denied: [other] });
    }
    // A normal request through the proxy, without TLS.
    expect((await ask(options, `http://model.test:${port}/`, "GET")).status).toBe(403);
  } finally {
    service.close();
  }
});

it("gives everything that the service said before it closed", async () => {
  const text = "x".repeat(3_000_000);
  const service = createServer((socket) => socket.on("error", () => {}).end(text));
  await new Promise<void>((ready) => service.listen(0, "127.0.0.1", ready));
  const { port } = service.address() as AddressInfo;
  const proxy = await startProxy({
    ...{ endpoints: [{ host: "model.test", port }], resolve: async () => ["127.0.0.1"] },
    allowsAddress: () => true,
  });
  try {
    const length = await new Promise<number>((resolve, reject) => {
      const path = `model.test:${port}`;
      const call = request({ socketPath: proxy.socket, method: "CONNECT", path });
      call.on("connect", (_response, connection, head) => {
        let read = head.length;
        // A slow reader, so that the end comes long before the last bytes.
        connection.on("data", (chunk) => {
          read += chunk.length;
          connection.pause();
          setTimeout(() => connection.resume(), 1);
        });
        connection.on("close", () => resolve(read));
      });
      call.on("error", reject).end();
    });
    expect(length).toBe(text.length);
  } finally {
    proxy.close();
    service.close();
  }
}, 20_000);

it("AC2 of #224 refuses the right name when it points to a private address", async () => {
  const endpoints = [{ host: "api.anthropic.com", port: 443 }];
  for (const addresses of [["127.0.0.1"], ["169.254.169.254"], ["1.1.1.1", "10.0.0.1"], []]) {
    const { status, denied } = await ask(
      { endpoints, resolve: async () => addresses },
      "api.anthropic.com:443",
    );
    expect([status, denied]).toEqual([
      403,
      [`api.anthropic.com at ${addresses[0] ?? "no address"}`],
    ]);
  }
  const failed = await ask(
    { endpoints, resolve: () => Promise.reject(new Error("x")) },
    "api.anthropic.com:443",
  );
  expect(failed.status).toBe(502);
});

it("AC2 of #224 knows which addresses are on the internet", () => {
  const privates = [
    ...["0.0.0.0", "10.1.2.3", "100.100.100.200", "127.0.0.53", "169.254.169.254", "172.31.0.1"],
    ...["192.168.1.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00:ec2::254"],
    ...["::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "x", ""],
  ];
  expect(privates.filter(isPublic)).toEqual([]);
  const others = ["1.1.1.1", "172.32.0.1", "160.79.104.10", "2607:6bc0::10"];
  expect(others.filter(isPublic)).toEqual(others);
});
