import { type RefObject, useState } from "react";
import type { Story } from "../../../../src/core/stories.js";
import type { Chat as Found } from "../../../../src/github/session.js";
import { call, messageOf, useLoad } from "../api.js";
import { costOf } from "../backlog/cost.js";
import { Refine } from "../backlog/refine.js";
import { Button } from "../components/button.js";
import { Field, Select, TextArea } from "../components/form.js";
import { Loading, Problem, Section } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { AgentKey } from "../config/agent-key.js";
import { AGENTS } from "../settings/agent-fields.js";
import { isWorking } from "./state.js";

/** What a person writes. The column with the decision can put a failed check in it. */
export type Draft = {
  text: string;
  setText: (text: string) => void;
  field: RefObject<HTMLTextAreaElement | null>;
};
/** Other words for criteria, over the text of the issue that `digest` names. */
type Edits = { digest?: string | undefined; texts: Record<string, string> };
type Props = { repo: string; story: Story; draft: Draft; onStart: () => void };

/** What a person tells the agent. A run cannot get a message, so the next one reads it. */
export function Chat({ repo, story, draft: { text, setText, field }, onStart }: Props) {
  const path = `repos/${repo}/stories/${story.number}/messages`;
  const { data, error, reload } = useLoad<Found>(path, () => 15);
  const [edits, setEdits] = useState<Edits>({ texts: {} });
  const [runtime, setRuntime] = useState<string>();
  const [sent, setSent] = useState<{ busy?: boolean; problem?: string }>({});
  const works = isWorking(story);
  const wrote = text.trim() !== "";
  const asked = works ? [] : (story.asks ?? []);
  const fields = data?.criteria.filter(({ id }) => asked.includes(id)) ?? [];
  const criteria = Object.fromEntries(
    fields.flatMap(({ id, text }) => {
      const next = edits.texts[id]?.trim();
      return next === undefined || next === text ? [] : [[id, next]];
    }),
  );
  const isEmpty = Object.values(criteria).includes("");
  const corrected = Object.keys(criteria).length > 0;
  const agents = data?.agents ?? [];
  // The agent of the last run knows the story, so it goes on when nobody says something else.
  const last = story.records.findLast(({ job }) => job === "implement")?.used?.runtime;
  const next = agents.find(({ agent }) => agent.runtime === (runtime ?? last)) ?? agents[0];
  const cost = costOf([next?.limit]);
  // As the gate decides it: only a message says what to change in the code that is there.
  const isOpen = story.pull?.state === "OPEN";
  const goesOn = isOpen && (wrote || (data?.messages.length ?? 0) > 0);
  const canRefine = story.state === "stopped" || story.state === "check";
  const over = data ? text.trim().length - data.most : 0;

  async function send() {
    if (!data) return;
    setSent({ busy: true });
    try {
      // The page reads the issue again and again, but the person corrected what was there at first.
      const digest = (corrected && edits.digest) || data.digest;
      const setup = next && next !== agents[0] ? { agent: next.agent } : undefined;
      const body = { text, criteria, digest, start: !works, ...(!works && { setup }) };
      const { error } = await call<{ error?: string }>(path, "POST", body);
      setText("");
      setEdits({ texts: {} });
      const saved =
        wrote || corrected ? `Your ${corrected ? "answer" : "message"} is in the story` : "";
      if (error) {
        setSent({ problem: saved ? `${saved}, but no run started. ${error}` : error });
      } else {
        const started = "A new run has started. It is here in a moment.";
        setSent({});
        notify(works ? `${saved}. The next run reads it.` : started);
      }
    } catch (error) {
      setSent({ problem: messageOf(error) });
      // Below each field is what the issue says now, so the next try is over that.
      setEdits(({ texts }) => ({ texts }));
    }
    reload();
    onStart();
  }

  return (
    <Section title={fields.length > 0 ? "Your answer" : "Messages to the agent"}>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="text" count={2}>
          Reading the messages
        </Loading>
      )}
      {data && (
        <>
          {data.messages.length > 0 && (
            <ol aria-label="Messages to the agent" className="mb-6 grid justify-items-end gap-3">
              {data.messages.map(({ date, text }, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: messages are only added at the end.
                <li key={i} className="max-w-[80%] bg-soft px-4 py-3">
                  <p className="type-body whitespace-pre-line wrap-anywhere">{text}</p>
                  <p className="text-[13px] text-quiet">{date}</p>
                </li>
              ))}
            </ol>
          )}
          {story.proof?.answer && !works && (
            <div className="mb-6 max-w-[80%]">
              <p className="text-[13px] text-quiet">The agent, after its last run</p>
              <p className="type-body whitespace-pre-line wrap-anywhere">{story.proof.answer}</p>
            </div>
          )}
          {fields.map(({ id, text: now }) => (
            <Field
              key={id}
              className="mb-5"
              label={`Criterion ${id}`}
              hint={id in criteria && `The issue says now: ${now}`}
            >
              <TextArea
                rows={3}
                className="font-sans text-[15px]"
                spellCheck
                value={edits.texts[id] ?? now}
                onChange={({ target }) => {
                  setEdits(({ digest = data.digest, texts }) => ({
                    digest,
                    texts: { ...texts, [id]: target.value },
                  }));
                  setSent({});
                }}
              />
            </Field>
          ))}
          <Field
            label={fields.length > 0 ? "Anything else?" : "What should change?"}
            hint={
              works
                ? "The agent cannot read messages while it works. Add yours to the story now, and start again when this run ends."
                : `${goesOn ? "A new run goes on from the last code and updates the same pull request." : isOpen ? "A new run builds the story again in the same pull request. With a message, it goes on from the last code." : "A new run builds the story with all messages."}${cost ? ` It uses up to about ${cost}.` : ""}`
            }
          >
            <TextArea
              ref={field}
              rows={text.length > 400 ? 14 : 3}
              className="font-sans text-[15px]"
              spellCheck
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setSent({});
              }}
            />
          </Field>
          {!works && agents.length > 1 && next && (
            <Field label="Agent of the next run" className="mt-5 max-w-[372px]">
              <Select
                value={next.agent.runtime}
                onChange={({ target }) => setRuntime(target.value)}
              >
                {agents.map(({ agent }, i) => (
                  <option key={agent.runtime} value={agent.runtime}>
                    {AGENTS[agent.runtime].name}
                    {i === 0 && " (default)"}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {!works && next && (
            <div className="mt-4 empty:hidden">
              <AgentKey key={next.agent.runtime} repo={repo} runtime={next.agent.runtime} isStart />
            </div>
          )}
          {over > 0 && data && (
            <Problem
              text={`This message is ${over.toLocaleString("en")} characters too long. Up to ${data.most.toLocaleString("en")} fit. Of a log, the part around the first error is enough.`}
            />
          )}
          {sent.problem && <Problem text={sent.problem} />}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              variant={story.state === "review" ? "plain" : "main"}
              busy={sent.busy}
              disabled={
                over > 0 ||
                isEmpty ||
                // The next run can go well without a message, such as after a new key or a refined text.
                (!wrote && !corrected && !canRefine && (works || data.messages.length === 0))
              }
              onClick={send}
            >
              {sent.busy
                ? "Sending"
                : works
                  ? "Add to the story"
                  : wrote || corrected
                    ? "Send and start a new run"
                    : "Start a new run"}
            </Button>
            {/* It leads to another screen, where the message would be lost. */}
            {canRefine && !wrote && !corrected && <Refine repo={repo} number={story.number} />}
          </div>
          {canRefine && !wrote && !corrected && (
            <p className="mt-2 text-quiet">
              To change the story itself, refine it with your agent. Then come back and start.
            </p>
          )}
        </>
      )}
    </Section>
  );
}
