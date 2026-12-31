import { z } from "zod";
import { criteriaIn } from "./criteria.js";
import type { WorkItem } from "./work-item.js";

const MOST = 5;
const text = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1));
const answerSchema = z.object({
  questions: z
    .array(
      z.object({
        about: z.array(z.string()).min(1),
        question: text(500),
        options: z.array(text(200)).max(4).default([]),
      }),
    )
    .min(1)
    .max(MOST),
});

/** What tells the agent when to stop before it writes code, instead of a guess. */
export const ASK_RULE = `- Before you change a file, compare the criteria with each other, with the story and with the code that they are about. Stop and ask when two of them cannot both be true, or when one can be read in two ways that a person who uses the result would notice, and nothing in the issue or the repo decides it. Then change no file, and end with only this JSON, with at most ${MOST} questions. "about" has the ids of the criteria, and "options" has up to 4 short answers, the one that you recommend first:
  {"questions":[{"about":["AC1","AC3"],"question":"…?","options":["…","…"]}]}
- A quote after "Message of" and a date in "story" is an answer of a person. It counts more than the rest, so do not ask that again.
- Do not ask about anything else, such as names, texts, how to build it or a detail that a person can change later. There, make the simplest choice that meets the criteria and name it in your answer. Most stories need no question.`;

/** The questions at the end of an answer as text, or nothing when there are none that count. */
export function readQuestions(answer: string, criteria: WorkItem["criteria"]): string | undefined {
  let json: unknown;
  try {
    const start = [...answer.matchAll(/\{\s*"questions"/g)].at(-1)?.index ?? answer.length;
    json = JSON.parse(answer.slice(start, answer.lastIndexOf("}") + 1));
  } catch {
    return undefined;
  }
  const { questions } = answerSchema.safeParse(json).data ?? {};
  const isKnown = (id: string) => criteria.some((one) => one.id === id);
  if (!questions?.every(({ about }) => about.every(isKnown))) return undefined;
  return questions
    .map(({ about, question, options }, i) =>
      [
        `${i + 1}. ${about.join(", ")}: ${question}`,
        ...options.map((option, n) => `   ${"abcd"[n]}) ${option}`),
      ].join("\n"),
    )
    .join("\n\n");
}

/** The criteria that the text of `readQuestions` is about. */
export const askedAbout = (questions: string): string[] => [
  ...new Set(
    [...questions.matchAll(/^\d\. ([^:]+):/gm)].flatMap(([, about = ""]) => criteriaIn(about)),
  ),
];
