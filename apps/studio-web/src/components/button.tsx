import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn.js";
import { Icon, type IconName } from "./icon.js";

const look = cva(
  "inline-flex h-10 items-center gap-2 whitespace-nowrap border px-4 disabled:border-line disabled:bg-line disabled:text-quiet",
  {
    variants: {
      variant: {
        main: "border-ink bg-ink font-[650] text-bg enabled:hover:border-quiet enabled:hover:bg-quiet",
        plain: "border-edge font-semibold not-disabled:hover:border-ink not-disabled:hover:bg-soft",
      },
    },
    defaultVariants: { variant: "plain" },
  },
);

type Props = ComponentProps<"button"> &
  VariantProps<typeof look> & {
    asChild?: boolean;
    /** Its work goes on. It turns, and nobody can press it again. */
    busy?: boolean | undefined;
  };

/** With `asChild` the child gets the look, for a link that looks like a button. */
export function Button({ variant, asChild, busy, disabled, className, children, ...rest }: Props) {
  if (asChild) {
    return (
      <Slot.Root className={cn(look({ variant }), className)} {...rest}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      type="button"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(look({ variant }), className)}
      {...rest}
    >
      {busy && <Icon name="busy" size={16} className="motion-safe:animate-spin" />}
      {children}
    </button>
  );
}

type IconButtonProps = ComponentProps<"button"> & { icon: IconName; label: string; size?: 14 | 18 };

export function IconButton({ icon, label, size = 18, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn("grid size-9 place-items-center", className)}
      {...rest}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}
