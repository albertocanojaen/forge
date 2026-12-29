import { type RefObject, useState } from "react";
import type { Story } from "../../../../src/core/stories.js";
import type { Chat as Found } from "../../../../src/github/session.js";
import { call, messageOf, useLoad } from "../api.js";
import { costOf } from "../backlog/cost.js";
import { Button } from "../components/button.js";
import { Field, TextArea } from "../components/form.js";
import { Loading, Problem, Section } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { isWorking } from "./state.js";

/** What a person writes. The column with the decision can put a failed check in it. */
export type Draft = {
  text: string;
  setText: (text: string) => void;
  field: RefObject<HTMLTextAreaElement | null>;
};
type Props = { repo: string; story: Story; draft: Draft; onStart: () => void };

/** What a person tells the agent. A run cannot get a message, so the next one reads it. */
export function Chat({ repo, story, draft: { text, setText, field }, onStart }: Props) {
  const path = `repos/${repo}/stories/${story.number}/messages`;
  const { data, error, reload } = useLoad<Found>(path, () => 15);
  const [sent, setSent] = useState<{ busy?: boolean; problem?: string }>({});
  const works = isWorking(story);
  const wrote = text.trim() !== "";
  const cost = costOf([data?.limit]);
  const over = data ? text.trim().length - data.most : 0;

  async function send() {
    if (!data) return;
    setSent({ busy: true });
    try {
      const body = { text, digest: data.digest, start: !works };
      const { error } = await call<{ error?: string }>(path, "POST", body);
      setText("");
      const saved = wrote ? "Your message is in the story" : "";
      if (error) {
        setSent({ problem: saved ? `${saved}, but no run started. ${error}` : error });
      } else {
        const started = "A new run has started. It is here in a moment.";
        setSent({});
        notify(works ? `${saved}. The next run reads it.` : started);
      }
    } catch (error) {
      setSent({ problem: messageOf(error) });
    }
    reload();
    onStart();
  }

  return (
    <Section title="Messages to the agent">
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
          <Field
            label="What should change?"
            hint={
              works
                ? "The agent cannot read messages while it works. Add yours to the story now, and start again when this run ends."
                : `${story.pull?.state === "OPEN" ? "A new run goes on from the last code and updates the same pull request." : "A new run builds the story with all messages."}${cost ? ` It uses up to about ${cost}.` : ""}`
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
          {over > 0 && data && (
            <Problem
              text={`This message is ${over.toLocaleString("en")} characters too long. Up to ${data.most.toLocaleString("en")} fit. Of a log, the part around the first error is enough.`}
            />
          )}
          {sent.problem && <Problem text={sent.problem} />}
          <Button
            className="mt-4"
            variant={story.state === "review" ? "plain" : "main"}
            busy={sent.busy}
            disabled={over > 0 || (!wrote && (works || data.messages.length === 0))}
            onClick={send}
          >
            {sent.busy
              ? "Sending"
              : works
                ? "Add to the story"
                : wrote
                  ? "Send and start a new run"
                  : "Start a new run"}
          </Button>
        </>
      )}
    </Section>
  );
}
