import type { Config, Runtime } from "./config.js";
import { compare, ENOUGH_TO_LEARN, keepsFailing, type Try, triesWith } from "./experience.js";
import { type Choice, chooseSetup, type RoutedStory, sizeOf } from "./route.js";

type Settings = Parameters<typeof chooseSetup>[1] & Pick<Config, "other_agents">;

/**
 * Which agent does a story, when a person lets ForgeDev choose. `ready` has the agents whose key is
 * there. Like `chooseSetup`, it uses rules and finished stories, and no model.
 */
export function chooseAgent(
  story: RoutedStory,
  settings: Settings,
  tries: Try[],
  ready: Runtime[],
): Choice {
  const usual = chooseSetup(story, settings, tries);
  const size = sizeOf(story, settings);
  // The person trusts the default agent most, so it gets what can go wrong.
  if (size === "careful") return usual;

  const optionOf = (choice: Choice) => ({
    choice,
    tries: triesWith(tries, story.kind, choice.setup.agent),
  });
  const own = optionOf(usual);
  const others = (settings.other_agents ?? [])
    .filter(({ runtime }) => ready.includes(runtime))
    .map((agent) =>
      optionOf(chooseSetup(story, { ...settings, agent, later_rounds: undefined }, tries)),
    )
    .filter(({ tries }) => !keepsFailing(tries));

  const [cheapest] = others
    .flatMap(({ choice, tries }) => {
      const learned = compare(tries, own.tries, ["this agent", "the default one"]);
      const isBetter = learned.enough && learned.better && story.criteria.length <= learned.size;
      return isBetter ? [{ choice, learned }] : [];
    })
    .sort((a, b) => a.learned.usd - b.learned.usd);
  if (cheapest) {
    const { choice, learned } = cheapest;
    return { ...choice, reason: `Of the finished stories of this kind, ${learned.numbers}.` };
  }

  // Only where a mistake is cheap and easy to see. The first one of those with the fewest counts.
  if (size !== "small") return usual;
  const [least] = [own, ...others]
    .filter(({ tries }) => tries.length < ENOUGH_TO_LEARN)
    .sort((a, b) => a.tries.length - b.tries.length);
  if (!least || least === own) return usual;
  return {
    ...least.choice,
    reason: `The story is small and safe, so ForgeDev learns from it: this agent has ${least.tries.length} finished stories of this kind, and a comparison needs ${ENOUGH_TO_LEARN}.`,
  };
}
