import type { Keys } from "../../../../src/github/keys.js";
import type { Settings } from "../../../../src/github/setup.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { Code, Empty, LINK, Loading, Problem, Section } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { SecretHelp } from "../config/keys-page.js";
import { groupLink, repoLink } from "../links.js";
import { useGroups } from "../lists.js";
import { type Agent, changesOf, otherChanges } from "../settings/agent-choice.js";
import { AGENTS } from "../settings/agent-fields.js";

/** A run reads `forge.yml` of its repo, so a pull request in each one takes the agent there. */
export function GroupAgent({ name }: { name: string }) {
  const group = useGroups().data?.workspaces.find((one) => one.name === name);
  if (!group) return null;
  const { agent, other_agents: others, repos } = group;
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
        A run takes its agents and limits from <Code>forge.yml</Code> of its repo. When a repo has
        others than this workspace, a pull request changes them there.
      </p>
      {repos.map((repo) => (
        <Section key={repo} title={repo}>
          <RepoAgent repo={repo} agent={agent} others={others} />
        </Section>
      ))}
    </>
  );
}

/** Without its key every run fails, so a person hears it before the change. */
function AgentKey({ repo, runtime }: { repo: string; runtime: Agent["runtime"] }) {
  const { data, error, loading, reload } = useLoad<Keys>(`repos/${repo}/keys?agent=${runtime}`);
  const [key] = data?.github ?? [];
  if (error) return <Problem text={error} retry={reload} />;
  if (!key || key.state === "set") return null;
  return (
    <div className="mb-4 flex gap-3 border border-ink px-4 py-3">
      <Icon name="warning" />
      <div className="grid min-w-0 flex-1 justify-items-start gap-2">
        <p>
          {key.state === "missing"
            ? "GitHub does not have this key yet: "
            : "Forge cannot see if GitHub has this key: "}
          <Code>{key.name}</Code>. Without it, no run of {AGENTS[runtime].name} works.
        </p>
        <SecretHelp repo={repo} name={key.name} />
        <Button onClick={reload} busy={loading}>
          {loading ? "Checking" : "Check again"}
        </Button>
      </div>
    </div>
  );
}

type RepoProps = {
  repo: string;
  agent: Agent;
  /** Missing when the workspace says nothing about them. */
  others: Agent[] | undefined;
};

function RepoAgent({ repo, agent, others }: RepoProps) {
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
  const { other_agents: now = [] } = values;
  const other_agents = others ?? now.filter(({ runtime }) => runtime !== agent.runtime);
  const changes = [...changesOf(values.agent, agent), ...otherChanges(now, other_agents)];
  const keys = [agent, ...other_agents].map(({ runtime }) => (
    <AgentKey key={runtime} repo={repo} runtime={runtime} />
  ));
  if (pull) return <PullDone pull={pull} />;
  if (changes.length === 0) {
    return (
      <>
        <p className="mb-4 flex items-center gap-2">
          <Icon name="check" size={16} />
          The same as the workspace
        </p>
        {keys}
      </>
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
      {keys}
      {problem && <Problem text={problem} />}
      <Button
        busy={busy ?? false}
        disabled={busy}
        onClick={() => send({ base, values: { ...values, agent, other_agents } })}
        aria-label={`Open a pull request in ${repo}`}
      >
        {busy ? "Opening" : "Open a pull request"}
      </Button>
    </>
  );
}
