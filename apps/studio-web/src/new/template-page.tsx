import { useState } from "react";
import type { TerminalState } from "../../../../src/agent/terminal.js";
import type { TemplateReview } from "../../../../src/server/template-maker.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Done, Fold, LINK, Page, PageHeader, Plain, Problem } from "../components/parts.js";
import { type Step, Steps } from "../components/steps.js";
import { NEW_PROJECT, NEW_TEMPLATE } from "../links.js";
import { AgentView } from "../plans/agent-view.js";
import { PlanStack } from "../plans/plan-stack.js";
import { Restrictions, Servers } from "./agreed.js";
import { OwnerFields } from "./owner.js";

/** The name that the server has for the templates that are not in a repo yet. */
const TEMPLATE = "-/template";

export const TemplatePage = ({ plan }: { plan: string | undefined }) => (
  <>
    <Page className="flex-none">
      <PageHeader
        title="New template"
        intro="How your projects start: the stack, the tools, and what must always hold."
      />
    </Page>
    <div className="flex-none border-t border-line" />
    <PlanStack
      repo={TEMPLATE}
      chosen={plan}
      link={(id) => `${NEW_TEMPLATE}/${id}`}
      suggest={(count) => `Template ${count}`}
      noun="template"
    >
      {({ id }) => <TemplateDesk plan={id} />}
    </PlanStack>
  </>
);

function TemplateDesk({ plan }: { plan: number }) {
  const place = `${TEMPLATE}/${plan}`;
  const agent = useLoad<TerminalState>(`plans/${place}/agent`, () => 2);
  const [review, setReview] = useState<TemplateReview>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("write");
  const check = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      setReview(await call<TemplateReview>("new/template/check", "POST", { plan }));
      setStep("rules");
    } catch (error) {
      setReview(undefined);
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const steps: Step[] = [
    {
      id: "write",
      name: "Write",
      note: agent.data?.running ? "Agent is running" : undefined,
      done: !!review,
      content: (
        <>
          {problem && <Problem text={problem} />}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border border-line px-4 py-3">
            <p className="text-quiet">When it is written, let Forge read it. That runs nothing.</p>
            <Button variant={review ? "plain" : "main"} busy={busy} onClick={check}>
              {busy ? "Checking" : "Check the template"}
            </Button>
          </div>
          <AgentView
            place={place}
            state={agent}
            about="Choose an agent of this computer. It asks for whom the template is and what a project gets from it, and writes the files with you. You read them before Forge creates a repo."
          />
        </>
      ),
    },
    {
      id: "rules",
      name: "Rules and files",
      content: review && <Rules review={review} onNext={() => setStep("create")} />,
    },
    {
      id: "create",
      name: "Create",
      content: review && <Create key={review.id} review={review} plan={plan} />,
    },
  ];
  return <Steps steps={steps} current={review ? step : "write"} onStep={setStep} />;
}

/** What each project gets from it. */
function Rules({ review, onNext }: { review: TemplateReview; onNext: () => void }) {
  const { name, description, parent, commands, restrictions, parts, mcp, files } = review;
  return (
    <>
      <h3 className="text-[15px] font-[650]">{name}</h3>
      <p className="mb-4">{description}</p>
      {parent && (
        <p className="mb-4 text-quiet">It extends {parent}. This is what both have together:</p>
      )}
      <Restrictions all={restrictions} />
      {parts.length > 0 && (
        <>
          <p>A plan can choose these parts:</p>
          <ul className="mt-2 mb-5 border-t border-line *:border-b *:border-line *:py-2.5">
            {parts.map((one) => (
              <li key={one.id}>
                {one.id}: {one.description}
              </li>
            ))}
          </ul>
        </>
      )}
      <Servers all={mcp} intro="A plan can choose these MCP servers for the agents of people:" />
      <p className="mb-2 text-quiet">
        Each new project runs these commands on the computer of its person:
      </p>
      <Plain>{commands.join("\n")}</Plain>
      <Fold title={`Files of this template (${files.length})`} className="my-2">
        <Plain>{files.join("\n")}</Plain>
      </Fold>
      <Button variant="main" className="mt-2" onClick={onNext}>
        Go on to create it
      </Button>
    </>
  );
}

function Create({ review, plan }: { review: TemplateReview; plan: number }) {
  const { id, name } = review;
  const [owner, setOwner] = useState(review.owners[0] ?? "");
  const [repo, setRepo] = useState(`${slug(name)}-template`);
  const [hidden, setHidden] = useState(true);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const input = { id, plan, owner, name: repo, private: hidden };
      setDone((await call<{ repo: string }>("new/template/create", "POST", input)).repo);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const isFixed = busy || done !== undefined;
  return (
    <div className="grid gap-4">
      <OwnerFields
        owners={review.owners}
        {...{ owner, hidden }}
        disabled={isFixed}
        onOwner={setOwner}
        onHidden={setHidden}
      />
      <Field label="Name of the repo">
        <Input value={repo} disabled={isFixed} onChange={(event) => setRepo(event.target.value)} />
      </Field>
      {problem && <Problem text={problem} />}
      {done ? (
        <Done>
          {done} is in the list of templates.{" "}
          <a href={NEW_PROJECT} className={LINK}>
            Start a project
          </a>
        </Done>
      ) : (
        <div>
          <Button variant="main" busy={busy} disabled={!repo} onClick={create}>
            {busy ? "Creating" : `Create ${owner}/${repo}`}
          </Button>
        </div>
      )}
    </div>
  );
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "my";
