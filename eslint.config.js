// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/dist-portal/**",
      "**/coverage/**",
      "**/.pnpm-store/**",
      "**/playwright-report/**",
      "**/test-results/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ["*.js", "*.mjs"] },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      eqeqeq: ["error", "always"],
      // Conflicts with no-non-null-assertion (also in the strict preset): it demands `x!`,
      // which that rule forbids. We keep no-non-null-assertion; library code uses a checked
      // `at()` helper, and tests may use `as T` casts.
      "@typescript-eslint/non-nullable-type-assertion-style": "off",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  {
    // DETERMINISM GUARD (spec 02 §1, 06 §1): the rules engine must produce identical
    // results on the sequencer and every witness. No clock, randomness, floats or locale.
    files: ["packages/rules/src/**/*.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "Date", message: "rules must use ctx.now, never the system clock" },
        { name: "performance", message: "no timing APIs in rules" },
        { name: "crypto", message: "no randomness in rules" },
        { name: "Intl", message: "no locale-dependent behaviour in rules" },
        { name: "parseFloat", message: "money is bigint paisa; no floats" },
        { name: "setTimeout", message: "rules are synchronous and pure" },
        { name: "setInterval", message: "rules are synchronous and pure" },
        { name: "process", message: "rules must not read the environment" },
      ],
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: "no randomness in rules" },
        { object: "Number", property: "parseFloat", message: "money is bigint paisa; no floats" },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='toLocaleString']",
          message: "no locale-dependent formatting in rules",
        },
        {
          selector: "Literal[raw=/^[0-9]*\\.[0-9]+([eE][-+]?[0-9]+)?$/]",
          message: "no float literals in rules (use bigint paisa)",
        },
      ],
    },
  },
  {
    // Fastify handlers and test callbacks are async by convention, even without an await.
    files: ["apps/**/*.ts", "**/test/**/*.ts"],
    rules: { "@typescript-eslint/require-await": "off" },
  },
  {
    // Test helpers mirror Fastify's `res.json<T>()`: a typed view of an untyped response.
    files: ["**/test/**/*.ts"],
    rules: { "@typescript-eslint/no-unnecessary-type-parameters": "off" },
  },
  {
    // BROWSER-SAFETY GUARD: tlog and rules run in the member portal (browser) too.
    files: ["packages/tlog/src/**/*.ts", "packages/rules/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "library code must run in browsers; no Node built-ins" },
          ],
        },
      ],
    },
  },
  {
    // The staff web app runs in browsers.
    files: ["apps/web/src/**/*.{ts,tsx}", "apps/web/test/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat["recommended-latest"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["node:*"], message: "browser code; no Node built-ins" }] },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
);
