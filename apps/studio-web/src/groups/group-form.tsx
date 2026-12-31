import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { AgentChoices } from "../../../../src/github/setup.js";
import type { Workspace } from "../../../../src/server/repo-list.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Choice, Field, Group, Input } from "../components/form.js";
import { Loading, Page, PageHeader, Problem } from "../components/parts.js";
import { notify, notifyUndo, type Undoable } from "../components/toasts.js";
import { groupLink } from "../links.js";
import { type Groups, has, setGroups, useGroups, useRepos } from "../lists.js";
import { type Agent, AgentChoice, useAgent } from "../settings/agent-choice.js";

/** Without a name it makes a new one. `first` is for the start, when nothing else can be done. */
export function GroupFormPage({ name, first = false }: { name?: string; first?: boolean }) {
  const repos = useRepos();
  const groups = useGroups();
  const choices = useLoad<AgentChoices>("agent-choices");
  const error = repos.error ?? groups.error ?? choices.error;
  const all = groups.data?.workspaces;
  const group = all?.find((one) => one.name === name);
  return (
    <Page>
      <PageHeader
        title={name ? `Edit ${name}` : first ? "Set up your workspace" : "New workspace"}
        intro={
          first
            ? "A workspace is one product, with one repo or several. You set it up once, and its repos share these limits. Nothing changes on GitHub."
            : "The repos of a workspace share these limits, and their work is on the same screens."
        }
      />
      {!repos.data || !all || !choices.data ? (
        error ? (
          <Problem text={error} />
        ) : (
          <Loading shape="form" count={3}>
            Reading your list
          </Loading>
        )
      ) : name && !group ? (
        <Problem text="There is no such workspace any more." />
      ) : (
        <Form
          group={group}
          repos={repos.data.repos}
          groups={all}
          free={groups.data?.free ?? []}
          choices={choices.data}
        />
      )}
    </Page>
  );
}

type FormProps = {
  group: Workspace | undefined;
  repos: string[];
  groups: Workspace[];
  free: string[];
  choices: AgentChoices;
};

function Form({ group, repos, groups, free, choices }: FormProps) {
  const [first] = choices.agents;
  const agent = useAgent(choices.agents, group?.agent ?? (first as Agent), group?.other_agents);
  const [name, setName] = useState(group?.name ?? "");
  const [chosen, setChosen] = useState(group?.repos ?? free);
  const [parallel, setParallel] = useState(String(group?.parallel ?? 2));
  const [budget, setBudget] = useState(String(group?.budget ?? ""));
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<"PUT" | "DELETE">();

  async function send(method: "PUT" | "DELETE", body: unknown, next: string) {
    setBusy(method);
    setProblem(undefined);
    try {
      const answer = await call<Groups & Partial<Undoable>>("workspaces", method, body);
      // First the address, because the start page would go to another screen with the new list.
      await navigate({ to: next.slice(1) });
      setGroups({ workspaces: answer.workspaces, free: answer.free });
      if (group && answer.undo) {
        const back = groupLink(group.name, "edit");
        notifyUndo(
          `The workspace ${group.name} is removed.`,
          { undo: answer.undo },
          ["workspaces"],
          back,
        );
      } else {
        notify("The workspace is saved.");
      }
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(undefined);
    }
  }
  return (
    <form
      className="mt-7 grid max-w-[760px] gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        const saved = {
          ...{ name: name.trim(), repos: chosen, parallel: Number(parallel) },
          ...(budget && { budget: Number(budget) }),
          agent: agent.value,
          other_agents: agent.others,
        };
        // Its repos take another agent only with a pull request, and that screen opens them.
        const next = saved.repos.length > 0 && (!group?.agent || agent.changed) ? "agent" : "";
        send("PUT", { workspace: saved, was: group?.name }, groupLink(saved.name, next));
      }}
    >
      <div className="grid grid-cols-[2fr_1fr] gap-4 @max-md:grid-cols-1">
        <Field label="Name">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={60}
            pattern="[^\/#]+"
            title='A name without "/" and "#"'
          />
        </Field>
        <Field label="Runs at once">
          <Input
            type="number"
            min={1}
            max={20}
            required
            value={parallel}
            onChange={(event) => setParallel(event.target.value)}
          />
        </Field>
        <Field
          label="Budget for a month, in dollars"
          hint="Can stay empty. When it is spent, no story starts by itself."
        >
          <Input
            type="number"
            min={0.01}
            max={1_000_000}
            step="any"
            value={budget}
            onChange={(event) => setBudget(event.target.value)}
          />
        </Field>
      </div>
      <AgentChoice choices={choices} agent={agent} />
      <Group title="Repos">
        {group && (
          <p className="text-quiet">
            To move a repo out of here, choose it in the other workspace.
          </p>
        )}
        {repos.length === 0 && (
          <p className="text-quiet">
            There are no repos yet. Save the workspace, and then add a repo or start a project.
          </p>
        )}
        <ul className="border-t border-ink">
          {repos.map((repo) => {
            const other = groups.find((one) => one.name !== group?.name && has(one.repos, repo));
            // It leaves only for another workspace, and that one is where a person chooses it.
            const isOwn = has(group?.repos ?? [], repo);
            return (
              <li
                key={repo}
                className="flex min-h-11 items-center justify-between gap-4 border-b border-line"
              >
                <Choice
                  type="checkbox"
                  checked={has(chosen, repo)}
                  disabled={isOwn}
                  onChange={({ target }) =>
                    setChosen((old) =>
                      target.checked
                        ? [...old, repo]
                        : old.filter((one) => one.toLowerCase() !== repo.toLowerCase()),
                    )
                  }
                >
                  {repo}
                </Choice>
                {other && <span className="text-quiet">moves from {other.name}</span>}
              </li>
            );
          })}
        </ul>
      </Group>
      <div>
        {problem && <Problem text={problem} />}
        <div className="flex gap-2">
          <Button type="submit" variant="main" busy={busy === "PUT"} disabled={busy !== undefined}>
            {busy === "PUT" ? "Saving" : "Save workspace"}
          </Button>
          {group && (
            <Button
              busy={busy === "DELETE"}
              disabled={busy !== undefined || group.repos.length > 0}
              title={
                group.repos.length > 0
                  ? "Choose its repos in another workspace first"
                  : "Nothing changes on GitHub"
              }
              onClick={() => send("DELETE", { name: group.name }, "#/")}
            >
              Remove workspace
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
