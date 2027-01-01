import { useState } from "react";
import type { DesignKit } from "../../../../src/core/design-kit.js";
import { Button } from "../components/button.js";
import { Field, Group, Input } from "../components/form.js";
import { Icon } from "../components/icon.js";
import { Code, PartPanel, PartTabs, Problem } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { HEX, hardToRead } from "./contrast.js";
import { Examples } from "./examples.js";

const MODES = [
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
] as const;
type Mode = (typeof MODES)[number]["id"];

const COLORS = [
  ...["background", "surface", "text", "quiet", "line"],
  ...["main", "on-main", "good", "warning", "bad"],
];
const FONTS = [
  ["font-text", "Text"],
  ["font-title", "Titles"],
  ["font-code", "Code"],
] as const;
const TYPE = [
  ["text-small", "Small"],
  ["text-body", "Body"],
  ["text-section", "Section"],
  ["text-title", "Title"],
] as const;
const ROOM = [
  ["spacing", "Smallest step"],
  ["radius-control", "Corners of buttons and fields"],
  ["radius-card", "Corners of cards"],
] as const;

/** All values as they are in the file, by their names there. */
const textsOf = ({ colors, values }: DesignKit) => ({
  ...Object.fromEntries(
    Object.entries(colors).map(([name, { light, dark }]) => [
      `color-${name}`,
      `light-dark(${light}, ${dark})`,
    ]),
  ),
  ...values,
});

type Props = {
  repo: string;
  /** Stays the one that the person opened, also when the file changes meanwhile. */
  kit: DesignKit & { digest: string };
  onClose: () => void;
};

export function EditDesign({ repo, kit, onClose }: Props) {
  const [colors, setColors] = useState(kit.colors);
  const [values, setValues] = useState(kit.values);
  const [mode, setMode] = useState<Mode>("light");
  const { busy, pull, error, send } = useSend(`repos/${repo}/design`);
  const before: Record<string, string> = textsOf(kit);
  const now = { ...kit, colors, values };
  const changes = Object.entries(textsOf(now)).filter(([name, value]) => value !== before[name]);
  const isWrong = Object.values(colors).some(
    ({ light, dark }) => !HEX.test(light) || !HEX.test(dark),
  );
  const warnings = hardToRead(colors);

  if (pull) {
    return (
      <>
        <PullDone pull={pull} />
        <div>
          <Button onClick={onClose}>Back to the design</Button>
        </div>
      </>
    );
  }
  const size = ([name, label]: readonly [string, string]) => (
    <Size
      key={name}
      label={label}
      value={values[name] ?? ""}
      onChange={(value) => setValues({ ...values, [name]: value })}
    />
  );
  return (
    <form
      className="mt-8"
      onSubmit={(event) => {
        event.preventDefault();
        send({ digest: kit.digest, changes: Object.fromEntries(changes) });
      }}
    >
      <div className="grid gap-8 @md:grid-cols-[minmax(0,272px)_minmax(0,1fr)]">
        <div className="grid content-start gap-8">
          <Group title="Colors">
            <p aria-hidden="true" className="grid grid-cols-2 gap-2 text-quiet">
              <span>Light</span>
              <span>Dark</span>
            </p>
            {COLORS.map((name) => {
              const color = colors[name] ?? { light: "", dark: "" };
              return (
                <fieldset key={name}>
                  <legend className="mb-1.5 font-semibold">{name}</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {MODES.map(({ id }) => (
                      <Color
                        key={id}
                        label={`${name}, ${id}`}
                        value={color[id]}
                        onChange={(value) => {
                          setColors({ ...colors, [name]: { ...color, [id]: value } });
                          setMode(id);
                        }}
                      />
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </Group>
          <Group title="Fonts">
            {FONTS.map(([name, label]) => (
              <Field key={name} label={label}>
                <Input
                  value={values[name] ?? ""}
                  spellCheck={false}
                  onChange={(event) => setValues({ ...values, [name]: event.target.value })}
                />
              </Field>
            ))}
            <p className="text-quiet">
              The examples show a font only when this computer has it. Otherwise they show the next
              one of the list.
            </p>
          </Group>
          <Group title="Sizes">{TYPE.map(size)}</Group>
          <Group title="Spacing and corners">{ROOM.map(size)}</Group>
        </div>
        <div className="sticky top-0 flex max-h-[calc(100dvh-160px)] flex-col self-start bg-bg @max-md:static">
          <div className="flex-none">
            <PartTabs label="Examples" parts={MODES} shown={mode} onShow={setMode} />
          </div>
          {MODES.map(({ id }) => (
            <PartPanel key={id} id={id} shown={mode} className="min-h-0 overflow-auto border">
              <Examples kit={now} mode={id} />
            </PartPanel>
          ))}
        </div>
      </div>
      <section
        aria-label="Your changes"
        className="sticky bottom-0 z-1 mt-8 border-t border-ink bg-bg py-4"
      >
        <ul aria-label="Hard to read" aria-live="polite" className="max-h-24 overflow-auto">
          {warnings.map((warning) => (
            <li key={warning} className="mb-2 flex items-center gap-3">
              <Icon name="warning" />
              {warning}
            </li>
          ))}
        </ul>
        {changes.length > 0 && (
          <ul aria-label="New values" className="mb-3 max-h-24 overflow-auto">
            {changes.map(([name, value]) => (
              <li key={name}>
                <Code>--{name}</Code>: <Code>{before[name] ?? "missing"}</Code> becomes{" "}
                <Code>{value}</Code>
              </li>
            ))}
          </ul>
        )}
        {error && <Problem text={error} />}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span>
            {isWrong
              ? "Write each color with six digits, such as #1f5a45."
              : changes.length > 0
                ? "Nothing is saved yet. A pull request takes it to the repo."
                : "Nothing is changed."}
          </span>
          <span className="flex gap-2">
            <Button disabled={busy} onClick={onClose}>
              {changes.length > 0 ? "Discard" : "Close"}
            </Button>
            <Button
              type="submit"
              variant="main"
              busy={busy}
              disabled={isWrong || changes.length === 0}
            >
              {busy ? "Opening" : "Open a pull request"}
            </Button>
          </span>
        </div>
      </section>
    </form>
  );
}

type ValueProps = { label: string; value: string; onChange: (value: string) => void };

/** The picker of the browser, and the digits for who has them from somewhere else. */
const Color = ({ label, value, onChange }: ValueProps) => (
  <span className="flex">
    <input
      type="color"
      aria-label={`Choose ${label}`}
      value={HEX.test(value) ? value.toLowerCase() : "#000000"}
      onChange={(event) => onChange(event.target.value)}
      className="h-11 w-9 flex-none border border-r-0 border-edge bg-transparent p-1"
    />
    <Input
      aria-label={label}
      aria-invalid={!HEX.test(value)}
      value={value}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value.trim())}
      className="font-mono text-[13px] aria-invalid:border-bad"
    />
  </span>
);

/** A number with its unit, which stays as the file has it. */
function Size({ label, value, onChange }: ValueProps) {
  const unit = value.endsWith("px") ? "px" : "rem";
  return (
    <Field label={`${label}, in ${unit}`}>
      <Input
        type="number"
        min={0}
        step={unit === "px" ? 1 : 0.0625}
        value={value.slice(0, -unit.length)}
        onChange={(event) => onChange(`${event.target.value}${unit}`)}
      />
    </Field>
  );
}
