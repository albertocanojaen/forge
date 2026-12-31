import type { ForgeDevConfig } from "../../../../src/core/edit-config.js";
import type { ChoiceState } from "../../../../src/github/replay.js";
import { useLoad } from "../api.js";
import { Card, Choice } from "../components/form.js";
import { Loading, Text } from "../components/parts.js";

type Props = { repo: string; value: ForgeDevConfig; onChange: (value: ForgeDevConfig) => void };

/** Who takes the setup of a story. ForgeDev has to show first that it saves money. */
export function WhoChooses({ repo, value, onChange }: Props) {
  const { data, error } = useLoad<ChoiceState>(`repos/${repo}/choice`);
  const isOld = data?.isKnown === false;
  const radio = (choice: ForgeDevConfig["choice"]) => ({
    ...{ name: "who-chooses", value: choice, checked: value.choice === choice },
    disabled: isOld,
    onChange: () => onChange({ ...value, choice }),
  });
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 font-semibold">Who chooses the setup of a story</legend>
        <Card
          title="I choose"
          about="The backlog shows what ForgeDev suggests, and you take one. A story that starts without you has the setup above."
          {...radio("me")}
        />
        <Card
          title="Automatic"
          about="ForgeDev chooses for a story that starts without you, with a label or by itself. It stays inside the limits above, and the proof says why. A setup that you choose still counts."
          {...radio("automatic")}
        />
      </fieldset>
      {!data && !error && (
        <Loading shape="text" count={1}>
          Looking at your finished stories
        </Loading>
      )}
      {(data || error) && (
        <p className="max-w-[620px] text-quiet">
          <span className="font-semibold text-ink">Does it save money here?</span>{" "}
          <Text>{data?.verdict ?? error ?? ""}</Text>
        </p>
      )}
      <Choice
        type="checkbox"
        checked={value.trials}
        disabled={isOld}
        onChange={({ target }) => onChange({ ...value, trials: target.checked })}
      >
        Try a cheaper setup on at most 1 of 10 safe stories, so that ForgeDev learns
      </Choice>
      {isOld && (
        <p className="text-quiet">
          The workflow of this repo uses a Forge that does not know these two. Update the commit in
          the workflow first.
        </p>
      )}
    </div>
  );
}
