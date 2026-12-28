import { useEffect, useRef, useState } from "react";
import type { AgentFile, AgentFiles } from "../../../../src/agent/folder.js";
import type { RepoFile } from "../../../../src/github/files.js";
import { useLoad } from "../api.js";
import { Icon } from "../components/icon.js";
import { Code, Loading, Problem } from "../components/parts.js";
import { Content } from "./source.js";

/** What the agent wrote until now, next to its terminal. */
export function WrittenFiles({ place, written }: { place: string; written: AgentFiles }) {
  if (written.files.length === 0) return null;
  return (
    <section aria-label="Files of the agent">
      <h3 className="mb-1.5 text-[15px] font-[650]">Files of the agent</h3>
      <ul className="border-t border-ink">
        {written.files.map((file) => (
          <WrittenFile key={file.path} place={place} file={file} />
        ))}
      </ul>
      {written.cut && <p className="mt-2 text-quiet">Not all files of the folder are shown.</p>}
    </section>
  );
}

function WrittenFile({ place, file: { path, changed } }: { place: string; file: AgentFile }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-9 w-full items-center gap-2 text-left hover:underline"
      >
        <Icon name={open ? "down" : "right"} size={16} />
        <span className="min-w-0 wrap-anywhere">
          <Code>{path}</Code>
        </span>
      </button>
      {open && <Written place={place} path={path} changed={changed} />}
    </li>
  );
}

function Written({ place, path, changed }: { place: string; path: string; changed: number }) {
  const { data, error, reload } = useLoad<RepoFile>(
    `plans/${place}/agent/file?path=${encodeURIComponent(path)}`,
  );
  // The old text stays until the new one is there.
  const shown = useRef(changed);
  useEffect(() => {
    if (shown.current === changed) return;
    shown.current = changed;
    reload();
  }, [changed, reload]);
  if (error) return <Problem text={error} retry={reload} />;
  if (!data)
    return (
      <Loading shape="code" count={6}>
        Reading the file
      </Loading>
    );
  return (
    <div className="pb-3">
      <Content file={data} path={path} className="max-h-[448px]" />
    </div>
  );
}
