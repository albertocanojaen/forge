import "../../../design/forge-ui-kit/fonts/fonts.css";
import "../../../design/forge-ui-kit/tokens.css";
import "../src/styles.css";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { IconButton } from "../src/components/button.js";
import { Shell } from "../src/components/shell.js";
import { Computer, PlusRow, SidebarFrame, Space } from "../src/components/sidebar.js";
import { ThemeMenu } from "../src/components/theme-menu.js";
import { Health } from "./health.js";

// The screens of design/forge-ui-kit with its own sample data, for `check.mjs`. Not in the build.

const SCREENS: Record<string, () => ReactNode> = { health: Health };

const name = new URLSearchParams(location.search).get("screen") ?? "health";
const Screen = SCREENS[name];

const sidebar = (
  <SidebarFrame
    top={<IconButton icon="search" label="Search" />}
    start="#"
    computer={<Computer href="#" state="Online, port 4317" />}
    theme={<ThemeMenu />}
  >
    <Space
      name="tea-shop"
      href="#"
      open
      running={false}
      first
      rows={[
        { name: "Spec", href: "#spec" },
        { name: "Sprint 1", href: "#sprint", note: "1 of 3" },
        { name: "Harness", href: "#harness" },
        { name: "Health", href: "#health", note: "2 failed", bad: true },
      ]}
      sessions={[
        {
          title: "Add a tea to the cart",
          href: "#12",
          state: "Needs you",
          needsYou: true,
          running: false,
        },
        {
          title: "Show the teas with their price",
          href: "#11",
          state: "Merged yesterday",
          needsYou: false,
          running: false,
        },
      ]}
      isCurrent={(href) => href === `#${name}`}
    />
    <Space
      name="forge"
      href="#"
      open={false}
      running={false}
      first={false}
      rows={[]}
      sessions={[]}
      isCurrent={() => false}
    />
    <PlusRow href="#">New workspace</PlusRow>
  </SidebarFrame>
);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <Shell sidebar={sidebar}>{Screen ? <Screen /> : `There is no screen "${name}".`}</Shell>,
  );
}
