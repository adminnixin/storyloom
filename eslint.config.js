import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

const fsModules = ["fs", "node:fs", "fs/promises", "node:fs/promises"];

const noFs = fsModules.map((name) => ({
  name,
  message: "Only src/io/ may touch the filesystem. Use the helpers in src/io/ instead.",
}));

const noOpenAI = [{ name: "openai", message: "Only src/llm/client.ts may import openai." }];
const noOpenAIPatterns = [
  { group: ["openai/*"], message: "Only src/llm/client.ts may import openai." },
];

export default defineConfig(
  { ignores: ["**/dist/", "coverage/", "**/node_modules/", "**/release/"] },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  // Build scripts are plain JavaScript run by Node; no type information.
  {
    files: ["desktop/scripts/**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { process: "readonly", console: "readonly" } },
  },
  {
    rules: {
      // A leading underscore marks a value that is deliberately unused.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-imports": [
        "error",
        { paths: [...noFs, ...noOpenAI], patterns: noOpenAIPatterns },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name=/^to(Lower|Upper)Case$/]",
          message:
            "Not locale-aware. Use toLocaleLowerCase(locale), Intl.Collator or Intl.getCanonicalLocales.",
        },
      ],
    },
  },
  {
    files: ["src/io/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { paths: noOpenAI, patterns: noOpenAIPatterns }],
    },
  },
  {
    files: ["src/llm/client.ts"],
    rules: { "no-restricted-imports": ["error", { paths: noFs }] },
  },
  {
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);
