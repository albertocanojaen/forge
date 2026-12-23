import { common, createLowlight } from "lowlight";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { AgentFile, AgentFiles } from "../agent/folder.js";
import type { RepoFile, RepoTree } from "../github/files.js";
import { useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton } from "./parts.js";
import "./files.css";
import "./written.css";

const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const fileLink = (repo: string, path: string) => `#${repo}/files/${encode(path)}`;

type Node = { name: string; path: string; inside?: Node[] };

/** Folders first, and then by name, as people know it from their editor. */
export function treeOf(files: string[]): Node[] {
  const top: Node[] = [];
  const folders = new Map<string, Node[]>([["", top]]);
  const folder = (path: string): Node[] => {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const inside: Node[] = [];
    folders.set(path, inside);
    folder(path.slice(0, Math.max(cut, 0))).push({ name: path.slice(cut + 1), path, inside });
    return inside;
  };
  for (const path of files) {
    const cut = path.lastIndexOf("/");
    folder(path.slice(0, Math.max(cut, 0))).push({ name: path.slice(cut + 1), path });
  }
  const { compare } = new Intl.Collator("en", { numeric: true });
  for (const inside of folders.values()) {
    inside.sort((a, b) => Number(!a.inside) - Number(!b.inside) || compare(a.name, b.name));
  }
  return top;
}

const parentsOf = (path: string) =>
  path.split("/").flatMap((_, i, names) => (i > 0 ? [names.slice(0, i).join("/")] : []));

/** More results help nobody, and make the page slow. */
const MOST = 200;

type PanelProps = {
  repo: string;
  current: string | undefined;
  /** It is over the page, so the keyboard goes there. */
  focus: boolean;
  onClose: () => void;
};

