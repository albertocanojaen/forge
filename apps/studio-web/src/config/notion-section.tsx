import { useState } from "react";
import type { Connection } from "../../../../src/agent/connections.js";
import { call, messageOf, queries, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { LINK, Loading, Problem, Section } from "../components/parts.js";

const PATH = "connections";
/** The only pages outside GitHub that this page has a link to, whatever the agent prints. */
const LOGIN_PAGES = "https://mcp.notion.com/";
type Answer = { connections: Connection[] };

/** The logins to Notion of the agents on this computer. They are the same for every repo. */
export function NotionSection() {
  const { data, error, reload } = useLoad<Answer>(PATH, (now) =>
    now?.connections.some(({ login }) => login) ? 2 : 0,
  );
  return (
    <Section title="Notion, for the agents that you use yourself">
      <p className="mb-4 text-quiet">
        An agent that is connected can read your pages, and also write there with your rights. The
        agent keeps the login for all your projects, and Forge never sees it. The runs do not use
        it.
      </p>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading count={2}>Asking the agents of this computer</Loading>}
      {data?.connections.length === 0 && (
        <p className="text-quiet">Codex and Claude Code are not installed on this computer.</p>
      )}
      {data && data.connections.length > 0 && (
        <ul className="border-t border-ink">
          {data.connections.map((one) => (
            <Row key={one.agent} one={one} />
          ))}
        </ul>
      )}
    </Section>
  );
}

const WORDS = {
  connected: "Connected",
  login: "Needs a login",
  missing: "Not added yet",
  unknown: "Cannot see",
} as const;

function Row({ one }: { one: Connection }) {
  const { agent, name, state, login, problem } = one;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  async function connect() {
    setSending(true);
    setError(undefined);
    try {
      queries.setQueryData([PATH], await call<Answer>(PATH, "POST", { agent }));
    } catch (reason) {
      setError(messageOf(reason));
    }
    setSending(false);
  }
  const wrong = error ?? (login ? undefined : problem);
  return (
    <li className="flex items-start gap-4 border-b border-line py-4">
      <Icon name={state === "connected" ? "check" : "warning"} />
      <div className="grid min-w-0 flex-1 gap-2">
        <p className="flex flex-wrap justify-between gap-x-4">
          <span className="font-semibold">{name}</span>
          <span className="text-quiet" aria-live="polite">
            {login ? "Waiting for you" : WORDS[state]}
          </span>
        </p>
        {login && (
          <p className="text-quiet">
            Approve it in the browser within five minutes.{" "}
            {login.url?.startsWith(LOGIN_PAGES) && (
              <>
                If nothing opened:{" "}
                <a href={login.url} target="_blank" rel="noreferrer" className={LINK}>
                  Open the page of Notion
                </a>
              </>
            )}
          </p>
        )}
        {state === "unknown" && (
          <p className="text-quiet">
            {name} did not say if it is connected, or it uses Notion in another way.
          </p>
        )}
        {wrong && <Problem text={wrong} />}
        {(state === "login" || state === "missing") && (
          <Button onClick={connect} busy={sending || Boolean(login)} className="justify-self-start">
            {login ? "Connecting" : "Connect"}
          </Button>
        )}
      </div>
    </li>
  );
}
