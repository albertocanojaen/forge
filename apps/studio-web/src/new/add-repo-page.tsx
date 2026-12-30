import { useState } from "react";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Loading, Page, Problem } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { GroupSelect } from "../groups/group-select.js";
import { ADD_REPO, repoLink } from "../links.js";
import { type Repos, setRepos, useGroups, useRepos } from "../lists.js";
import { Start } from "./start.js";

type Available = { repos: { name: string; private: boolean }[] };

/** Choose from the repos of the login, or type the name of another one. */
export function AddRepoPage() {
  const added = useRepos().data?.repos ?? [];
  const groups = useGroups().data?.workspaces ?? [];
  const [chosen, setChosen] = useState<string>();
  // An empty one is new, so the repo is most likely for that one.
  const group = chosen ?? (groups.find(({ repos }) => repos.length === 0) ?? groups[0])?.name ?? "";
  const { data, error, reload } = useLoad<Available>("available");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState("");
  const has = new Set(added.map((name) => name.toLowerCase()));
  const wanted = text.trim().toLowerCase();
  const found = (data?.repos ?? []).filter(({ name }) => name.toLowerCase().includes(wanted));
  const typed =
    /^[\w.-]+\/[\w.-]+$/.test(text.trim()) &&
    !found.some(({ name }) => name.toLowerCase() === wanted);
  const shown = [...(typed ? [{ name: text.trim(), private: false }] : []), ...found.slice(0, 30)];

  async function add(name: string) {
    setBusy(name);
    setProblem(undefined);
    try {
      await setRepos(
        await call<Repos>(`repos/${name}?workspace=${encodeURIComponent(group)}`, "PUT"),
      );
      location.hash = repoLink(name);
      notify(`${name} is in ${group}.`);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy("");
    }
  }
  return (
    <Page>
      <Start way={ADD_REPO}>
        <div className="mt-7 grid max-w-[760px] gap-4">
          <GroupSelect value={group} onChange={setChosen} disabled={busy !== ""} />
          <Field
            label="Find a repo, or type owner/name"
            hint="Adding a repo changes nothing on GitHub."
          >
            <Input
              type="search"
              value={text}
              onChange={(event) => setText(event.target.value)}
              spellCheck={false}
            />
          </Field>
          {problem && <Problem text={problem} />}
          {error && <Problem text={error} retry={reload} />}
          {!data && !error && (
            <Loading shape="rows" count={8}>
              Reading the repos of your login
            </Loading>
          )}
          {data && shown.length === 0 && (
            <p className="mt-6 text-quiet">
              No repo of your login has this in its name. Type the full name.
            </p>
          )}
          {shown.length > 0 && (
            <ul className="mt-6 border-t border-ink">
              {shown.map(({ name, private: hidden }) => (
                <li
                  key={name}
                  className="flex min-h-13 items-center justify-between gap-4 border-b border-line"
                >
                  <span className="min-w-0 wrap-anywhere">
                    {name} {hidden && <span className="text-quiet">private</span>}
                  </span>
                  {has.has(name.toLowerCase()) ? (
                    <span className="text-quiet">Added</span>
                  ) : (
                    <Button
                      busy={busy === name}
                      disabled={busy !== ""}
                      onClick={() => add(name)}
                      aria-label={`Add ${name}`}
                    >
                      {busy === name ? "Adding" : "Add"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Start>
    </Page>
  );
}
