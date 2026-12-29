import { useState } from "react";
import { call, messageOf } from "../api.js";
import { Button } from "../components/button.js";
import { Page, PageHeader, Problem } from "../components/parts.js";
import { notifyUndo, type Undoable } from "../components/toasts.js";
import { repoLink } from "../links.js";
import { type Repos, setRepos } from "../lists.js";

/** Takes the repo out of this page. On GitHub nothing changes. */
export function RemovePage({ repo }: { repo: string }) {
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const answer = await call<Repos & Undoable>(`repos/${repo}`, "DELETE");
      location.hash = "#/";
      await setRepos({ repos: answer.repos });
      notifyUndo(
        `${repo} is no longer in your list.`,
        answer,
        ["repos", "workspaces"],
        repoLink(repo, "config/remove"),
      );
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Page>
      <PageHeader
        title="Remove from this page"
        intro="The repo leaves this list and its workspace, and Forge starts none of its stories automatically any more. Nothing changes on GitHub, and you can add it again."
      />
      {problem && <Problem text={problem} />}
      <div className="mt-6">
        <Button busy={busy} onClick={remove}>
          Remove from list
        </Button>
      </div>
    </Page>
  );
}
