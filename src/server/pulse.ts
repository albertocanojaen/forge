import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { isPublic } from "../local/proxy.js";

export type Pulse =
  | { state: "answers" }
  /** `since` is the first time that Forge saw it, so it can be longer. */
  | { state: "silent"; since: string; why: string }
  /** Forge does not ask it, or it has no address. */
  | { state: "unknown" };

const TIMEOUT_MS = 8_000;
/** A page that several people have open asks the app only once in this time. */
const FRESH_MS = 20_000;

type Options = {
  now?: () => number;
  resolve?: (host: string) => Promise<string[]>;
  /** The status of the answer. It goes to one of `addresses`, which Forge looked at. */
  ask?: (url: URL, address: string) => Promise<number>;
};

/**
 * Asks an app if it is there. The address comes from a workflow, so somebody else can choose it:
 * Forge asks only public addresses, follows nothing, and keeps only the status.
 */
export function createPulse({
  now = Date.now,
  resolve = async (host) => (await lookup(host, { all: true })).map(({ address }) => address),
  ask = askOnce,
}: Options = {}): (address: string) => Promise<Pulse> {
  const silent = new Map<string, string>();
  const last = new Map<string, { at: number; answer: Promise<Pulse> }>();

  async function look(address: string): Promise<Pulse> {
    const url = new URL(address);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let why: string;
    try {
      const all = isIP(host) ? [host] : await resolve(host);
      const [first] = all;
      if (url.protocol !== "https:" || (first && !all.every(isPublic))) return { state: "unknown" };
      if (!first) throw new Error("No address");
      const status = await ask(url, first);
      if (status < 500) {
        silent.delete(address);
        return { state: "answers" };
      }
      why = `It answered ${status}.`;
    } catch {
      why = "Nothing answered.";
    }
    const since = silent.get(address) ?? new Date(now()).toISOString();
    silent.set(address, since);
    return { state: "silent", since, why };
  }

  return (address) => {
    const old = last.get(address);
    if (old && now() - old.at < FRESH_MS) return old.answer;
    const answer = look(address);
    last.set(address, { at: now(), answer });
    return answer;
  };
}

/** To exactly this address, so the name cannot point somewhere else a moment later. */
const askOnce = (url: URL, address: string): Promise<number> =>
  new Promise((done, fail) => {
    const sent = request(
      {
        ...{ host: address, servername: isIP(url.hostname) ? "" : url.hostname },
        ...{ port: url.port || 443, path: url.pathname + url.search, agent: false },
        ...{ headers: { host: url.host, "user-agent": "forge" }, timeout: TIMEOUT_MS },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (response) => {
        done(response.statusCode ?? 0);
        response.destroy();
      },
    );
    sent.on("timeout", () => sent.destroy(new Error("timeout")));
    sent.on("error", fail);
    sent.end();
  });
