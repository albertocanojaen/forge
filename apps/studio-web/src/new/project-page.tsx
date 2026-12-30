import { useEffect, useState } from "react";
import type { ProjectJob, ProjectReview } from "../../../../src/server/new-project.js";
import { call, messageOf, queries, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Group, Choice as Tick } from "../components/form.js";
import { Icon } from "../components/icon.js";
import { Code, Done, LINK, Page, Plain, Problem, Working } from "../components/parts.js";
import { GroupSelect } from "../groups/group-select.js";
import { NEW_PROJECT, repoLink } from "../links.js";
import { useGroups } from "../lists.js";
import { AGENT, PlanDesk } from "../plans/plan-desk.js";
import { issues, PlannedStory } from "../plans/plan-review.js";
import { PlanStack } from "../plans/plan-stack.js";
import { Restrictions, Servers } from "./agreed.js";
import { OwnerFields } from "./owner.js";
import { Start } from "./start.js";
import { StartFrom } from "./start-from.js";
import { DRAFT, useTemplates } from "./templates.js";

export function ProjectPage({ plan }: { plan: string | undefined }) {
  /** The project that this page created. Its draft leaves the list as soon as it is there. */
  const [made, setMade] = useState<string>();
  return (
    <>
      <Page className="flex-none">
        <Start way={NEW_PROJECT}>
          <p className="mt-5 text-quiet">Nothing is created before the last step.</p>
        </Start>
        {made && <Ready project={made} />}
      </Page>
      <div className="flex-none border-t border-line" />
      <PlanStack
        repo={DRAFT}
        chosen={plan}
        link={(id) => `${NEW_PROJECT}/${id}`}
        suggest={(count) => `Project ${count}`}
        noun="project"
      >
        {({ id, start }) => (
          <PlanDesk<ProjectReview>
            place={`${DRAFT}/${id}`}
            check="new/check"
            prompt={`new-prompt?plan=${id}`}
            about="Choose an agent of this computer. It asks what you want to build, recommends the decisions one by one, and writes the plan with you. You read it before Forge creates anything."
            before={(go) => ({
              id: "template",
              name: "Template",
              note: start?.template ?? "Agent recommends",
              done: !!start,
              content: <StartFrom plan={id} start={start} onNext={() => go(AGENT)} />,
            })}
            later={["Decisions", "Stories", "Create"]}
            sum={({ name, stories }) => `${name} with ${issues(stories.length)}`}
          >
            {({ review, text, go }) => [
              {
                id: "decisions",
                name: "Decisions",
                content: <Decisions review={review} onNext={() => go("stories")} />,
              },
              {
                id: "stories",
                name: "Stories",
                note: issues(review.stories.length),
                content: <Stories review={review} onNext={() => go("create")} />,
              },
              {
                id: "create",
                name: "Create",
                content: (
                  <Create
                    review={review}
                    text={text}
                    plan={id}
                    template={start?.template}
                    onCreate={setMade}
                  />
                ),
              },
            ]}
          </PlanDesk>
        )}
      </PlanStack>
    </>
  );
}

const useJob = () =>
  useLoad<{ job?: ProjectJob }>("new", (found) => (found?.job?.state === "working" ? 1 : 60));
const nameOf = ({ owner, name }: ProjectJob) => `${owner}/${name}`;

/** Only when it comes in, because it is the same function each time. */
const show = (place: HTMLElement | null) => place?.scrollIntoView({ block: "center" });

/** Outside of the plan, so that it stays when the plan is gone. */
function Ready({ project }: { project: string }) {
  const job = useJob().data?.job;
  const done = job?.state === "done" && nameOf(job) === project;
  useEffect(() => {
    if (!done) return;
    // The server added them to the list.
    queries.invalidateQueries({ queryKey: ["repos"] });
    queries.invalidateQueries({ queryKey: ["workspaces"] });
  }, [done]);
  if (!done) return null;
  return (
    <div className="mt-5" ref={show}>
      <Done>
        {project} is ready. Set it up, and then build its first sprint:{" "}
        {job.repos.map((one, i) => (
          <span key={one}>
            {i > 0 && ", "}
            <a href={repoLink(one, "config")} className={LINK}>
              {one}
            </a>
          </span>
        ))}
      </Done>
    </div>
  );
}

type StepProps = { review: ProjectReview; onNext: () => void };

/** What holds for the whole project. The person agrees to it by creating the project. */
const Decisions = ({ review: { brief, decisions, repos }, onNext }: StepProps) => (
  <>
    {brief && <p className="type-body mb-4 max-w-[780px] whitespace-pre-line">{brief}</p>}
    <dl className="mb-6 border-t border-ink *:grid *:grid-cols-[120px_1fr] *:gap-4 *:border-b *:border-line *:py-2.5">
      {decisions.map(({ topic, choice, why }) => (
        <div key={`${topic} ${choice}`}>
          <dt className="font-semibold">{topic}</dt>
          <dd>
            {choice} <span className="text-quiet">{why}</span>
          </dd>
        </div>
      ))}
    </dl>
    {repos.map((one) => (
      <section key={one.name} aria-label={`Rules of ${one.name}`}>
        {repos.length > 1 && <h3 className="mb-2 text-[15px] font-[650]">{one.name}</h3>}
        <Restrictions all={one.restrictions} />
        <Servers all={one.mcp} />
      </section>
    ))}
    <Button variant="main" onClick={onNext}>
      Go on to the stories
    </Button>
  </>
);

