import type { Plan } from "./plan.js";

export type Spec = NonNullable<Plan["spec"]>;
export type SpecPart = Spec["parts"][number];

export const specPath = (name: string) => `specs/${name}.md`;

/** What the repo keeps of the goal. A person reads it in a pull request before any story is made. */
export function specText({ brief, spec }: { brief: string; spec: Spec }): string {
  const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n") || "None.";
  const parts = spec.parts.map(({ key, text }) => `### ${key}\n\n${text}`);
  const decisions = spec.decisions.map(({ choice, why }) => `**${choice}**\n  Why: ${why}`);
  return `# Spec: ${spec.name}

## Goal

${brief}

## Parts

Each story covers one of these parts and links to it.

${parts.join("\n\n")}

## Decisions

${list(decisions)}

## Open questions

${list(spec.questions)}
`;
}

/** The parts in the file of the repo, which a person may have changed before the merge. */
export function partsIn(text: string): SpecPart[] {
  const [, section = ""] =
    /^## Parts[ \t]*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text.replaceAll("\r\n", "\n")) ?? [];
  return section
    .split(/^### /m)
    .slice(1)
    .map((part) => {
      const [name = "", ...lines] = part.split("\n");
      return { key: name.trim(), text: lines.join("\n").trim() };
    });
}
