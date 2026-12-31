import type { Runtime } from "../../../../src/core/config.js";
import type { Keys } from "../../../../src/github/keys.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { Code, Problem } from "../components/parts.js";
import { AGENTS } from "../settings/agent-fields.js";
import { SecretHelp } from "./keys-page.js";

type Props = {
  repo: string;
  runtime: Runtime;
  /** Right before a start, where only a key that is surely missing matters. */
  isStart?: boolean;
};

/** Without its key every run of an agent fails, so a person hears it before that. */
export function AgentKey({ repo, runtime, isStart = false }: Props) {
  const { data, error, loading, reload } = useLoad<Keys>(`repos/${repo}/keys?agent=${runtime}`);
  const [key] = data?.github ?? [];
  if (error && !isStart) return <Problem text={error} retry={reload} />;
  if (!key || key.state === "set" || (isStart && key.state !== "missing")) return null;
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
