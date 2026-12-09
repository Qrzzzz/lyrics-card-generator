import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import globals from "globals";
import path from "node:path";
import { fileURLToPath } from "node:url";

const baseDirectory = path.dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory });
const nextConfigs = compat
  .extends("next/core-web-vitals", "next/typescript")
  .map((entry) => ({
    ...entry,
    ignores: [...(entry.ignores ?? []), "electron/**"]
  }));
const nextTsPluginConfig = compat.extends("next/typescript").find((entry) => entry.plugins?.["@typescript-eslint"]);
const tsParser = nextTsPluginConfig?.languageOptions?.parser;
const tsPlugin = nextTsPluginConfig?.plugins?.["@typescript-eslint"];

const config = [
  // Script harnesses and build outputs stay out of the product lint surface.
  { ignores: [".next/**", "output/**", "coverage/**", "dist-desktop/**", "dist-electron/**", "release/**", "playwright-report/**", "scripts/**", "tmp/**", "next-env.d.ts"] },
  ...nextConfigs,
  {
    ignores: ["electron/**"],
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: {
      "@next/next/no-img-element": "off",
      "react-hooks/exhaustive-deps": "off"
    }
  },
  {
    files: ["electron/**/*.ts"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parser: tsParser,
      globals: globals.node
    },
    plugins: tsPlugin ? { "@typescript-eslint": tsPlugin } : {},
    rules: {
      ...js.configs.recommended.rules,
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }]
    }
  }
];

export default config;
