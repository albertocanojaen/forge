import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Button } from "../components/button.js";
import { PageHeader, Text } from "../components/text.js";
import { healthQuery } from "../queries.js";
import { CheckRow } from "./check-row.js";
import { ago, headline } from "./health.js";

const SLOW = [
  { name: "Live", does: "Starts each server, tries the model key and reads the board." },
  { name: "Deep", does: "Runs install, test and start in the sandbox. Takes a few minutes." },
];

export function HealthPage() {
  const { ws } = useParams({ from: "/w/$ws/health" });
  const { data: report, error, isFetching, refetch } = useQuery(healthQuery(ws));
  const again = (label: string) => (
    <Button variant="main" disabled={isFetching} onClick={() => refetch()}>
      {isFetching ? "Checking" : label}
    </Button>
  );
  return (
    <div className="flex flex-1 flex-col px-10 py-8 max-md:px-5">
      {report ? (
        <PageHeader {...headline(report)}>{again("Check again")}</PageHeader>
      ) : error ? (
        <PageHeader title="The checks could not run" intro={error.message}>
          {again("Check again")}
        </PageHeader>
      ) : report === null ? (
        <PageHeader title="Health" intro="No check has run in this workspace yet.">
          {again("Check now")}
        </PageHeader>
      ) : (
        <PageHeader title="Health" intro="Running the checks" />
      )}
      {report && (
        <>
          <ul className="mt-7 border-t border-ink">
            {report.checks.map((check) => (
              <CheckRow key={check.id} check={check} workspace={ws} />
            ))}
          </ul>
          <h2 className="type-section mt-8 mb-3">Checks that take longer</h2>
          <div className="flex gap-4 max-md:flex-col">
            {SLOW.map(({ name, does }) => (
              <div
                key={name}
                className="flex flex-1 flex-col items-start border border-line px-5 py-[18px]"
              >
                <strong className="text-[15px] font-[650]">{name}</strong>
                <span className="mt-0.5 mb-3.5 text-quiet">{does}</span>
                <Button>Run {name.toLowerCase()} checks</Button>
              </div>
            ))}
          </div>
          <p className="mt-auto pt-4 text-quiet">
            <Text>{`Same as \`forge doctor\` in the terminal. Last run ${ago(report.ranAt, new Date())}.`}</Text>
          </p>
        </>
      )}
    </div>
  );
}
