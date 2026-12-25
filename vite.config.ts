import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    // Rapier's compat build inlines its WebAssembly, so that one lazy vendor chunk cannot be split.
    chunkSizeWarningLimit: 2300,
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: "rapier",
              test: /node_modules[\\/](@dimforge|@react-three[\\/]rapier)[\\/]/,
              priority: 4,
            },
            { name: "three", test: /node_modules[\\/]three[\\/]/, priority: 3 },
            {
              name: "react",
              test: /node_modules[\\/](react|react-dom|scheduler|zustand|use-sync-external-store|i18next|react-i18next|html-parse-stringify|void-elements)[\\/]/,
              priority: 2,
            },
            { name: "r3f", test: /node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
});
