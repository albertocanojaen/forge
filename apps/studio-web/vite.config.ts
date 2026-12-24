import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("."),
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 4317,
    strictPort: true,
    // The colors, the fonts and the logo are outside of this folder.
    fs: {
      allow: [here("."), here("../../assets"), here("../../design"), here("../../node_modules")],
    },
  },
});
