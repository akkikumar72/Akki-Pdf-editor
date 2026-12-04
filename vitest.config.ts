import { defineConfig } from "vitest/config";

// Booting jsdom dominated suite time, so pure-logic suites run in plain Node.
// A `.test.ts` file that needs the DOM goes in DOM_TESTS.
const DOM_TESTS = [
  "tests/caret.test.ts",
  "tests/download.test.ts",
  "tests/fontRegistry.test.ts",
  "tests/signatureInk.test.ts",
  "tests/signatureRaster.test.ts",
];

// `bun run test:coverage:examples` drops the property suites and proofs:
// coverage must reach 100% without random inputs.
const EXAMPLES_ONLY = process.env.VITEST_EXAMPLES_ONLY ? ["tests/properties/**", "tests/proofs/**"] : [];

export default defineConfig({
  test: {
    exclude: ["**/node_modules/**", "**/dist/**", "tests/e2e/**", ...EXAMPLES_ONLY],
    globals: true,
    setupFiles: "./tests/setup.ts",
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["tests/**/*.test.ts"],
          exclude: ["**/node_modules/**", "tests/e2e/**", ...EXAMPLES_ONLY, ...DOM_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["tests/**/*.test.tsx", ...DOM_TESTS],
          exclude: ["**/node_modules/**", "tests/e2e/**", ...EXAMPLES_ONLY],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // The full src/ tree is unit-tested. Genuinely-unreachable defensive code
      // (SSR guards, fallbacks whose left operand is always defined, null guards the
      // runtime always satisfies) is annotated with `/* v8 ignore ... */` so the gate
      // can stay at 100% without contrived tests.
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
