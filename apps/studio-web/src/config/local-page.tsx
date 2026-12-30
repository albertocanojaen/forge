import { useState } from "react";
import type { LocalState } from "../../../../src/local/desk.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Choice, Field, Input } from "../components/form.js";
import { Icon } from "../components/icon.js";
import { LINK, Loading, Page, PageHeader, Problem, Section, Text } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { BACKGROUND } from "../links.js";
import { AloneView } from "./alone.js";

export const localPath = (repo: string) => `repos/${repo}/local`;
export const useLocal = (repo: string, enabled = true) =>
  useLoad<LocalState>(localPath(repo), () => 20, enabled);

const NAMES: Record<LocalState["checks"][number]["id"], string> = {
  ...{ runtime: "Agent of this repo", limit: "Limit", grant: "Permission" },
  ...{ isolation: "Worker", disk: "Disk", agent: "Claude Code", key: "Key of the model" },
  toolchain: "Tools of the tests",
};
const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { dateStyle: "medium" });

/** What this computer has and misses. The page Background starts the service. */
export const LocalChecks = ({ state }: { state: LocalState }) => (
  <ul className="border-t border-ink">
    {[
      ...state.checks.map((check) => ({ ...check, name: NAMES[check.id] })),
      state.service
        ? { id: "service", name: "Service", found: "it runs, and does the work" }
        : { id: "service", name: "Service", problem: "It does not run, and it does the work." },
    ].map(({ id, name, problem, ...rest }) => (
      <li key={id} className="flex items-start gap-3 border-b border-line py-3">
        <Icon name={problem ? "close" : "check"} className={problem ? "text-bad" : ""} />
        <div className="min-w-0 wrap-anywhere">
          <span className="font-semibold">{name}</span>
          <span className="sr-only">{problem ? " is missing" : " is ready"}</span>
          <p className={`first-letter:uppercase ${problem ? "whitespace-pre-line" : "text-quiet"}`}>
            <Text>{problem ?? ("found" in rest ? rest.found : "")}</Text>{" "}
            {id === "service" && problem && (
              <a href={BACKGROUND} className={LINK}>
                Start it on the page Background
              </a>
            )}
          </p>
        </div>
      </li>
    ))}
  </ul>
);

/** Where the stories of a repo can run. Only CI, until a person allows this computer. */
export function LocalPage({ repo }: { repo: string }) {
  const { data, error, reload } = useLocal(repo);
  return (
    <Page>
      <PageHeader
        title="Where stories run"
        intro="Stories run in CI. When you allow it here, you can also choose this computer for a story."
      />
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading count={2}>Looking at this computer</Loading>}
      {data && (
        <>
          <dl className="mt-7 border-t border-ink">
            <Place name="In CI" state="Always">
              GitHub Actions runs the story. Its checks are proof for everybody.
            </Place>
            <Place name="On this computer" state={data.grant ? "Allowed" : "Not allowed"}>
              {data.grant
                ? `At most $${data.grant.usd} for one run, since ${day(data.grant.since)}. You choose it for each story.`
                : "Nothing of this repo runs here."}
            </Place>
          </dl>
          <Section title="This computer">
            <LocalChecks state={data} />
          </Section>
          <Permission key={data.grant?.since} repo={repo} state={data} />
          {data.grant && <AloneView repo={repo} />}
        </>
      )}
    </Page>
  );
}

const Place = (props: { name: string; state: string; children: string }) => (
  <div className="flex items-start justify-between gap-6 border-b border-line py-3">
    <dt className="min-w-0">
      <span className="font-semibold">{props.name}</span>
      <span className="block text-quiet">{props.children}</span>
    </dt>
    <dd className="flex-none font-[650]">{props.state}</dd>
  </div>
);

function Permission({ repo, state }: { repo: string; state: LocalState }) {
  const { grant, needs, checks } = state;
  const [dollars, setDollars] = useState(grant?.usd ?? needs ?? 5);
  const [hasRead, setRead] = useState(false);
  const [busy, setBusy] = useState<"on" | "off">();
  const [problem, setProblem] = useState<string>();
  // Another limit helps against a limit that is too low, but not against another agent.
  const unfit = checks.find(({ id, problem }) => id === "runtime" && problem);
  const change = async (name: "on" | "off", action: () => Promise<string>) => {
    setBusy(name);
    setProblem(undefined);
    try {
      notify(await action());
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
    }
  };
  const allow = async () => {
    await call(localPath(repo), "PUT", { max_usd: dollars, confirmed: true });
    return grant ? "The limit is saved." : "You can choose this computer for a story now.";
  };
  const forbid = async () => {
    const { stopped } = await call<{ stopped: number[] }>(localPath(repo), "DELETE");
    const runs = stopped.length === 1 ? "1 run" : `${stopped.length} runs`;
    return `Stories run only in CI now.${stopped.length > 0 ? ` ${runs} stopped.` : ""}`;
  };
  return (
    <Section title={grant ? "Change it" : "Allow this computer"}>
      <form
        className="grid max-w-[620px] gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          change("on", allow);
        }}
      >
        {!grant && (
          <ul className="grid list-disc gap-1.5 pl-5">
            <li>
              The text of an issue goes to a model. Somebody who can write issues can try to steer
              it.
            </li>
            <li>The model service gets the source code of the repo, and the story.</li>
            <li>
              The agent works in a worker without your files, your logins and the network. It gets
              only the key of the model.
            </li>
            <li>Each run costs money of that key, up to the limit.</li>
          </ul>
        )}
        <Field
          label="Most for one run, in dollars"
          hint={needs && `With its later rounds and reviews, a run of this repo can use $${needs}.`}
          className="max-w-[372px]"
        >
          <Input
            type="number"
            min={0.01}
            max={10_000}
            step="any"
            required
            value={dollars || ""}
            onChange={({ target }) => setDollars(target.valueAsNumber || 0)}
          />
        </Field>
        {!grant && (
          <Choice
            type="checkbox"
            checked={hasRead}
            onChange={({ target }) => setRead(target.checked)}
          >
            I read this, and allow it for {repo}
          </Choice>
        )}
        {problem && <Problem text={problem} />}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant={grant ? "plain" : "main"}
            busy={busy === "on"}
            disabled={!!busy || !!unfit || !(grant || hasRead)}
          >
            {grant ? "Save the limit" : "Allow this computer"}
          </Button>
          {grant && (
            <Button busy={busy === "off"} disabled={!!busy} onClick={() => change("off", forbid)}>
              Run only in CI
            </Button>
          )}
        </div>
        {grant && (
          <p className="text-quiet">
            "Run only in CI" stops what waits or works here. A patch that is ready stays.
          </p>
        )}
      </form>
    </Section>
  );
}
