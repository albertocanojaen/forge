import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { addressOf, call, messageOf } from "../api.js";
import { Problem } from "../components/parts.js";

/** Until the page knows how much room there is. */
export const SIZE = { cols: 80, rows: 24 };

type Props = {
  place: string;
  /** This page started the agent, so nobody has answered what it asks the terminal. */
  fresh: boolean;
  onEnd: () => void;
};

/** The terminal of an agent. */
export function Screen({ place, fresh, onEnd }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    if (!box.current) return;
    const stop = new AbortController();
    const terminal = new Terminal({
      ...SIZE,
      fontFamily: '"IBM Plex Mono", monospace',
      fontSize: 13,
      scrollback: 5_000,
      screenReaderMode: true,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(box.current);

    // One request at a time, so the keys arrive in the order of the person.
    let keys = "";
    let sending = false;
    const send = async () => {
      if (sending) return;
      sending = true;
      while (keys) {
        const data = keys;
        keys = "";
        try {
          await call(`plans/${place}/agent/keys`, "POST", { data });
        } catch (error) {
          if (!stop.signal.aborted) setProblem(messageOf(error));
        }
      }
      sending = false;
    };
    const resize = ({ cols, rows }: { cols: number; rows: number }) =>
      // It fails only after the agent ended, and then the size does not matter.
      call(`plans/${place}/agent/size`, "POST", { cols, rows }).catch(() => {});

    const read = async () => {
      const response = await fetch(addressOf(`plans/${place}/agent/output`), {
        signal: stop.signal,
      });
      const reader = response.body?.getReader();
      if (!response.ok || !reader) throw new Error("Forge cannot show the terminal. Reload.");
      const listen = () =>
        terminal.onData((data) => {
          keys += data;
          send();
        });
      if (fresh) listen();
      const first = await reader.read();
      const { value } = first;
      if (value) await new Promise<void>((done) => terminal.write(value, done));
      if (stop.signal.aborted) return;
      // An earlier terminal answered what is in the old output. The agent must not get it twice.
      if (!fresh) listen();
      terminal.onResize(resize);
      fit.fit();
      resize(terminal);
      terminal.focus();
      for (let part = first; !part.done; ) {
        part = await reader.read();
        if (part.value) terminal.write(part.value);
      }
      terminal.options.disableStdin = true;
      onEnd();
    };
    read().catch((error) => {
      if (!stop.signal.aborted) setProblem(messageOf(error));
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(box.current);
    return () => {
      stop.abort();
      observer.disconnect();
      terminal.dispose();
    };
  }, [place, fresh, onEnd]);
  return (
    <>
      <div ref={box} className="h-[420px] overflow-hidden bg-[#000] p-3" />
      {problem && <Problem text={problem} />}
    </>
  );
}
