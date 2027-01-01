import type { AgentRun } from "../core/agent-run.js";
import { addCosts, type Cost, costOf, costText, type RunCost, writeCosts } from "../core/cost.js";
import { type CriterionResult, matchCriteria } from "../core/criteria.js";
import { codeBlock } from "../core/failure.js";
import type { FixedValue } from "../core/fixed-values.js";
import type { LocalNote } from "../core/local-note.js";
import { compareTools } from "../core/pilot.js";
import { REVIEW_PROBLEMS, type Review } from "../core/review.js";
import { MAX_RECORDS, type RunRecord, type Tools, writeRecords } from "../core/run-record.js";
import { type Screenshots, SKIP_REASONS } from "../core/screenshots.js";
import { TEST_PROBLEMS, type TestResults } from "../core/test-report.js";
import type { WorkItem } from "../core/work-item.js";

/** The last line of the comment. People do not see it, and Forge finds its comment by it. */
export const PROOF_MARKER = "<!-- forge:proof -->";
/** Everything of Forge that a program reads back is before this line, except the costs at the end. */
export const ANSWER = "**The agent says, and Forge did not check it:**";
/** GitHub takes 65,536 characters. */
const MAX_COMMENT = 60_000;

/** Where the tests ran. Only one of the two, so nobody can take one for the other. */
type InCi = {
  local?: undefined;
  /** The commit that was tested. */
  commit: string;
  runUrl: string;
  /** Pages of the artifacts, or `undefined` when there is none. */
  resultsUrl: string | undefined;
  screenshotsUrl: string | undefined;
  /** No agent worked in this run. It only ran the tests of a commit that was there. */
  verifyOnly?: boolean;
  /** For work that a person published from a computer. */
  sources?: {
    /** What that computer said, which is no proof. */
    local: LocalNote;
    /** The newest commit of the pull request now. */
    head: string;
  };
};
type OnThisComputer = {
  local: {
    repository: string;
    issue: number;
    run: number;
    baseSha: string;
    /** SHA-256 of the patch and of the environment. */
    patch: string;
    fingerprint: string;
    /** What is wrong with the results, so that they do not count. */
    problem?: string | undefined;
  };
};
export type Proof = (InCi | OnThisComputer) & {
  criteria: WorkItem["criteria"];
  results: TestResults;
  /** `undefined` when the list is missing or broken. That is not the same as no screenshots. */
  screenshots: Screenshots | undefined;
  /** `undefined` when `run.json` is missing or broken. */
  run: Pick<AgentRun, "costUsd" | "costIncomplete" | "durationMs" | "fixed_values"> | undefined;
  /** The last words of the agent, already cleaned and short. Untrusted text. */
  answer?: string | undefined;
  /** `undefined` when the repo did not ask for one. */
  review?: Review | undefined;
  /** Of all runs of this story, with this one. */
  costs?: RunCost[];
  /** What each agent of those runs did. Only together with `costs`. */
  records?: RunRecord[];
  /** Only when the agent worked on it more than once. */
  rounds?: {
    /** The one that this proof is about. */
    shown: number;
    /** A later one that ended without a result. */
    stopped: number | undefined;
    /** Of all rounds, with their reviews. */
    cost: Cost;
    /** What the last round did not solve. Untrusted text. */
    open: string[];
  };
  /** What ForgeDev decided by itself, and why. */
  decision?: string | undefined;
  /** The model and effort of the first round, when it was a trial of a cheaper setup. */
  trial?: { model: string; effort?: string | undefined } | undefined;
  /** When a round with the stronger setup did not start, because too little money was left. */
  short?: boolean;
};

/** How much to show: names in one list, characters in one text, rows, and runs in the hidden line. */
type Limit = { names: number; characters: number; rows: number; records: number };

// The first one that fits is used. The last one always fits.
const LIMITS: Limit[] = [
  { names: 20, characters: 300, rows: 300, records: MAX_RECORDS },
  { names: 5, characters: 150, rows: 300, records: MAX_RECORDS },
  { names: 1, characters: 80, rows: 300, records: MAX_RECORDS },
  { names: 0, characters: 20, rows: 250, records: 10 },
];

/** Before the list of the commands of `app.checks`. `readProof` finds them by it. */
export const OPEN_CHECKS = "**Checks that did not go well.**";

const STATUS = { proven: "✅ proven", failed: "❌ failed", no_proof: "⚠️ no proof" };

/** The comment on the pull request: one row per criterion, and what a person needs to judge it. */
export function proofComment(proof: Proof): string {
  const rows = matchCriteria(proof.criteria, proof.results, proof.screenshots?.saved ?? []);
  let comment = "";
  for (const limit of LIMITS) {
    comment = render(proof, rows, limit);
    if (comment.length <= MAX_COMMENT) break;
  }
  return comment;
}

