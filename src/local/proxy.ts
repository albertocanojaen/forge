import { lookup } from "node:dns/promises";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExplainedError } from "../core/failure.js";

export type Endpoint = { host: string; port: number };
/** Where packages come from. Nothing else can be reached while they are installed. */
export const PACKAGE_ENDPOINTS: Endpoint[] = [
  { host: "registry.npmjs.org", port: 443 },
  { host: "registry.yarnpkg.com", port: 443 },
];
/** The only place that a local run of Claude Code can reach. */
export const CLAUDE_ENDPOINT: Endpoint = { host: "api.anthropic.com", port: 443 };

const inside = new BlockList();
for (const [net, bits] of [
  ...([
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
  ] as const),
  ...([
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
  ] as const),
  ...([
    ["198.18.0.0", 15],
    ["224.0.0.0", 3],
  ] as const),
]) {
  inside.addSubnet(net, bits, "ipv4");
}
/** Only these are public. With them, no other kind has to be named. */
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const notV6 = new BlockList();
// These hold an IPv4 address, which could be a private one.
notV6.addSubnet("2002::", 16, "ipv6");
notV6.addSubnet("2001::", 32, "ipv6");

/** If an address is on the internet, and not in this computer, its network or a cloud. */
export function isPublic(address: string): boolean {
  if (isIP(address) === 4) return !inside.check(address, "ipv4");
  return isIP(address) === 6 && publicV6.check(address, "ipv6") && !notV6.check(address, "ipv6");
}

export type ProxyOptions = {
  endpoints: Endpoint[];
  resolve?: (host: string) => Promise<string[]>;
  /** Only for tests, whose service is on this computer. */
  allowsAddress?: (address: string) => boolean;
};
export type ModelProxy = {
  /** The socket that goes into the worker. */
  socket: string;
  /** What else the worker asked for, without what comes after the host. */
  denied: string[];
  /** How many bytes came from the services. */
  received(): number;
  close(): void;
};

/**
 * The one way out of a worker. It opens connections only to `endpoints`, by name, and looks up the
 * address itself. It cannot read them, because the worker speaks TLS with the service.
 */
export async function startProxy(options: ProxyOptions): Promise<ModelProxy> {
  const { endpoints, allowsAddress = isPublic } = options;
  const {
    resolve = async (host: string) =>
      (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address),
  } = options;
  let folder: string;
  try {
    folder = mkdtempSync(join(tmpdir(), "forge-proxy-"));
  } catch {
    throw noWay();
  }
  const socket = join(folder, "model.sock");
  const open = new Set<Socket>();
  const denied: string[] = [];
  let received = 0;
  const keep = (one: Socket) => {
    open.add(one);
    one.on("close", () => open.delete(one));
    one.on("error", () => one.destroy());
  };
  const refuse = (what: string) => {
    if (denied.length < 20) denied.push(what.replace(/[^\w.:[\] -]/g, "?").slice(0, 200));
  };

  const server = createServer((request, response) => {
    refuse(request.headers.host ?? "unknown");
    response.writeHead(403).end();
  });
  server.on("connection", keep);
  server.on("connect", async (request, client: Socket, head: Buffer) => {
    const no = (status: string) => client.end(`HTTP/1.1 ${status}\r\n\r\n`);
    const wanted = request.url?.toLowerCase();
    const endpoint = endpoints.find(({ host, port }) => wanted === `${host}:${port}`);
    if (!endpoint) {
      refuse(request.url ?? "unknown");
      return no("403 Forbidden");
    }
    let addresses: string[];
    try {
      addresses = await resolve(endpoint.host);
    } catch {
      return no("502 Bad Gateway");
    }
    // Every one, because a name that points inside even once is not what a person allowed.
    const [host] = addresses;
    if (!host || !addresses.every(allowsAddress)) {
      refuse(`${endpoint.host} at ${host ?? "no address"}`);
      return no("403 Forbidden");
    }
    const service = connect({ host, port: endpoint.port });
    keep(service);
    service.on("error", () => client.destroy());
    service.on("data", (chunk) => {
      received += chunk.length;
    });
    service.on("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      service.write(head);
      service.pipe(client).pipe(service);
    });
    // Not `destroy`, because the last bytes of the other side can still be on their way.
    client.on("close", () => service.end());
    service.on("close", () => client.end());
  });

  const close = () => {
    server.close();
    for (const one of open) one.destroy();
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    await new Promise<void>((ready, fail) => {
      server.once("error", fail);
      server.listen(socket, ready);
    });
    chmodSync(socket, 0o600);
  } catch {
    close();
    throw noWay();
  }
  return { socket, denied, received: () => received, close };
}

const noWay = () =>
  new ExplainedError(
    "Forge could not open the way out of the worker, so nothing started in it. Check that the folder for temporary files can be written, and run again.",
  );
