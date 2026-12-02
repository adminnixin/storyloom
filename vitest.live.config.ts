import { defineConfig } from "vitest/config";

/** `pnpm test:live`: real calls to the providers in STORYLOOM_LIVE_DIR. Costs a little money. */
export default defineConfig({
  test: {
    include: ["tests/live/**/*.live.test.ts"],
    environment: "node",
    testTimeout: 180_000,
  },
});
