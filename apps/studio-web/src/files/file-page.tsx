import { Fragment } from "react";
import type { RepoFile } from "../../../../src/github/files.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { encodePath } from "../links.js";
import { Content } from "./source.js";

type Props = {
  repo: string;
  path: string;
  /** Without it, the default one. */
  branch: string | undefined;
};

/** One file. Its text scrolls in its own box, so its name stays on the screen. */
export function FilePage({ repo, path, branch }: Props) {
  const { data, error, reload } = useLoad<RepoFile>(
    `repos/${repo}/file?path=${encodeURIComponent(path)}${branch ? `&branch=${encodeURIComponent(branch)}` : ""}`,
  );
  const names = path.split("/");
  return (
    <Page className="min-h-0">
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
            href={`https://github.com/${repo}/blob/${branch ? encodePath(branch) : "HEAD"}/${encodePath(path)}`}
            className="no-underline"
          >
            Open on GitHub
          </Out>
        </Button>
      </PageHeader>
      <div className="mt-6 flex min-h-0 flex-1 flex-col">
        {error && <Problem text={error} retry={reload} />}
        {!data && !error && (
          <Loading shape="code" count={14}>
            Reading the file
          </Loading>
        )}
        {data && <Content file={data} path={path} />}
      </div>
    </Page>
  );
}