export function FilePanel({ repo, current, focus, onClose }: PanelProps) {
  const { data, error, loading, reload } = useLoad<RepoTree>(
    `repos/${repo}/files`,
    // What stopped it, such as a missing login, is often solved on the other side of the page.
    (found) => (found ? 1_800 : 10),
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [words, setWords] = useState("");
  const tree = useMemo(() => treeOf(data?.files ?? []), [data]);
  useEffect(() => {
    if (current) setOpen((old) => new Set([...old, ...parentsOf(current)]));
  }, [current]);
  const toggle = (path: string) =>
    setOpen((old) => {
      const next = new Set(old);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const wanted = words.trim().toLowerCase();
  const found = wanted ? data?.files.filter((path) => path.toLowerCase().includes(wanted)) : [];

  const list = (nodes: Node[]) => (
    <ul>
      {nodes.map(({ name, path, inside }) => (
        <li key={path}>
          {inside ? (
            <>
              <button type="button" aria-expanded={open.has(path)} onClick={() => toggle(path)}>
                <Icon name="open" />
                <span>{name}</span>
              </button>
              {open.has(path) && list(inside)}
            </>
          ) : (
            <a href={fileLink(repo, path)} aria-current={path === current ? "page" : undefined}>
              <span>{name}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <aside id="files" className="files" aria-label="Files">
      <header>
        <h3>Files</h3>
        {data && <span className="quiet branch-name">{data.branch}</span>}
        <button type="button" className="only-icon" onClick={reload} disabled={loading}>
          <Icon name="again" />
          <span className="hidden">Load the files again</span>
        </button>
        <button type="button" className="only-icon" onClick={onClose}>
          <Icon name="close" />
          <span className="hidden">Close the files</span>
        </button>
      </header>
      {data && data.files.length > 0 && (
        <input
          type="search"
          // biome-ignore lint/a11y/noAutofocus: only after the person opened the files.
          autoFocus={focus}
          aria-label="Find a file"
          placeholder="Find a file"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
      )}
      {error && <p className="quiet hint">{error.replaceAll("`", "")}</p>}
      {!data && !error && <Skeleton rows={8} />}
      {data?.files.length === 0 && <p className="quiet hint">This repo has no files yet.</p>}
      <div className="tree">
        {!wanted ? (
          list(tree)
        ) : (
          <ul className="found">
            {found?.slice(0, MOST).map((path) => (
              <li key={path}>
                <a href={fileLink(repo, path)} aria-current={path === current ? "page" : undefined}>
                  <span>{path.slice(path.lastIndexOf("/") + 1)}</span>
                  <span className="quiet">{path.slice(0, Math.max(path.lastIndexOf("/"), 0))}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {wanted && found?.length === 0 && (
          <p className="quiet hint">No file has “{words.trim()}” in its name or folder.</p>
        )}
        {found && found.length > MOST && (
          <p className="quiet hint">
            These are {MOST} of {found.length}. Type more of the name.
          </p>
        )}
      </div>
      {data?.cut && (
        <p className="quiet hint">
          This repo is very large, so GitHub does not list all its files.
        </p>
      )}
    </aside>
  );
}

const WHY = {
  large: "This file has more than 1 MB, so it is not shown here.",
  binary: "This file is not text, so it is not shown here.",
};

export function FileView({ repo, path }: { repo: string; path: string }) {
  const { data, error, reload } = useLoad<RepoFile>(
    `repos/${repo}/file?path=${encodeURIComponent(path)}`,
  );
  const names = path.split("/");
  return (
    <section className="reader">
      <div className="heading">
        <h3 className="path">
          {names.map((name, i) => (
            <Fragment key={names.slice(0, i + 1).join("/")}>
              {i > 0 && <span className="quiet">/</span>}
              <wbr />
              <span className={i < names.length - 1 ? "quiet" : undefined}>{name}</span>
            </Fragment>
          ))}
        </h3>
        <Out href={`https://github.com/${repo}/blob/HEAD/${encode(path)}`}>Open on GitHub</Out>
      </div>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && <Content file={data} path={path} />}
    </section>
  );
}

function Content({ file, path }: { file: RepoFile; path: string }) {
  if (file.kind === "text") return <Code text={file.text} path={path} />;
  if (file.kind === "image") {
    return (
      <div className="picture">
        <img src={file.url} alt={path} />
      </div>
    );
  }
  return (
    <div className="empty">
      <p>{WHY[file.kind]}</p>
    </div>
  );
}

/** What the agent wrote until now, next to its terminal. */
export function WrittenFiles({ place, written }: { place: string; written: AgentFiles }) {
  if (written.files.length === 0) return null;
  return (
    <section className="written">
      <h4>Files of the agent</h4>
      <ul>
        {written.files.map((file) => (
          <WrittenFile key={file.path} place={place} file={file} />
        ))}
      </ul>
      {written.cut && <p className="quiet hint">Not all files of the folder are shown.</p>}
    </section>
  );
}

function WrittenFile({ place, file: { path, changed } }: { place: string; file: AgentFile }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="open" />
        <span>{path}</span>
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
  return data ? <Content file={data} path={path} /> : <Skeleton rows={2} />;
}

const colors = createLowlight(common);
/** Names that the highlighter does not know as an ending. */
const LANGUAGES: Record<string, string> = {
  cts: "typescript",
  mts: "typescript",
  jsonc: "json",
  prisma: "graphql",
  dockerfile: "bash",
  env: "ini",
  gitignore: "bash",
};
/** Colors for a longer text take too much time, and nobody reads it here. */
const COLORED = 200_000;

function Code({ text, path }: { text: string; path: string }) {
  const lines = text.replace(/\n$/, "").split("\n").length;
  const parts = useMemo(() => {
    const end = /([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
    const language = LANGUAGES[end] ?? end;
    if (text.length > COLORED || !colors.registered(language)) return text;
    return colors.highlight(language, text).children.map(show);
  }, [text, path]);
  if (text === "") return <p className="quiet">This file is empty.</p>;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: so that the keyboard can scroll it.
    <section className="source" tabIndex={0} aria-label={path}>
      <div>
        <pre aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join("\n")}</pre>
        <pre>
          <code>{parts}</code>
        </pre>
      </div>
    </section>
  );
}

type Part = ReturnType<typeof colors.highlight>["children"][number];

/** As parts of React, so the text of a file never becomes HTML. */
function show(part: Part, key: number): ReactNode {
  if (part.type === "text") return part.value;
  if (part.type !== "element") return null;
  const { className } = part.properties;
  return (
    <span key={key} className={Array.isArray(className) ? className.join(" ") : undefined}>
      {part.children.map((child, i) => show(child as Part, i))}
    </span>
  );
}
