import { useState } from "react";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Loading, Page, Plain, Problem, Section } from "../components/parts.js";
import { encodePath, NEW_TEMPLATE, TEMPLATES } from "../links.js";
import { Start } from "./start.js";

type Template = {
  id: string;
  name: string;
  description: string;
  commands: string[];
  /** The template that this one extends. */
  parent?: string;
  /** Only an own one has it. */
  sha?: string;
  problem?: string;
};

export function TemplatesPage() {
  const { data, error, reload } = useLoad<{ templates: Template[] }>("new/templates", () => 60);
  const [repo, setRepo] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const change = async (method: "PUT" | "DELETE", name: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`new/templates/${encodePath(name)}`, method);
      if (method === "PUT") setRepo("");
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page>
      <Start way={TEMPLATES}>
        <Section
          title="Templates"
          className="max-w-[760px]"
          aside={
            <Button asChild>
              <a href={NEW_TEMPLATE}>Write one with your agent</a>
            </Button>
          }
        >
          {!data && !error && <Loading>Reading the templates</Loading>}
          <ul className="border-t border-ink">
            {data?.templates.map(({ id, name, description, commands, parent, sha, problem }) => (
              <li key={id} className="border-b border-line py-4">
                <h3 className="text-[15px] font-[650]">
                  {name} <span className="font-normal text-quiet">{id}</span>
                </h3>
                {problem ? <Problem text={problem} /> : <p>{description}</p>}
                {parent && <p className="text-quiet">Extends {parent}.</p>}
                {sha && (
                  <>
                    <p className="mt-2 mb-2 text-quiet">
                      Commit {sha.slice(0, 10)}. A new project runs:
                    </p>
                    <Plain>{commands.join("\n")}</Plain>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button disabled={busy} onClick={() => change("PUT", id)}>
                        Take the newest commit
                      </Button>
                      <Button disabled={busy} onClick={() => change("DELETE", id)}>
                        Remove
                      </Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Section>
        <form
          className="mt-8 grid max-w-[760px] gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            change("PUT", repo.trim());
          }}
        >
          <Field
            label="Repo of your own template"
            hint='It needs a file forge-template.yml with "name", "description", and "extends" or "commands". Add it before you start the agent, so that the agent knows it.'
          >
            <Input
              value={repo}
              required
              placeholder="owner/name"
              pattern="\s*[\w.\-]+\/[\w.\-]+\s*"
              onChange={(event) => setRepo(event.target.value)}
            />
          </Field>
          {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
          <div>
            <Button type="submit" variant="main" disabled={busy}>
              {busy ? "Working" : "Add the template"}
            </Button>
          </div>
        </form>
      </Start>
    </Page>
  );
}
