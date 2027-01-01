import { useState } from "react";
import type { DesignState } from "../../../../src/github/design.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import {
  Code,
  Command,
  Empty,
  LINK,
  Loading,
  Page,
  PageHeader,
  Plain,
  Problem,
  Section,
  Text,
} from "../components/parts.js";
import { fileLink, repoLink } from "../links.js";
import { EditDesign } from "./edit-design.js";
import { Examples } from "./examples.js";

/** How the app of a repo looks, which its agents follow. */
export function DesignPage({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<DesignState>(`repos/${repo}/design`);
  /** The kit that a person changes. It stays the same one while the file changes on GitHub. */
  const [edited, setEdited] = useState<DesignState["kit"]>();
  return (
    <Page>
      <PageHeader
        title="Design"
        intro="The colors, type, spacing and corners of this app, and the rules for its screens."
      >
        {data?.kit && !edited && (
          <Button onClick={() => setEdited(data.kit)}>Change the design</Button>
        )}
      </PageHeader>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading shape="text">Reading the design</Loading>}
      {edited ? (
        <EditDesign repo={repo} kit={edited} onClose={() => setEdited(undefined)} />
      ) : (
        data && (data.kit ? <Kit repo={repo} state={data} kit={data.kit} /> : <Start repo={repo} />)
      )}
    </Page>
  );
}

const Start = ({ repo }: { repo: string }) => (
  <Empty text="This repo has no design kit. A kit is two files that every agent follows: the values in design/tokens.css and the rules in design/DESIGN.md. Add the bundle design of the harness, and then start your agent in the repo with this command. It asks what the app is for, and shows you two or three directions to choose from.">
    <Command>/design</Command>
    <Button asChild variant="main">
      <a href={repoLink(repo, "config/harness")}>Open the harness</a>
    </Button>
  </Empty>
);

type KitProps = { repo: string; state: DesignState; kit: NonNullable<DesignState["kit"]> };

const Kit = ({ repo, state: { base, rules }, kit }: KitProps) => (
  <>
    {kit.problems.length > 0 && (
      <Section title="To correct">
        <ul className="border-t border-line">
          {kit.problems.map((problem) => (
            <li key={problem} className="flex items-center gap-3 border-b border-line py-3">
              <Icon name="warning" />
              <span className="min-w-0 wrap-anywhere">
                <Text>{problem}</Text>
              </span>
            </li>
          ))}
        </ul>
      </Section>
    )}
    <Section
      title="Examples"
      aside={
        <a className={LINK} href={fileLink(repo, "design/tokens.css", base.branch)}>
          design/tokens.css
        </a>
      }
    >
      <div className="grid border border-line @lg:grid-cols-2">
        <Examples kit={kit} mode="light" />
        <Examples kit={kit} mode="dark" />
      </div>
    </Section>
    <Section title="Rules">
      {rules ? (
        <Plain>{rules}</Plain>
      ) : (
        <p className="type-body text-quiet">
          There is no <Code>design/DESIGN.md</Code>, so the agents only know the values.
        </p>
      )}
    </Section>
  </>
);
