import { Dialog } from "radix-ui";
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { RepoBranches, RepoTree } from "../../../../src/github/files.js";
import { useLoad } from "../api.js";
import { IconButton } from "../components/button.js";
import { Input, Select } from "../components/form.js";
import { Icon } from "../components/icon.js";
import { layers } from "../components/layers.js";
import { Loading, Problem } from "../components/parts.js";
import { fileLink } from "../links.js";
import { remember, remembered } from "../remember.js";
import { type Node, parentsOf, treeOf } from "./tree.js";

type Props = {
  repo: string;
  current: string | undefined;
  /** Of the open file. Without it, the default one. */
  branch: string | undefined;
};
type TreeProps = Omit<Props, "branch"> & ReturnType<typeof useBranch>;

/** The branch of the open file. It stays when a person goes on to a screen without a file. */
function useBranch({ repo, current, branch }: Props) {
  const [chosen, setChosen] = useState(branch);
  useEffect(() => {
    if (current) setChosen(branch);
  }, [current, branch]);
  return {
    branch: chosen,
    choose(next: string | undefined) {
      setChosen(next);
      if (current) location.hash = fileLink(repo, current, next);
    },
  };
}

const RAIL = "flex w-12 flex-none flex-col items-center border-l border-line pt-2.5 max-md:hidden";

/** The files of the branch where the work happens, next to every screen of the repo. */
export function FilesPanel(props: Props) {
  const { repo, current } = props;
  const wide = useWide();
  const branch = useBranch(props);
  const [open, setOpen] = useState(remembered("files") !== "closed");
  const show = (next: boolean) => {
    setOpen(next);
    remember("files", next ? "open" : "closed");
  };
  if (!wide) {
    return (
      <div className={RAIL}>
        <FilesDrawer {...props} />
      </div>
    );
  }
  if (!open) {
    return (
      <div className={RAIL}>
        <IconButton icon="files" label="Open the files" onClick={() => show(true)} />
      </div>
    );
  }
  return (
    <aside aria-label="Files" className="w-[320px] flex-none border-l border-line">
      <Tree repo={repo} current={current} {...branch}>
        <IconButton icon="right" label="Close the files" onClick={() => show(false)} />
      </Tree>
    </aside>
  );
}

/** Where there is no room next to the screen, the files come over it. */
export function FilesDrawer(props: Props) {
  const { repo, current } = props;
  const branch = useBranch(props);
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <IconButton icon="files" label="Open the files" />
      </Dialog.Trigger>
      <Dialog.Portal container={layers()}>
        <Dialog.Overlay className="fixed inset-0 bg-bg/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 right-0 w-[376px] max-w-full border-l border-line bg-bg"
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
          }}
        >
          <Dialog.Title className="sr-only">Files</Dialog.Title>
          <Tree repo={repo} current={current} {...branch}>
            <Dialog.Close asChild>
              <IconButton icon="close" label="Close the files" />
            </Dialog.Close>
          </Tree>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const WIDE = matchMedia("(min-width: 1200px)");
const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      WIDE.addEventListener("change", changed);
      return () => WIDE.removeEventListener("change", changed);
    },
    () => WIDE.matches,
  );

/** More results help nobody, and make the page slow. */
const MOST = 200;
const ROW =
  "flex min-h-8 w-full items-center gap-1.5 px-2 text-left hover:underline aria-[current=page]:bg-selected aria-[current=page]:font-semibold";

function Tree({ repo, current, branch, choose, children }: TreeProps & { children: ReactNode }) {
  const list = useLoad<RepoBranches>(`repos/${repo}/branches`, () => 60);
  const { data, error, loading, reload } = useLoad<RepoTree>(
    `repos/${repo}/files${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`,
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

  const [main, ...others] = list.data?.branches ?? [];
  // The chosen one stays in the list when it is gone, so that the page shows what a person chose.
  const isGone = branch && list.data && !list.data.branches.includes(branch);

  const folder = (nodes: Node[], label?: string) => (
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
              {open.has(path) && folder(inside)}
            </>
          ) : (
            <a
              href={fileLink(repo, path, branch)}
              aria-current={page(path)}
              className={`${ROW} pl-7`}
            >
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 flex-none items-center gap-1 border-b border-line pr-2 pl-5">
        <h2 className="font-[650]">Files</h2>
        <Select
          aria-label="Branch"
          title={branch ?? main}
          className="ml-1 h-9 min-w-0 flex-1 truncate"
          value={branch ?? ""}
          onChange={({ target }) => choose(target.value || undefined)}
        >
          <option value="">{main ?? data?.branch ?? "Default branch"}</option>
          {branch && (isGone || !list.data) && (
            <option value={branch}>{isGone ? `${branch} (gone)` : branch}</option>
          )}
          {others.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        <IconButton
          icon="again"
          label="Load the files again"
          disabled={loading || list.loading}
          onClick={() => {
            reload();
            list.reload();
          }}
        />
        {children}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {data && data.files.length > 0 && (
          <Input
            type="search"
            aria-label="Find a file"
            placeholder="Find a file"
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="sticky top-0 z-1 flex-none bg-bg"
          />
        )}
        {error && <Problem text={error} retry={reload} />}
        {list.error && list.error !== error && <Problem text={list.error} retry={list.reload} />}
        {list.data?.cut && (
          <p className="text-quiet">This repo has more branches than the list shows.</p>
        )}
        {!data && !error && (
          <Loading shape="text" count={12}>
            Reading the files
          </Loading>
        )}
        {data?.files.length === 0 && <p className="text-quiet">This repo has no files yet.</p>}
        {!wanted ? (
          folder(tree, "All files")
        ) : (
          <ul aria-label="Found files">
            {found.slice(0, MOST).map((path) => (
              <li key={path}>
                <a href={fileLink(repo, path, branch)} aria-current={page(path)} className={ROW}>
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
    </div>
  );
}
