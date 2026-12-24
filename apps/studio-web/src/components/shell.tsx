import { Outlet } from "@tanstack/react-router";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { IconButton } from "./button.js";
import { Logo, Sidebar } from "./sidebar.js";

/** The sidebar and the screen. Under 860 px the sidebar is a drawer behind a button. */
export function Shell() {
  return (
    <div className="flex h-dvh overflow-hidden max-md:flex-col">
      <div className="max-md:hidden">
        <Sidebar />
      </div>
      <Drawer />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}

function Drawer() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <div className="flex h-14 flex-none items-center gap-2 border-b border-line bg-soft px-3 md:hidden">
        <Dialog.Trigger asChild>
          <IconButton icon="menu" label="Open the sidebar" />
        </Dialog.Trigger>
        <Logo />
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-bg/80 md:hidden" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 md:hidden"
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
          }}
        >
          <Dialog.Title className="sr-only">Sidebar</Dialog.Title>
          <Sidebar />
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
