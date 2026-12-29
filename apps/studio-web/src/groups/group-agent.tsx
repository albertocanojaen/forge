import type { Settings } from "../../../../src/github/setup.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { Code, Empty, LINK, Loading, Problem, Section } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { groupLink, repoLink } from "../links.js";
import { useGroups } from "../lists.js";
import { type Agent, changesOf } from "../settings/agent-choice.js";

/** A run reads `forge.yml` of its repo, so a pull request in each one takes the agent there. */
export function GroupAgent({ name }: { name: string }) {
  const group = useGroups().data?.workspaces.find((one) => one.name === name);
  if (!group) return null;
  const { agent, repos } = group;
  if (!agent) {
    return (
      <Empty text="This workspace has no agent yet, so each repo uses its own.">
        <Button asChild variant="main">
          <a href={groupLink(name, "edit")}>Choose the agent</a>
        </Button>
      </Empty>
    );
  }
  return (
    <>
      <p className="type-body mt-7 max-w-[780px]">
        A run takes its model and limits from <Code>forge.yml</Code> of its repo. When a repo has
        others than this workspace, a pull request changes them there.
      </p>
      {repos.map((repo) => (
        <Section key={repo} title={repo}>
          <RepoAgent repo={repo} agent={agent} />
        </Section>
      ))}
    </>
  );
}

function RepoAgent({ repo, agent }: { repo: string; agent: Agent }) {
  const path = `repos/${repo}/settings`;
  const { data, error, reload } = useLoad<Settings>(path);
  const { busy, pull, error: problem, send } = useSend(path);
  if (error) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading shape="rows" count={2}>{`Reading forge.yml of ${repo}`}</Loading>;
  if (!data.exists) {
    return (
      <p>
        Forge is not set up here yet.{" "}
        <a href={repoLink(repo, "config")} className={LINK}>
          Set up {repo}
        </a>
      </p>
    );
  }
  const { base, values } = data;
  const changes = changesOf(values.agent, agent);
  if (pull) return <PullDone pull={pull} />;
  if (changes.length === 0) {
    return (
      <p className="flex items-center gap-2">
        <Icon name="check" size={16} />
        The same as the workspace
      </p>
    );
  }
  return (
    <>
      <dl className="mb-4 border-t border-ink *:grid *:grid-cols-[180px_1fr] *:gap-4 *:border-b *:border-line *:py-2.5">
        {changes.map(({ name, from, to }) => (
          <div key={name}>
            <dt className="font-semibold">{name}</dt>
            <dd className="wrap-anywhere">
              {from} <span className="text-quiet">changes to</span> {to}
            </dd>
          </div>
        ))}
      </dl>
      {problem && <Problem text={problem} />}
      <Button
        busy={busy ?? false}
        disabled={busy}
        onClick={() => send({ base, values: { ...values, agent } })}
        aria-label={`Open a pull request in ${repo}`}
      >
        {busy ? "Opening" : "Open a pull request"}
      </Button>
    </>
  );
}
