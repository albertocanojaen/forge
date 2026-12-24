import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("."),
  // The page is at an address with a token, so its files need relative paths.
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    {
      // The script sets the chosen colors, so nothing is painted before it. Vite drops the attribute.
      name: "blocking-script",
      enforce: "post",
      transformIndexHtml: (html) =>
        html.replace('<script type="module"', '<script type="module" blocking="render"'),
    },
  ],
  build: {
    outDir: here("../../dist/ui"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: false,
    // The page comes from the same computer, so one larger file is no problem.
    chunkSizeWarningLimit: 2_000,
  },
  // Only for `design/`, which compares the screens with the kit.
  server: {
    host: "127.0.0.1",
    port: 4317,
    strictPort: true,
    fs: {
      allow: [here("."), here("../../assets"), here("../../design"), here("../../node_modules")],
    },
  },
});
