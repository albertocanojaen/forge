import type { ComponentProps, ReactNode } from "react";
import { cn } from "../cn.js";

const FIELD =
  "w-full border border-edge bg-transparent px-3 text-[15px] focus-visible:border-2 focus-visible:border-ink focus-visible:px-[11px] focus-visible:outline-none disabled:border-line disabled:text-quiet";

type FieldProps = { label: string; hint?: ReactNode; className?: string; children: ReactNode };

/** A label over its field. */
export const Field = ({ label, hint, className, children }: FieldProps) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the field is the child.
  <label className={cn("grid content-start gap-1.5", className)}>
    <span className="font-semibold">{label}</span>
    {children}
    {hint && <span className="text-quiet">{hint}</span>}
  </label>
);

export const Input = ({ className, ...rest }: ComponentProps<"input">) => (
  <input autoComplete="off" className={cn(FIELD, "h-11", className)} {...rest} />
);

export const Select = ({ className, ...rest }: ComponentProps<"select">) => (
  <select className={cn(FIELD, "h-11 bg-bg", className)} {...rest} />
);

export const TextArea = ({ className, ...rest }: ComponentProps<"textarea">) => (
  <textarea
    spellCheck={false}
    className={cn(FIELD, "py-2.5 font-mono text-[13px]", className)}
    {...rest}
  />
);

/** One checkbox or radio button with its words. */
export const Choice = ({ children, ...rest }: ComponentProps<"input">) => (
  <label className="flex min-h-9 items-center gap-2.5">
    <input {...rest} />
    {children}
  </label>
);

export const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="grid gap-4">
    <legend className="type-section mb-3">{title}</legend>
    {children}
  </fieldset>
);
