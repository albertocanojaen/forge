import type { ReactNode } from "react";
import type { Key, Keys } from "../../../../src/github/keys.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import {
  Code,
  Command,
  Loading,
  Out,
  Page,
  PageHeader,
  Problem,
  Section,
} from "../components/parts.js";
import { NotionSection } from "./notion-section.js";

const TOKENS = "https://github.com/settings/personal-access-tokens/new";

/** Where each key is, and how to add one. It has no field for a value. */
export function KeysPage({ repo }: { repo: string }) {
  const { data, error, loading, reload } = useLoad<Keys>(`repos/${repo}/keys`);
  return (
    <Page>
      <PageHeader
        title="Keys"
        intro="Forge looks only if a key is there. It never shows a value, and never asks for one."
      >
        <Button onClick={reload} busy={loading}>
          {loading ? "Checking" : "Check again"}
        </Button>
      </PageHeader>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Looking for the keys</Loading>}
      {data && (
        <>
          <Section title="On GitHub, for the runs">
            <KeyList
              keys={data.github}
              help={({ name }) => <SecretHelp repo={repo} name={name} />}
            />
          </Section>
          <Section title="On this computer, for the agents that you use yourself">
            {data.computer.length === 0 ? (
              <p className="text-quiet">No MCP server of this repo needs a key.</p>
            ) : (
              <KeyList
                keys={data.computer}
                help={({ name }) => (
                  <>
                    <p className="text-quiet">
                      Add this line with your value to the profile of your shell, such as{" "}
                      <Code>~/.bashrc</Code>. Never write the value in the repo. Then open a new
                      terminal, and start <Code>forge ui</Code> and your agent again.
                    </p>
                    <Command>{`export ${name}="YOUR VALUE"`}</Command>
                    {name === "GITHUB_MCP_TOKEN" && (
                      <p>
                        <Out href={TOKENS}>Create a token on GitHub</Out> that can only read the
                        repos that your agent needs.
                      </p>
                    )}
                  </>
                )}
              />
            )}
          </Section>
          <p className="mt-6 text-quiet">
            Forge sees the variables of the terminal where <Code>forge ui</Code> started.
          </p>
        </>
      )}
      <NotionSection />
    </Page>
  );
}

type HelpProps = { repo: string; name: string };

/** How a person gives a key to GitHub. Forge never sees the value. */
export const SecretHelp = ({ repo, name }: HelpProps) => (
  <>
    {name === "COPILOT_GITHUB_TOKEN" ? (
      <p className="text-quiet">
        The runs use the credits of your own Copilot plan.{" "}
        <Out href={TOKENS}>Create a fine-grained token</Out> with your account as the owner. Leave
        the repository access on "Public repositories", also for a private repo, because GitHub
        shows the permission only there. Give it only the account permission "Copilot Requests". A
        classic token does not work. The command asks for the value, and only GitHub gets it.
      </p>
    ) : (
      <p className="text-quiet">
        {name === "FORGE_PROJECT_TOKEN"
          ? "Use a token that can only change your projects."
          : "Use a separate key with a low spending limit."}{" "}
        The command asks for the value, and only GitHub gets it.
      </p>
    )}
    <Command>{`gh secret set ${name} --repo ${repo}`}</Command>
  </>
);

const WORDS = { set: "Set", missing: "Missing", unknown: "Cannot see" } as const;

const KeyList = ({ keys, help }: { keys: Key[]; help: (key: Key) => ReactNode }) => (
  <ul className="border-t border-ink">
    {keys.map((key) => {
      const { name, state, optional, use } = key;
      const bad = state === "missing" && !optional;
      return (
        <li key={name} className="flex items-start gap-4 border-b border-line py-4">
          <Icon
            name={state === "set" ? "check" : bad ? "close" : "warning"}
            className={bad ? "text-bad" : ""}
          />
          <div className="grid min-w-0 flex-1 gap-2">
            <p className="flex flex-wrap justify-between gap-x-4">
              <span className="font-semibold">
                <Code>{name}</Code>
              </span>
              <span className={bad ? "text-bad" : "text-quiet"}>
                {state === "missing" && optional ? "Not set, optional" : WORDS[state]}
              </span>
            </p>
            <p className="text-quiet">{use}</p>
            {state !== "set" && help(key)}
          </div>
        </li>
      );
    })}
  </ul>
);