function render(proof: Proof, rows: CriterionResult[], limit: Limit): string {
  const { screenshots } = proof;
  const noScreenshot = screenshots?.complete ? "none" : "unknown";
  const hidden = rows.slice(limit.rows);
  // HTML and not Markdown, because no text can end a cell of it once "<" and "&" are escaped. It
  // must not have an empty line, which would end the HTML.
  const table = [
    "<table>",
    `<tr><th>Criterion</th><th>Status</th><th>Tests</th><th>Screenshots</th>${proof.review ? "<th>Review</th>" : ""}</tr>`,
    ...rows.slice(0, limit.rows).map((row) => {
      const cells = [
        `${plain(row.id, 20)} ${plain(row.text, limit.characters)}`,
        STATUS[row.status],
        testNames(row, proof.results, limit) || "none",
        names(row.screenshots, limit) || noScreenshot,
        ...(proof.review ? [verdictOf(row.id, proof.review, limit)] : []),
      ];
      return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
    }),
    "</table>",
  ].join("\n");
  const count = (status: CriterionResult["status"]) =>
    hidden.filter((row) => row.status === status).length;
  return [
    proof.local && aboutPlace(proof.local),
    !proof.local &&
      proof.verifyOnly &&
      "**CI ran the tests of this commit again.** No agent worked in this run.",
    table,
    hidden.length > 0 &&
      `**${hidden.length} more criteria do not fit here:** ${count("failed")} failed, ${count("no_proof")} without proof, ${count("proven")} proven.`,
    "**Proven** means that a new test with this id passed. Those from before this story do not count. It does not mean that a person checked it, or that the test is a good one.",
    aboutSources(proof, rows, limit),
    aboutTests(proof),
    aboutChecks(proof, limit),
    aboutPackages(proof, limit),
    aboutDesign(proof.run?.fixed_values ?? [], limit),
    aboutScreenshots(proof, limit),
    aboutReview(proof.review),
    (proof.local || !proof.verifyOnly) && aboutRun(proof.run),
    proof.decision &&
      `**Setup without a person:** ${proof.decision} \`forgedev.choice\` in \`forge.yml\` allows it.`,
    proof.trial && aboutTrial(proof.trial),
    aboutRounds(proof.rounds, limit),
    proof.short &&
      "**No stronger round:** something is still open, but less money was left than this round cost, so the stronger setup in `later_rounds` did not start. A person has to look now. To give it more, raise `agent.max_usd` in `forge.yml` or make the story smaller, and run again.",
    aboutStory(proof.costs),
    aboutSource(proof),
    proof.answer && `${ANSWER}\n\n${codeBlock(proof.answer)}`,
    proof.costs && writeRecords(proof.records ?? [], limit.records),
    proof.costs && writeCosts(proof.costs),
    // Only the proof of CI has it, so no program takes the other one for it.
    !proof.local && PROOF_MARKER,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** First, because everything after it looks like the proof of CI. */
const aboutPlace = ({ problem }: OnThisComputer["local"]) =>
  [
    "**Local evidence, not from CI.** These tests ran in a worker on the computer of a person. No CI ran on this patch, so nothing here says that CI goes well.",
    problem && `**The results do not count:** ${problem}`,
  ]
    .filter(Boolean)
    .join("\n\n");

function aboutSource(proof: Proof): string {
  if (proof.local) {
    const { repository, issue, run, baseSha, patch, fingerprint } = proof.local;
    return [
      `Source: story ${issue} of \`${repository}\`, local run ${run}`,
      `Base commit: ${baseSha}`,
      `Patch (SHA-256): \`${patch}\``,
      `Environment (SHA-256): \`${fingerprint}\``,
    ].join("\n\n");
  }
  const { commit, runUrl, resultsUrl, screenshotsUrl } = proof;
  const links = [
    `[Open the run](${runUrl})`,
    ...(resultsUrl ? [`[All test results](${resultsUrl})`] : []),
    ...(screenshotsUrl ? [`[All screenshots](${screenshotsUrl})`] : []),
  ];
  return `Tested commit: ${commit}\n\n${links.join(" · ")}`;
}

const IN_WORDS = { proven: "proven", failed: "failed", no_proof: "without proof" };

/** Compares both places. The status in the table is always the one of CI. */
/** The same patch can end in another way with other tools, so a person has to see them. */
function aboutTools(here: Tools | undefined, ci: Tools | undefined): string {
  const lines = compareTools(here, ci).map(({ name, here, ci, same }) => {
    const verdict =
      same === null
        ? "nobody knows if they are the same"
        : same
          ? "same"
          : "<strong>different</strong>";
    return `<li>${name}: ${ci} in CI, ${here} on the computer (${verdict})</li>`;
  });
  return `Tools of the two:\n\n<ul>\n${lines.join("\n")}\n</ul>`;
}

function aboutSources(
  proof: Proof,
  rows: CriterionResult[],
  { rows: most }: Limit,
): string | undefined {
  if (proof.local || !proof.sources) return undefined;
  const { commit, sources } = proof;
  const { local, head } = sources;
  const here = new Map(local.criteria.map(({ id, status }) => [id, status]));
  const other = rows.filter(({ id, status }) => here.get(id) !== status);
  const list = other.slice(0, most).map(({ id, status }) => {
    const said = here.get(id);
    return `<li>${id}: ${IN_WORDS[status]} in CI, ${said ? IN_WORDS[said] : "not known"} on the computer</li>`;
  });
  const about =
    local.commit !== commit
      ? `The computer of a person tested commit ${local.commit}, which is another one, so only CI says something about this commit.`
      : other.length === 0
        ? "CI found the same for each criterion as the computer of the person who published this commit."
        : "CI and the computer of the person who published this commit do not agree. The table has the result of CI, and that one counts.";
  return [
    `**Two sources:** ${about}`,
    local.commit === commit && list.length > 0 && ["<ul>", ...list, "</ul>"].join("\n"),
    local.commit === commit && aboutTools(local.tools, proof.results.tools),
    head === commit
      ? `Newest commit of the pull request: ${head}, the one that was tested.`
      : `**Out of date:** the newest commit of the pull request is ${head}, and CI did not test that one.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Where a person reads more. */
const logOf = ({ local }: Proof) =>
  local ? "the file `output.log` of the local run" : "the log of `verify` in the run";

function aboutTests(proof: Proof): string {
  const { results } = proof;
  if ("problem" in results) {
    return `**There are no test results, so nothing counts as proven.** ${TEST_PROBLEMS[results.problem]} Read ${logOf(proof)}.`;
  }
  const { passed, failed, skipped } = results.report;
  const title = failed > 0 ? "Tests failed" : passed > 0 ? "Tests" : "No test passed";
  return `**${title}:** ${failed} failed, ${passed} passed, ${skipped} skipped.`;
}

function aboutChecks(proof: Proof, limit: Limit): string | undefined {
  const { checks } = proof.results;
  if (!checks) return undefined;
  const open = checks.filter(({ status }) => status !== "passed");
  if (open.length === 0) return `**Checks:** all ${checks.length} went well.`;
  const items = open.map(({ command, status }) => {
    const what = status === "failed" ? "❌ failed" : "⚠️ did not finish, so nobody knows";
    return `<li>${plain(command, limit.characters)}: ${what}</li>`;
  });
  return [
    `${OPEN_CHECKS} The criteria above are only about the tests, so solve this before you merge. ${logOf(proof).replace("the", "The")} says more.`,
    ["<ul>", ...items, "</ul>"].join("\n"),
  ].join("\n\n");
}

/** What the agent added runs in the product, so a person has to see each one before the merge. */
function aboutPackages(proof: Proof, limit: Limit): string | undefined {
  const { packages } = proof.results;
  if (!packages) return undefined;
  const shown = packages.slice(0, limit.rows);
  const items = shown.map(({ name, version, folder, before }) => {
    const where = folder ? plain(folder, limit.characters) : "the root of the repo";
    const old = before === undefined ? "" : `, before ${plain(before, 40)}`;
    return `<li>${plain(name, 214)} ${plain(version, 40)} in ${where}${old}</li>`;
  });
  return [
    "**New packages in this story.** Look at each one before you merge: is it the right one, and does the project need it?",
    ["<ul>", ...items, "</ul>"].join("\n"),
  ].join("\n\n");
}

/** Only a hint. A person can want a color that the design does not have. */
function aboutDesign(fixed: FixedValue[], limit: Limit): string | undefined {
  if (fixed.length === 0) return undefined;
  const items = fixed.map(
    ({ file, value }) =>
      `<li>${plain(file, limit.characters)}: ${plain(value, limit.characters)}</li>`,
  );
  return [
    "**Colors or fonts that the design of this app does not have.** The screens take them from `design/tokens.css`, so look if these are right:",
    ["<ul>", ...items, "</ul>"].join("\n"),
  ].join("\n\n");
}

function aboutScreenshots(proof: Proof, limit: Limit): string {
  const { screenshots } = proof;
  if (!screenshots) {
    return "**Screenshots:** unknown, because the list of them is missing or not valid.";
  }
  const { saved, skipped, complete } = screenshots;
  const notes = [
    ...(complete ? [] : ["Forge could not look at all files, so some may be missing here."]),
    ...(saved.length > 0 && !proof.local && !proof.screenshotsUrl
      ? ["The files could not be uploaded, so there are only names."]
      : []),
  ];
  const lines = notes.length > 0 ? [`**Screenshots:** ${notes.join(" ")}`] : [];
  if (skipped.length > 0) {
    const items = skipped.slice(0, limit.names).map(({ file, reason }) => {
      const why = SKIP_REASONS[reason].replace(/`([^`]+)`/g, "<code>$1</code>");
      return `<li>${plain(file, limit.characters)}: ${why}</li>`;
    });
    const more = skipped.length - items.length;
    if (more > 0) items.push(`<li>${more} more, named in the file with the test results</li>`);
    lines.push(["<p>Skipped screenshots:</p>", "<ul>", ...items, "</ul>"].join("\n"));
  }
  return lines.join("\n\n");
}

/** What the second agent says, which never changes the status that the tests give. */
function verdictOf(id: string, { result }: Review, limit: Limit): string {
  const found = "verdicts" in result && result.verdicts.find((verdict) => verdict.id === id);
  if (!found) return "👤 needs a person";
  const mark = found.verdict === "accepted" ? "✅ accepted" : "❌ not accepted";
  return `${mark}<br>${plain(found.reason, limit.characters)}`;
}

function aboutReview(review: Proof["review"]): string | undefined {
  if (!review) return undefined;
  const { result } = review;
  const about =
    "problem" in result
      ? `It needs a person. ${REVIEW_PROBLEMS[result.problem]}`
      : "A second agent read the changes, the tests and the screenshots, and not what the first one said. It can be wrong too.";
  return `**Review:** ${about} **Estimated cost:** ${costText(costOf(review))}.`;
}

const aboutTrial = ({ model, effort }: NonNullable<Proof["trial"]>) =>
  `**This was a trial.** The first round had a cheaper setup than usual, ${plain(model, 100)}${effort ? ` with ${effort} effort` : ""}, so that ForgeDev learns when it is good enough. Later rounds have the usual one. \`forgedev.trials\` in \`forge.yml\` allows it.`;

function aboutRounds(rounds: Proof["rounds"], limit: Limit): string | undefined {
  if (!rounds) return undefined;
  const { shown, stopped, cost, open } = rounds;
  const lines = [
    `**Rounds:** this is the result of round ${shown}.${stopped ? ` Round ${stopped} stopped, so its changes are not here. Read its log in the run.` : ""} All rounds with their reviews cost ${costText(cost)}.`,
  ];
  if (open.length > 0) {
    const items = open.slice(0, limit.names).map((one) => `<li>${plain(one, 300)}</li>`);
    const more = open.length - items.length;
    if (more > 0) items.push(`<li>${more} more</li>`);
    lines.push(
      ["<p>A person has to look at what is still open:</p>", "<ul>", ...items, "</ul>"].join("\n"),
    );
  }
  return lines.join("\n\n");
}

/** What all runs of the story cost, when there was more than this one. */
function aboutStory(costs: RunCost[] = []): string | undefined {
  if (costs.length < 2) return undefined;
  return `**This story so far:** ${costText(addCosts(costs))} in ${costs.length} runs, with the reviews.`;
}

function aboutRun(run: Proof["run"]): string {
  const seconds = Math.round((run?.durationMs ?? 0) / 1_000);
  // A run that gives a proof always costs something, so 0 only means that nobody knows it.
  const cost = run?.costUsd ? costOf(run) : costOf(undefined);
  const duration = run ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : "unknown";
  return `**Time of the agent:** ${duration}. **Estimated cost:** ${costText(cost)}.`;
}

/** The tests of a criterion, first the ones that failed, with a mark that no name can fake. */
function testNames({ id, tests }: CriterionResult, results: TestResults, limit: Limit): string {
  const all = "report" in results ? results.report.tests : [];
  const failed = new Set(
    all.flatMap(({ name, status, criteria }) =>
      status === "failed" && criteria.includes(id) ? [name] : [],
    ),
  );
  const sorted = [
    ...tests.filter((name) => failed.has(name)),
    ...tests.filter((name) => !failed.has(name)),
  ];
  return names(sorted, limit, (name) => (failed.has(name) ? "❌ " : ""));
}

function names(all: string[], limit: Limit, mark = (_name: string) => ""): string {
  const shown = all
    .slice(0, limit.names)
    .map((name) => `${mark(name)}${plain(name, limit.characters)}`);
  const more = all.length - shown.length;
  return [...shown, ...(more > 0 ? [`${more} more`] : [])].join("<br>");
}

/**
 * Untrusted text for HTML, on one line and without characters that nobody sees. In `<code>` GitHub
 * does not act on mentions, issue numbers or links.
 */
function plain(text: string, characters: number): string {
  const visible = text
    .replace(/\s+/g, " ")
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
    .trim();
  if (!visible) return "(a name without visible characters)";
  const all = [...visible];
  const short = all.length > characters ? `${all.slice(0, characters).join("")}…` : visible;
  return `<code>${short.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</code>`;
}
