import { useState } from "react";
import type { Setup, SetupFile } from "../../../../src/github/setup.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Choice, Field, Input } from "../components/form.js";
import { Code, Fold, LateFold, Loading, Problem, Section, Text } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { NewText } from "../files/new-text.js";

type Chosen = { work?: string; target?: string };

/** The files that Forge needs in a repo, which go there in a pull request. */
export const SetupFiles = ({ repo }: { repo: string }) => (
  <Section title="Files of Forge">
    <SetupFilesBody repo={repo} />
  </Section>
);

type BodyProps = {
  repo: string;
  /** The screen says already what comes after the files. */
  guided?: boolean;
};

export function SetupFilesBody({ repo, guided = false }: BodyProps) {
  const [choice, setChoice] = useState<Chosen>({});
  const query = new URLSearchParams(choice).toString();
  const { data, error, reload } = useLoad<Setup>(`repos/${repo}/setup${query && `?${query}`}`);
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="rows" count={3}>
          Reading the files of the repo
        </Loading>
      )}
      {(data || choice.work) && (
        <BranchChoice
          key={`${choice.work}`}
          setup={data}
          work={choice.work ?? data?.defaultBranch ?? ""}
          onChoose={setChoice}
        />
      )}
      {data && (
        <Files
          key={`${data.base.branch} ${data.base.sha}`}
          repo={repo}
          setup={data}
          guided={guided}
        />
      )}
    </>
  );
}

type BranchProps = {
  /** Nothing when the branch cannot be read. */
  setup: Setup | undefined;
  work: string;
  onChoose: (choice: Chosen) => void;
};

/** Where the agents work from. The files must be there and on the default branch. */
function BranchChoice({ setup, work, onChoose }: BranchProps) {
  const [name, setName] = useState(work);
  const { suggested, defaultBranch, base } = setup ?? {};
  const other = defaultBranch !== undefined && work !== defaultBranch;
  return (
    <div className="mb-5 grid gap-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onChoose({ work: name.trim() });
        }}
      >
        <Field label="Branch where the work happens" className="w-80 max-w-full">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            spellCheck={false}
          />
        </Field>
        <Button type="submit" className="h-11" disabled={name.trim() === work}>
          Use this branch
        </Button>
      </form>
      {suggested && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>
            Most of the newest pull requests go to <Code>{suggested}</Code>.
          </span>
          <Button onClick={() => onChoose({ work: suggested })}>Work from {suggested}</Button>
        </p>
      )}
      {other && (
        <fieldset>
          <legend className="font-semibold">Open the pull request to</legend>
          <p className="max-w-[780px] text-quiet">
            The files must be on both branches: GitHub starts Forge from{" "}
            <Code>{defaultBranch}</Code>, and a run takes its settings from <Code>{work}</Code>.
          </p>
          <div className="flex gap-6">
            {[work, defaultBranch].map((branch) => (
              <Choice
                key={branch}
                type="radio"
                name="target"
                checked={base?.branch === branch}
                onChange={() => onChoose({ work, target: branch })}
              >
                {branch}
              </Choice>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}

const WORDS = { new: "New", same: "Already right", different: "Replaces your file" };
const count = (files: number) => (files === 1 ? "1 file" : `${files} files`);

function Files({ repo, setup, guided }: { repo: string; setup: Setup; guided: boolean }) {
  const { files, found, todo, base, work } = setup;
  // A file that somebody wrote is only replaced when a person chooses it.
  const [paths, setPaths] = useState(
    files.filter(({ state }) => state === "new").map(({ path }) => path),
  );
  const { busy, pull, error, send } = useSend(`repos/${repo}/setup`);
  if (files.every(({ state }) => state === "same")) {
    return <p className="text-quiet">All files are there, and they are those of this version.</p>;
  }
  const choose = ({ path }: SetupFile, on: boolean) =>
    setPaths((old) => (on ? [...old, path] : old.filter((other) => other !== path)));
  return (
    <>
      <p className="mb-3 text-quiet">
        Found in <Code>{base.branch}</Code>: {found.join(". ")}.
      </p>
      <ul className="border-t border-ink">
        {files.map((file) => (
          <li key={file.path} className="flex items-start gap-3 border-b border-line">
            <input
              type="checkbox"
              className="mt-3.5"
              aria-label={`Add ${file.path}`}
              checked={paths.includes(file.path)}
              disabled={file.state === "same"}
              onChange={(event) => choose(file, event.target.checked)}
            />
            <LateFold
              className="min-w-0 flex-1"
              title={
                <>
                  <Code>{file.path}</Code>
                  <span className={file.state === "different" ? "font-semibold" : "text-quiet"}>
                    {WORDS[file.state]}
                  </span>
                </>
              }
            >
              {() => <NewText name={file.path} diff={file.diff} content={file.content} />}
            </LateFold>
          </li>
        ))}
      </ul>
      {error && <Problem text={error} />}
      {pull ? (
        <PullDone pull={pull} />
      ) : (
        <Button
          variant="main"
          className="mt-4"
          busy={busy}
          disabled={paths.length === 0}
          onClick={() => send({ base, paths, work })}
        >
          {busy
            ? "Opening"
            : paths.length === 0
              ? "Choose a file to add"
              : `Open a pull request with ${count(paths.length)}`}
        </Button>
      )}
      {!guided && (
        <Fold title="What is left to do after that" className="mt-2">
          <ol className="grid list-decimal gap-1 pl-4">
            {todo.map((step) => (
              <li key={step}>
                <Text>{step}</Text>
              </li>
            ))}
          </ol>
        </Fold>
      )}
    </>
  );
}
