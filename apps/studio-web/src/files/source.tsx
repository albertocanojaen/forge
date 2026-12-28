import { common, createLowlight } from "lowlight";
import { type ReactNode, useMemo } from "react";
import type { RepoFile } from "../../../../src/github/files.js";

const WHY = {
  large: "This file has more than 1 MB, so it is not shown here.",
  binary: "This file is not text, so it is not shown here.",
};

type Props = { file: RepoFile; path: string; className?: string };

export function Content({ file, path, className = "" }: Props) {
  if (file.kind === "text") return <Source text={file.text} path={path} className={className} />;
  if (file.kind === "image") {
    return (
      <div className="grid min-h-0 place-items-center overflow-auto border border-line bg-soft p-8">
        <img src={file.url} alt={path} />
      </div>
    );
  }
  return <p className="text-quiet">{WHY[file.kind]}</p>;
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

type SourceProps = { text: string; path: string; className?: string };

export function Source({ text, path, className = "" }: SourceProps) {
  const lines = text.replace(/\n$/, "").split("\n").length;
  const parts = useMemo(() => {
    const end = /([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
    const language = LANGUAGES[end] ?? end;
    if (text.length > COLORED || !colors.registered(language)) return text;
    return colors.highlight(language, text).children.map(show);
  }, [text, path]);
  if (text === "") return <p className="text-quiet">This file is empty.</p>;
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: so that the keyboard can scroll it.
      tabIndex={0}
      aria-label={path}
      className={`min-h-0 overflow-auto border border-line ${className}`}
    >
      <div className="type-code flex min-w-max">
        <pre
          aria-hidden="true"
          className="sticky left-0 border-r border-line bg-soft px-3 py-3 text-right text-quiet select-none"
        >
          {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
        </pre>
        <pre className="px-4 py-3">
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
