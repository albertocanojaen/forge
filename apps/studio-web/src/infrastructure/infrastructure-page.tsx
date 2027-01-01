import type { Environment } from "../../../../src/core/environments.js";
import type { Infrastructure } from "../../../../src/github/environments.js";
import type { Pulse } from "../../../../src/server/pulse.js";
import { useLoad } from "../api.js";
import { Icon, Spinner } from "../components/icon.js";
import {
  Code,
  Empty,
  LINK,
  Loading,
  Out,
  Page,
  PageHeader,
  Problem,
  Section,
} from "../components/parts.js";
import { ago } from "../health/headline.js";

/** What runs where, and what waits for production. */
export function InfrastructurePage({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Infrastructure>(
    `repos/${repo}/infrastructure`,
    // A deployment that runs now ends in some minutes.
    (now) => (now?.environments.some(({ last }) => last?.state === "running") ? 20 : 120),
  );
  return (
    <Page>
      <PageHeader
        title="Infrastructure"
        intro="What runs on each environment, as GitHub knows it from the deployments of this repo."
      />
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading the environments</Loading>}
      {data?.environments.length === 0 && (
        <Empty
          text={
            <>
              This repo has no environments on GitHub, so nothing is deployed from here. A project
              that you make with Forge has workflows for staging and production, and its{" "}
              <Code>docs/DEPLOY.md</Code> says each step. In another repo, give the job that deploys
              an <Code>environment</Code> in its workflow.
            </>
          }
        />
      )}
      {data && data.environments.length > 0 && (
        <>
          <ul className="mt-7 border-t border-ink">
            {data.environments.map((one) => (
              <Row key={one.name} repo={repo} environment={one} />
            ))}
          </ul>
          <Waiting repo={repo} waiting={data.waiting} />
        </>
      )}
    </Page>
  );
}

const Row = ({ repo, environment }: { repo: string; environment: Environment }) => {
  const { name, live, address } = environment;
  return (
    <li className="grid gap-x-6 gap-y-2 border-b border-line py-4 @md:grid-cols-[180px_minmax(0,1fr)]">
      <h2 className="text-[15px] font-[650] wrap-anywhere">{name}</h2>
      <div className="grid min-w-0 gap-2">
        {live ? (
          <p>
            <Commit repo={repo} commit={live.commit} /> is live
            {live.branch && (
              <>
                , from <Code>{live.branch}</Code>
              </>
            )}
            .{" "}
            <span className="text-quiet">
              Deployed {ago(new Date(live.at), new Date())}
              {live.by && ` by ${live.by}`}.
            </span>{" "}
            {live.log && <Out href={live.log}>Log</Out>}
          </p>
        ) : (
          <p>Nothing runs here yet, as far as GitHub knows.</p>
        )}
        <Last repo={repo} last={environment.last} />
        {live && <Address repo={repo} name={name} address={address} />}
      </div>
    </li>
  );
};

const Commit = ({ repo, commit }: { repo: string; commit: string }) => (
  <Out href={`https://github.com/${repo}/commit/${commit}`}>
    <Code>{commit.slice(0, 7)}</Code>
  </Out>
);

/** The newest deployment, when it did not become the live one. */
function Last({ repo, last }: { repo: string; last: Environment["last"] }) {
  if (!last) return null;
  const { state, step, commit, at, log } = last;
  const version = <Commit repo={repo} commit={commit} />;
  const text = {
    running: <>{version} is being deployed now.</>,
    waiting: <>{version} waits until somebody approves it on GitHub.</>,
    failed: (
      <>
        The deployment of {version} failed
        {step && (
          <>
            {" "}
            in the step <Code>{step}</Code>
          </>
        )}
        .
      </>
    ),
    nothing: (
      <>
        The newest run, for {version}, went well but deployed nothing. Its log says what is missing.
      </>
    ),
  }[state];
  return (
    <p className="flex items-start gap-3">
      {state === "running" ? (
        <Spinner />
      ) : (
        <Icon
          name={state === "failed" ? "close" : "warning"}
          {...(state === "failed" && { className: "text-bad" })}
        />
      )}
      <span className="min-w-0 wrap-anywhere">
        {text} <span className="text-quiet">{ago(new Date(at), new Date())}.</span>{" "}
        {log && <Out href={log}>Log</Out>}
      </span>
    </p>
  );
}

type AddressProps = { repo: string; name: string; address: string | undefined };

function Address({ repo, name, address }: AddressProps) {
  const { data } = useLoad<Pulse>(
    `repos/${repo}/infrastructure/${encodeURIComponent(name)}/pulse`,
    () => 60,
    address !== undefined,
  );
  if (!address?.startsWith("https://")) {
    return (
      <p className="text-quiet">
        GitHub has no address for it. Give the <Code>environment</Code> in the workflow a{" "}
        <Code>url</Code>, and Forge shows if the app answers.
      </p>
    );
  }
  return (
    <p className="flex items-start gap-3">
      {data?.state === "answers" && <Icon name="check" />}
      {data?.state === "silent" && <Icon name="close" className="text-bad" />}
      <span className="min-w-0 wrap-anywhere">
        <a href={address} target="_blank" rel="noreferrer" className={LINK}>
          {address}
        </a>{" "}
        {data?.state === "answers" && "answers."}
        {data?.state === "silent" && (
          <>
            does not work. {data.why} Forge saw it first at {new Date(data.since).toLocaleString()}.
          </>
        )}
        {data?.state === "unknown" && (
          <span className="text-quiet">Forge asks only public addresses.</span>
        )}
      </span>
    </p>
  );
}

function Waiting({ repo, waiting }: { repo: string; waiting: Infrastructure["waiting"] }) {
  if (!waiting) return null;
  const { from, changes, more } = waiting;
  return (
    <Section title={`Not in ${from} yet`}>
      {changes.length === 0 ? (
        <p className="text-quiet">Everything that is merged is there.</p>
      ) : (
        <ul className="border-t border-line">
          {changes.map(({ title, pull }) => (
            <li key={pull} className="border-b border-line py-3 wrap-anywhere">
              <Out href={`https://github.com/${repo}/pull/${pull}`}>{title}</Out>{" "}
              <span className="text-quiet">#{pull}</span>
            </li>
          ))}
        </ul>
      )}
      {more && <p className="mt-3 text-quiet">There are more. GitHub names only the first 250.</p>}
    </Section>
  );
}
