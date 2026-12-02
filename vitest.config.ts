import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  // Desktop main-process regression tests exercise core source, without requiring dist/.
  resolve: {
    alias: [
      {
        find: /^storyloom\/dist\/(.+)\.js$/u,
        replacement: `${fileURLToPath(new URL("./src/", import.meta.url))}$1.ts`,
      },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Live tests make real API calls; they run only with `pnpm test:live`.
    exclude: ["tests/live/**", "**/node_modules/**"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
  },
});
