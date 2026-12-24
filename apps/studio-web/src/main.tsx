import "../../../design/forge-ui-kit/fonts/fonts.css";
import "../../../design/forge-ui-kit/tokens.css";
import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { router } from "./router.js";
import { firstTheme } from "./theme.js";

// Before the first picture of the page.
document.documentElement.dataset.theme = firstTheme(
  localStorage,
  matchMedia("(prefers-color-scheme: dark)").matches,
);

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no element with the id root. Add it back.");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
