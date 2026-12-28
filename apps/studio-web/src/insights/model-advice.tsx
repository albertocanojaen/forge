import type { ModelAdvice } from "../../../../src/core/model-advice.js";
import type { AdviceOnModels } from "../../../../src/github/model-advice.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { dayOf } from "../components/models-checked.js";
import { Command, Problem, Section } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";

/** Shows nothing while there is no advice, because too few stories say nothing. */
export function ModelAdviceView({ path }: { path: string }) {
  const { data, error, reload } = useLoad<AdviceOnModels>(path);
  if (error) return <Problem text={error} retry={reload} />;
  if (!data) return null;
  return (
    <>
      {data.oldList && (
        <Section title="The list of models is old">
          <p className="mb-3 max-w-[780px] text-quiet">
            A person last checked the list of models in Forge on {dayOf(data.oldList)}. There can be
            new models and other prices since then. Update Forge with this command, and start it
            again.
          </p>
          <Command>npm install --global @albertocanojaen/forge@beta</Command>
        </Section>
      )}
      {data.problems.map(({ repo, error }) => (
        <Problem key={repo} text={`${repo}: ${error}`} />
      ))}
      {data.cards.length > 0 && (
        <Section title="Advice on models">
          <ul className="grid gap-3">
            {data.cards.map((card) => (
              <Card key={`${card.repo} ${card.part}`} card={card} />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function Card({ card }: { card: ModelAdvice }) {
  const { repo, part, from, to, title, text } = card;
  const { busy, pull, error, send } = useSend(`repos/${repo}/model-advice`);
  return (
    <li className="border border-line p-4">
      <div className="flex items-start justify-between gap-6 @max-md:flex-col @max-md:gap-4">
        <div className="min-w-0">
          <h3 className="font-[650] wrap-anywhere">{title}</h3>
          <p className="mt-1 max-w-[780px] text-quiet wrap-anywhere">{text}</p>
        </div>
        {!pull && (
          <Button
            className="flex-none"
            disabled={busy}
            aria-label={`Open a pull request: ${title}`}
            onClick={() => send({ part, from, to })}
          >
            {busy ? "Opening" : "Open a pull request"}
          </Button>
        )}
      </div>
      {error && <Problem text={error} />}
      {pull && <PullDone pull={pull} />}
    </li>
  );
}
