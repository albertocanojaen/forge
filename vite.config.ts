import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/ui",
  // The page is at an address with a token, so its files need relative paths.
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../../dist/ui",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: false,
    // The page comes from the same computer, so one larger file is no problem.
    chunkSizeWarningLimit: 2_000,
  },
});
