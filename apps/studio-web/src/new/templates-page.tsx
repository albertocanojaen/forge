import { useState } from "react";
import { call, messageOf } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Loading, Page, Plain, Problem, Section } from "../components/parts.js";
import { encodePath, NEW_PROJECT, NEW_TEMPLATE, TEMPLATES } from "../links.js";
import { Start } from "./start.js";
import { DRAFT, saveStart, useTemplates } from "./templates.js";

export function TemplatesPage() {
  const { data, error, reload } = useTemplates();
  const [repo, setRepo] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const change = (method: "PUT" | "DELETE", name: string) =>
    run(async () => {
      await call(`new/templates/${encodePath(name)}`, method);
      if (method === "PUT") setRepo("");
      reload();
    });
  const start = (template: string, name: string) =>
    run(async () => {
      const title = `${name} project`.slice(0, 80);
      const { id } = await call<{ id: number }>(`plans/${DRAFT}`, "POST", { title });
      await saveStart(id, { template, parts: [] });
      location.hash = `${NEW_PROJECT}/${id}`;
    });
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
            {data?.templates.map(
              ({ id, name, description, commands, parts, parent, sha, problem }) => (
                <li key={id} className="border-b border-line py-4">
                  <h3 className="text-[15px] font-[650]">
                    {name} <span className="font-normal text-quiet">{id}</span>
                  </h3>
                  {problem ? <Problem text={problem} /> : <p>{description}</p>}
                  {parent && <p className="text-quiet">Extends {parent}.</p>}
                  {parts.length > 0 && (
                    <p className="text-quiet">Parts: {parts.map((one) => one.id).join(", ")}.</p>
                  )}
                  {!problem && (
                    <Button
                      className="mt-3"
                      aria-label={`Start a project from ${name}`}
                      disabled={busy}
                      onClick={() => start(id, name)}
                    >
                      Start a project
                    </Button>
                  )}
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
              ),
            )}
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
