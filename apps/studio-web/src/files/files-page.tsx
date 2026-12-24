import { Fragment, useEffect, useMemo, useState } from "react";
import type { RepoFile, RepoTree } from "../../../../src/github/files.js";
import { useLoad } from "../api.js";
import { Button, IconButton } from "../components/button.js";
import { Input } from "../components/form.js";
import { Icon } from "../components/icon.js";
import { Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { encodePath, fileLink, repoLink } from "../links.js";
import { Content } from "./source.js";
import { type Node, parentsOf, treeOf } from "./tree.js";

/** The files of the branch where the work happens. On a small screen, a file takes all the room. */
export const FilesPage = ({ repo, path }: { repo: string; path: string | undefined }) => (
  <div className="flex min-h-full flex-1">
    <Page className={`min-w-0 ${path ? "" : "max-lg:hidden"}`}>
      {path ? (
        <File key={path} repo={repo} path={path} />
      ) : (
        <PageHeader title="Files" intro="Choose a file to read it. Nothing can be changed here." />
      )}
    </Page>
    <Tree repo={repo} current={path} />
  </div>
);

function File({ repo, path }: { repo: string; path: string }) {
  const { data, error, reload } = useLoad<RepoFile>(
    `repos/${repo}/file?path=${encodeURIComponent(path)}`,
  );
  const names = path.split("/");
  return (
    <>
      <a href={repoLink(repo, "files")} className="mb-4 underline underline-offset-3 lg:hidden">
        All files
      </a>
      <PageHeader
        title={names.map((name, i) => (
          <Fragment key={names.slice(0, i + 1).join("/")}>
            {i > 0 && <span className="text-quiet">/</span>}
            <wbr />
            <span className={i < names.length - 1 ? "text-quiet" : undefined}>{name}</span>
          </Fragment>
        ))}
      >
        <Button asChild>
          <Out
            href={`https://github.com/${repo}/blob/HEAD/${encodePath(path)}`}
            className="no-underline"
          >
            Open on GitHub
          </Out>
        </Button>
      </PageHeader>
      <div className="mt-6">
        {error && <Problem text={error} retry={reload} />}
        {!data && !error && <Loading>Reading the file</Loading>}
        {data && <Content file={data} path={path} />}
      </div>
    </>
  );
}

/** More results help nobody, and make the page slow. */
const MOST = 200;
const ROW =
  "flex min-h-8 w-full items-center gap-1.5 px-2 text-left hover:underline aria-[current=page]:bg-selected aria-[current=page]:font-semibold";

function Tree({ repo, current }: { repo: string; current: string | undefined }) {
  const { data, error, loading, reload } = useLoad<RepoTree>(
    `repos/${repo}/files`,
    // What stopped it, such as a missing login, is often solved outside this page.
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
  const found = data?.files.filter((path) => path.toLowerCase().includes(wanted)) ?? [];
  const page = (path: string) => (path === current ? "page" : undefined);

  const list = (nodes: Node[], label?: string) => (
    <ul aria-label={label} className={label ? undefined : "ml-4 border-l border-line pl-1"}>
      {nodes.map(({ name, path, inside }) => (
        <li key={path}>
          {inside ? (
            <>
              <button
                type="button"
                aria-expanded={open.has(path)}
                onClick={() => toggle(path)}
                className={ROW}
              >
                <Icon name={open.has(path) ? "down" : "right"} size={14} />
                {name}
              </button>
              {open.has(path) && list(inside)}
            </>
          ) : (
            <a href={fileLink(repo, path)} aria-current={page(path)} className={`${ROW} pl-7`}>
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <aside
      aria-label="Files"
      className={`flex w-[376px] flex-none flex-col border-l border-line max-lg:w-full max-lg:border-l-0 ${current ? "max-lg:hidden" : ""}`}
    >
      <div className="flex h-14 flex-none items-center gap-2 border-b border-line pr-3 pl-5">
        <h2 className="font-[650]">Files</h2>
        <span className="flex-1 truncate text-quiet">{data?.branch}</span>
        <IconButton icon="again" label="Load the files again" disabled={loading} onClick={reload} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        {data && data.files.length > 0 && (
          <Input
            type="search"
            aria-label="Find a file"
            placeholder="Find a file"
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="flex-none"
          />
        )}
        {error && <Problem text={error} retry={reload} />}
        {!data && !error && <Loading>Reading the files</Loading>}
        {data?.files.length === 0 && <p className="text-quiet">This repo has no files yet.</p>}
        {!wanted ? (
          list(tree, "All files")
        ) : (
          <ul aria-label="Found files">
            {found.slice(0, MOST).map((path) => (
              <li key={path}>
                <a href={fileLink(repo, path)} aria-current={page(path)} className={ROW}>
                  <span className="min-w-0 wrap-anywhere">
                    {path.slice(path.lastIndexOf("/") + 1)}{" "}
                    <span className="text-quiet">
                      {path.slice(0, Math.max(path.lastIndexOf("/"), 0))}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {wanted && found.length === 0 && (
          <p className="text-quiet">No file has “{words.trim()}” in its name or folder.</p>
        )}
        {wanted && found.length > MOST && (
          <p className="text-quiet">
            These are {MOST} of {found.length}. Type more of the name.
          </p>
        )}
        {data?.cut && (
          <p className="text-quiet">
            This repo is very large, so GitHub does not list all its files.
          </p>
        )}
      </div>
    </aside>
  );
}
