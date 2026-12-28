import { DiffView } from "./diff-view.js";
import { Source } from "./source.js";

type Props = { name: string; diff?: string | undefined; content?: string | undefined };

/** What a file gets: the change when it is there already, or else all of its text. */
export function NewText({ name, diff, content }: Props) {
  if (diff !== undefined) return <DiffView diff={diff} name={name} />;
  if (content === undefined) return null;
  return <Source text={content} path={name} className="max-h-[480px]" />;
}
