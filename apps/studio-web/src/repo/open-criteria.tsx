import { useState } from "react";
import type { Choice, NewStory, OpenKind } from "../../../../src/core/follow-up.js";
import type { Story } from "../../../../src/core/stories.js";
import type { MadeStory } from "../../../../src/github/follow-up.js";
import { call, messageOf, refresh } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input, Select, TextArea } from "../components/form.js";
import { Out, Plain, Problem, Section } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import type { Draft } from "./chat.js";

const KINDS: Record<OpenKind, string> = {
  broken: "Broken",
  untested: "Not tested",
  waits: "Waits for another task",
};
/** What the agent has to do now. The rest waits for another task. */
const TASKS = {
  broken: (ids: string) =>
    `Broken: ${ids}. A test says that this does not hold. Find the cause and correct it. When the test itself is wrong, correct only the test.`,
  untested: (ids: string) =>
    `Not tested: ${ids}. Add only the test that proves it. When that test shows that the product is wrong, correct only that.`,
};
type Props = { repo: string; story: Story; draft: Draft; onDone: () => void };
type Edit = { kind?: OpenKind; after?: string };

/** The criteria that no test proves. A person says what each one is, and what happens with it. */
export function OpenCriteria({ repo, story, draft, onDone }: Props) {
  const { number, pull, proof, moved = [] } = story;
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [shown, setShown] = useState<{ choices: Choice[]; drafts: NewStory[] }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const open =
    proof?.criteria.filter(
      // The last one can stand for those that did not fit in the comment.
      ({ id, status }) => status !== "proven" && id !== "…" && !moved.some((one) => one.id === id),
    ) ?? [];
  if (!pull || open.length === 0) return null;
  // Else the page has no message to write in.
  const isOpen = pull.state === "OPEN" && story.state !== "closed";
  const choices = open.map(({ id, status }): Choice => {
    const { kind = status === "failed" ? "broken" : "untested", after = "" } = edits[id] ?? {};
    return { id, kind, ...(kind === "waits" && { after: Number(after.replace("#", "")) }) };
  });
  // While the pull request is open, its agent can still do the others there.
  const forStories = choices.filter(({ kind }) => !isOpen || kind === "waits");
  const idsOf = (kind: OpenKind) => choices.flatMap((one) => (one.kind === kind ? [one.id] : []));
  const forAgent = (["broken", "untested"] as const).flatMap((kind) => {
    const ids = idsOf(kind).join(", ");
    return isOpen && ids ? [TASKS[kind](ids)] : [];
  });
  const isMissing = forStories.some(({ kind, after }) => kind === "waits" && !after);
  const change = (id: string, edit: Edit) => {
    setEdits((old) => ({ ...old, [id]: { ...old[id], ...edit } }));
    setShown(undefined);
    setProblem(undefined);
  };

  function write() {
    const { text, setText, field } = draft;
    setText([text.trim(), ...forAgent].filter(Boolean).join("\n\n"));
    field.current?.scrollIntoView({ block: "center" });
    field.current?.focus({ preventScroll: true });
    notify("It is in your message. Read it, and send it to the agent.");
  }
  async function send(create: boolean) {
    setBusy(true);
    setProblem(undefined);
    const wanted = create && shown ? shown.choices : forStories;
    try {
      const path = `repos/${repo}/stories/${number}/follow-ups`;
      const body = { choices: wanted, create };
      const { drafts, made } = await call<{ drafts?: NewStory[]; made?: MadeStory[] }>(
        path,
        "POST",
        body,
      );
      setShown(drafts && { choices: wanted, drafts });
      if (made) notify(<Made made={made} />);
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
    if (create) {
      onDone();
      refresh(`repos/${repo}/backlog`);
      refresh(`repos/${repo}/merges`);
    }
  }

  return (
    <Section title="What is still open">
      <ul className="border-t border-line">
        {open.map(({ id, text }, i) => (
          <li
            key={id}
            className="grid grid-cols-[1fr_240px] gap-4 border-b border-line py-3 @max-md:grid-cols-1"
          >
            <p className="min-w-0 wrap-anywhere">
              <span className="font-semibold">{id}</span> {text}
            </p>
            <div className="grid content-start gap-2">
              <Select
                aria-label={`What ${id} is`}
                value={choices[i]?.kind}
                onChange={({ target }) => change(id, { kind: target.value as OpenKind })}
              >
                {Object.entries(KINDS).map(([kind, name]) => (
                  <option key={kind} value={kind}>
                    {name}
                  </option>
                ))}
              </Select>
              {choices[i]?.kind === "waits" && (
                <Input
                  aria-label={`The issue that ${id} waits for`}
                  placeholder="Number of the issue, such as 8"
                  value={edits[id]?.after ?? ""}
                  onChange={({ target }) => change(id, { after: target.value })}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {problem && <Problem text={problem} />}
      {shown ? (
        <>
          <ul aria-label="New stories" className="mt-5 grid gap-4">
            {shown.drafts.map(({ kind, title, text }) => (
              <li key={kind}>
                <p className="mb-1.5 font-semibold">{title}</p>
                <Plain>{text}</Plain>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="main" busy={busy} onClick={() => send(true)}>
              {busy ? "Creating" : `Create ${countOf(shown.drafts.length)}`}
            </Button>
            <Button disabled={busy} onClick={() => setShown(undefined)}>
              Cancel
            </Button>
          </div>
          <p className="mt-2 text-quiet">They go to the backlog. No run starts.</p>
        </>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {forAgent.length > 0 && <Button onClick={write}>Write it to the agent</Button>}
          {forStories.length > 0 && (
            <Button busy={busy} disabled={isMissing} onClick={() => send(false)}>
              {busy ? "Writing" : "Make a story for later"}
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}

const countOf = (count: number) => (count === 1 ? "1 story" : `${count} stories`);

const Made = ({ made }: { made: MadeStory[] }) => (
  <>
    Created{" "}
    {made.map(({ number, url }, i) => (
      <span key={number}>
        {i > 0 && ", "}
        <Out href={url}>#{number}</Out>
      </span>
    ))}
    .
  </>
);

/** What works and can be better. It never stands in the way of a merge. */
export function Idea({ repo, number }: { repo: string; number: number }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function save() {
    setBusy(true);
    setProblem(undefined);
    try {
      const made = await call<MadeStory>(`repos/${repo}/stories/${number}/ideas`, "POST", { text });
      setText("");
      notify(<Made made={[made]} />);
      refresh(`repos/${repo}/backlog`);
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  }
  return (
    <Section title="An idea for later">
      <Field
        label="What can be better?"
        hint="It becomes an issue without criteria, so no run starts before you refine it."
      >
        <TextArea
          rows={2}
          className="font-sans text-[15px]"
          spellCheck
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </Field>
      {problem && <Problem text={problem} />}
      <Button className="mt-3" busy={busy} disabled={!text.trim()} onClick={save}>
        {busy ? "Saving" : "Save the idea"}
      </Button>
    </Section>
  );
}
