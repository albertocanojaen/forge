import { Link } from "@tanstack/react-router";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { Text } from "../components/text.js";
import type { Check } from "./health.js";

const STATUS = {
  fail: { icon: "close", word: "Failed", color: "text-bad" },
  warn: { icon: "warning", word: "Warning", color: "" },
  pass: { icon: "check", word: "Passed", color: "" },
} as const;

export function CheckRow({ check, workspace }: { check: Check; workspace: string }) {
  const { icon, word, color } = STATUS[check.status];
  const fix = check.status === "pass" ? null : check.fix;
  return (
    <li
      className={`box-content grid grid-cols-[18px_120px_84px_1fr_auto] items-center gap-4 border-b border-line max-md:grid-cols-[18px_1fr_auto] max-md:gap-y-2 max-md:py-4 ${fix ? "min-h-19" : "min-h-13"}`}
    >
      <Icon name={icon} className={color} />
      <span className="font-[650]">{check.area}</span>
      <span className={color}>{word}</span>
      <div className="py-2.5 max-md:col-span-2 max-md:col-start-2 max-md:py-0">
        <div>
          <Text>{check.message}</Text>
        </div>
        {fix && (
          <div className="text-quiet">
            <Text>{fix.text}</Text>
          </div>
        )}
      </div>
      {fix && (
        <div className="flex flex-wrap gap-2 max-md:col-span-2 max-md:col-start-2">
          {fix.actions.map(({ label, opens }) =>
            opens === "mcp" ? (
              <Button key={label} asChild>
                <Link to="/w/$ws/harness/mcp" params={{ ws: workspace }}>
                  {label}
                </Link>
              </Button>
            ) : (
              <Button key={label}>{label}</Button>
            ),
          )}
        </div>
      )}
    </li>
  );
}
