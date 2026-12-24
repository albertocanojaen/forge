import type { ProjectReview } from "../../../../src/server/new-project.js";
import { Code, Text } from "../components/parts.js";

type Repo = ProjectReview["repos"][number];

const LIST = "mt-2 mb-5 border-t border-line *:border-b *:border-line *:py-2.5";

/** First what holds for ever. The person agrees to these by creating the project. */
export const Restrictions = ({
  all,
}: {
  /** `part` is for one that only some projects have. */
  all: (Repo["restrictions"][number] & { part?: string })[];
}) => (
  <>
    <p>These restrictions hold for every later change:</p>
    <ul className={LIST}>
      {all.map(({ id, rule, why, checks, part }) => (
        <li key={id}>
          <p>
            <Text>{rule}</Text>
          </p>
          <p className="text-quiet">
            {part && `With the part ${part}. `}
            {why && `${why} `}
            {checks ? "Forge checks it in every pull request." : "You check it in the review."}
          </p>
        </li>
      ))}
    </ul>
  </>
);

type ServersProps = { all: Repo["mcp"]; intro?: string };

export const Servers = ({
  all,
  intro = "Agents that a person starts in this repo get these MCP servers. Runs in CI get none:",
}: ServersProps) =>
  all.length > 0 && (
    <>
      <p>{intro}</p>
      <ul className={LIST}>
        {all.map((one) => {
          const names = "url" in one ? [one.token].filter(Boolean) : one.env;
          return (
            <li key={one.id}>
              <p>
                {one.id}: {one.description}
              </p>
              <p className="text-quiet">
                <Code>{"url" in one ? one.url : one.command}</Code>
                {names.length > 0 && ` with your ${names.join(", ")}`}
              </p>
            </li>
          );
        })}
      </ul>
    </>
  );
