import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// First, so that the styles of a part can change it.
import "./style.css";
import { App } from "./app.js";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
