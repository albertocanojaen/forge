import type { LocalRun } from "../../../../src/local/desk.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Spinner } from "../components/icon.js";
import { Section } from "../components/parts.js";
import { Signal } from "../components/sidebar.js";
import { localPath } from "../config/local-page.js";
import { localRunLink } from "../links.js";

type Look = { word: string; isWorking?: boolean; needsYou?: boolean };
const WORK = { isWorking: true };
const YOU = { needsYou: true };
const LOOKS: Record<LocalRun["state"], Look> = {
  queued: { word: "Waits for the service" },
  implementing: { word: "The agent works", ...WORK },
  interrupted: { word: "Interrupted", ...YOU },
  candidate: { word: "Not tested yet", ...YOU },
  verifying: { word: "Running the tests", ...WORK },
  verified: { word: "Ready to read", ...YOU },
  reviewing: { word: "A second agent reads it", ...WORK },
  publishing: { word: "Opening the pull request", ...WORK },
  published: { word: "Published" },
  failed: { word: "Failed" },
  cancelled: { word: "Ended" },
};
export const lookOf = ({ state, isLeft }: LocalRun): Look =>
  isLeft && LOOKS[state].isWorking ? { word: "Stopped in the middle", ...YOU } : LOOKS[state];

export const useLocalRuns = (repo: string) =>
  useLoad<{ runs: LocalRun[] }>(`${localPath(repo)}/runs`, (found) =>
    found?.runs.some((run) => run.state === "queued" || lookOf(run).isWorking) ? 3 : 15,
  );

/** The newest run on this computer for each story. */
export function LocalRuns({ repo, showRepo = false }: { repo: string; showRepo?: boolean }) {
  const { data } = useLocalRuns(repo);
  const runs = (data?.runs ?? []).filter(
    ({ issue }, i, all) => all.findIndex((one) => one.issue === issue) === i,
  );
  if (runs.length === 0) return null;
  return (
    <Section title={showRepo ? `On this computer, ${repo}` : "On this computer"}>
      <ul className="border-t border-ink">
        {runs.slice(0, 20).map((run) => {
          const { word, isWorking, needsYou } = lookOf(run);
          const title = run.title ?? `Story #${run.issue}`;
          return (
            <li
              key={run.run}
              className="flex min-h-19 items-center gap-6 border-b border-line py-2.5 @max-md:flex-wrap @max-md:gap-3"
            >
              <div className="min-w-0 flex-1 @max-md:flex-none @max-md:basis-full">
                <h3 className="text-[15px] leading-[22px] font-[650] wrap-anywhere">{title}</h3>
                <p className="flex items-center gap-1.5 text-quiet">
                  {needsYou && <Signal />}
                  {isWorking && <Spinner size={14} />}
                  {word}
                </p>
                {run.state === "queued" && run.reason && (
                  <p className="text-quiet wrap-anywhere">{run.reason}</p>
                )}
              </div>
              <span className="text-quiet">{run.cost}</span>
              <Button asChild>
                <a href={localRunLink(repo, run.run)} aria-label={`Open the local run of ${title}`}>
                  Open
                </a>
              </Button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