const Stories = ({ review: { repos, stories }, onNext }: StepProps) => (
  <>
    <p className="mb-3 text-quiet">An agent works from this text, but only after you start it.</p>
    <ul className="border-t border-ink">
      {stories.map((story) => (
        <li key={story.key} className="border-b border-line">
          {repos.length > 1 && <p className="pt-2 text-quiet">{story.repo}</p>}
          <PlannedStory story={story} />
        </li>
      ))}
    </ul>
    <Button variant="main" className="mt-4" onClick={onNext}>
      Go on to create it
    </Button>
  </>
);

type CreateProps = {
  review: ProjectReview;
  text: string;
  plan: number;
  /** The one that the person chose. */
  template: string | undefined;
  onCreate: (project: string) => void;
};

function Create({ review, text, plan, template, onCreate }: CreateProps) {
  const wanted = useTemplates().data?.templates.find(({ id }) => id === template)?.name;
  const { name, owners, repos, stories, harness } = review;
  const several = repos.length > 1;
  const [owner, setOwner] = useState(owners[0] ?? "");
  const [hidden, setHidden] = useState(true);
  const groups = useGroups().data?.workspaces ?? [];
  const [chosen, setChosen] = useState<string>();
  const group = chosen ?? groups.find(({ repos }) => repos.length === 0)?.name ?? "";
  const [bundles, setBundles] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(repos.map((one) => [one.name, one.bundles.map(({ id }) => id)])),
  );
  const [problem, setProblem] = useState<string>();
  const [asked, setAsked] = useState(false);
  const repo = `${owner}/${name}`;
  const { data, reload } = useJob();
  // An older one can be of another plan.
  const job = data?.job && nameOf(data.job) === repo ? data.job : undefined;
  const busy = asked || job?.state === "working";
  const done = job?.state === "done";
  const create = async () => {
    setAsked(true);
    onCreate(repo);
    setProblem(undefined);
    try {
      await call("new/create", "POST", {
        ...{ text, owner, private: hidden, plan },
        ...(group && { workspace: group }),
        ...(harness && { bundles: { commit: harness, repos: bundles } }),
      });
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setAsked(false);
    }
  };
  return (
    <div className="grid gap-4">
      {wanted && !repos.some((one) => one.template === wanted) && (
        <p className="flex gap-3 border border-ink px-4 py-3">
          <Icon name="warning" />
          <span>
            You chose the template {wanted}, and this plan uses {repos[0]?.template}. Go on only
            when you agreed on that with the agent.
          </span>
        </p>
      )}
      <OwnerFields
        {...{ owners, owner, hidden }}
        disabled={busy}
        onOwner={setOwner}
        onHidden={setHidden}
      />
      <GroupSelect value={group} onChange={setChosen} disabled={busy} fresh={name} />
      {repos.map((one) => (
        <section key={one.name} aria-label={one.name} className="border-t border-ink pt-4">
          <h3 className="mb-2 text-[15px] font-[650]">
            {one.name}: {one.template}
            {one.parts.length > 0 && ` with ${one.parts.map(({ id }) => id).join(", ")}`}
          </h3>
          {one.from && (
            <p className="mb-4 flex gap-3 border border-ink px-4 py-3">
              <Icon name="warning" />
              <span className="min-w-0">
                This template is not from Forge. It is from {one.from.repo} at{" "}
                {one.from.sha.slice(0, 10)}. Its commands and tests can do on this computer all that
                you can do. Go on only when you trust it.
              </span>
            </p>
          )}
          <p className="mb-2 text-quiet">These commands make it on this computer:</p>
          <Plain>{one.commands.join("\n")}</Plain>
          {one.bundles.length > 0 && (
            <div className="mt-5">
              <Group title="Rules from the harness">
                <p className="text-quiet">
                  They fit the packages of this project, and the agents that people use read them.
                  Take out what you do not want.
                </p>
                <div>
                  {one.bundles.map(({ id, step, description, fits }) => (
                    <Tick
                      key={id}
                      type="checkbox"
                      disabled={busy}
                      checked={bundles[one.name]?.includes(id) ?? false}
                      onChange={({ target }) =>
                        setBundles((old) => {
                          const others = (old[one.name] ?? []).filter((other) => other !== id);
                          return { ...old, [one.name]: target.checked ? [...others, id] : others };
                        })
                      }
                    >
                      <span>
                        <span className="font-[650]">{step}</span>{" "}
                        <span className="text-quiet">
                          {description}. For <Code>{fits.name}</Code>
                          {fits.folder && (
                            <>
                              {" "}
                              in <Code>{fits.folder}</Code>
                            </>
                          )}
                        </span>
                      </span>
                    </Tick>
                  ))}
                </div>
              </Group>
            </div>
          )}
        </section>
      ))}
      <p className="text-quiet">
        {several
          ? `Each repo gets its project, the decisions and the files of Forge, and they go in the workspace ${group || name}. Together they get ${issues(stories.length)}.`
          : `The repo gets the project, the decisions, the files of Forge and ${issues(stories.length)}.`}
      </p>
      {(problem ?? job?.error) && <Problem text={problem ?? job?.error ?? ""} />}
      {job?.state === "working" && <Working>{job.steps.at(-1) ?? "Starting"}</Working>}
      {!done && (
        <div>
          <Button variant="main" busy={busy} onClick={create}>
            {busy
              ? "Creating"
              : job?.state === "failed"
                ? "Try again"
                : several
                  ? `Create ${repos.length} repos`
                  : `Create ${repo}`}
          </Button>
        </div>
      )}
    </div>
  );
}
