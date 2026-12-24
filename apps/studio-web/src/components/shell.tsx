import { Dialog } from "radix-ui";
import { type ReactNode, useState } from "react";
import { IconButton } from "./button.js";
import { layers } from "./layers.js";
import { Logo } from "./sidebar.js";

/** The sidebar and the screen. Under 860 px the sidebar is a drawer behind a button. */
type Props = {
  sidebar: ReactNode;
  /** On the right of the screen. It scrolls alone. */
  side?: ReactNode;
  /** Takes the place of `side` at the top of a phone. */
  sideButton?: ReactNode;
  children: ReactNode;
};

export const Shell = ({ sidebar, side, sideButton, children }: Props) => (
  <div className="flex h-dvh overflow-hidden max-md:flex-col">
    <div className="max-md:hidden">{sidebar}</div>
    <Drawer sidebar={sidebar} end={sideButton} />
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      {children}
    </main>
    {side}
  </div>
);

function Drawer({ sidebar, end }: { sidebar: ReactNode; end: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <div className="flex h-14 flex-none items-center gap-2 border-b border-line bg-soft px-3 md:hidden">
        <Dialog.Trigger asChild>
          <IconButton icon="menu" label="Open the sidebar" />
        </Dialog.Trigger>
        <Logo />
        <div className="ml-auto">{end}</div>
      </div>
      <Dialog.Portal container={layers()}>
        <Dialog.Overlay className="fixed inset-0 bg-bg/80 md:hidden" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 md:hidden"
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
          }}
        >
          <Dialog.Title className="sr-only">Sidebar</Dialog.Title>
          {sidebar}
          <Dialog.Close asChild>
            <IconButton
              icon="close"
              label="Close the sidebar"
              className="absolute top-2.5 left-full ml-2"
            />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
