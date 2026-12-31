import { z } from "zod";
import { type Choice, choiceSchema, type HarnessIndex } from "./harness.js";

/** A team of agents with their skills, which a person takes for a repo in one click. */
export type HarnessTemplate = {
  name: string;
  about: string;
  bundles: Choice["bundles"];
  level?: Choice["level"];
  /** A person saved it on this computer. */
  own?: true;
};

const READY: { name: string; about: string; bundles: string[] }[] = [
  {
    name: "Build and review",
    about: "One agent builds a story, and another one reviews the change.",
    bundles: ["build", "review"],
  },
  {
    name: "Build, fix and prove",
    about:
      "Also finds the cause of bugs, and checks each criterion with an agent that did not build it.",
    bundles: ["build", "fix", "review", "verify"],
  },
  {
    name: "With a security check",
    about:
      "Also looks for holes as an attacker would, and a second agent tries to prove each one wrong.",
    bundles: ["build", "fix", "review", "verify", "security"],
  },
  {
    name: "From the idea to the release",
    about:
      "All agents, with skills for the product, the architecture, the sprints and the release.",
    bundles: [
      ...["product", "architecture", "sprint", "build", "fix"],
      ...["review", "verify", "security", "release", "retro"],
    ],
  },
];

/** One that a person saved. It names the catalog, because another one can have other parts. */
export const ownTemplateSchema = z.strictObject({
  name: z.string(),
  source: choiceSchema.shape.source,
  level: choiceSchema.shape.level,
  bundles: choiceSchema.shape.bundles,
});
export type OwnTemplate = z.infer<typeof ownTemplateSchema>;

/** Only for saving. A later Forge can have a template with a name that a person has already. */
export const newTemplateSchema = ownTemplateSchema.extend({
  name: z
    .string()
    .trim()
    .regex(/^[^\p{Cc}]{1,60}$/u),
  bundles: choiceSchema.shape.bundles.refine((all) => Object.keys(all).length > 0),
});
export const isReadyName = (name: string) =>
  READY.some((one) => one.name.toLowerCase() === name.toLowerCase());

const fits = ({ bundles: known }: Pick<HarnessIndex, "bundles">, names: string[]) =>
  names.every((name) => known.some(({ id }) => id === name));

/** Those of Forge whose parts are all in this catalog. */
export const readyTemplates = (index: Pick<HarnessIndex, "bundles">): HarnessTemplate[] =>
  READY.filter(({ bundles }) => fits(index, bundles)).map(({ bundles, ...one }) => ({
    ...one,
    bundles: Object.fromEntries(bundles.map((id) => [id, { mcps: [] }])),
  }));

/** The saved ones for this catalog, when it still has all of their parts. */
export const ownTemplates = (
  index: Pick<HarnessIndex, "bundles">,
  source: string,
  saved: OwnTemplate[],
): HarnessTemplate[] =>
  saved
    .filter((one) => one.source === source && fits(index, Object.keys(one.bundles)))
    .map(({ name, bundles, level }) => ({
      ...{ name, bundles, about: "Your own template." },
      ...(level && { level }),
      own: true,
    }));
