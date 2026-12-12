// Linter for the whole repo (npm run lint): finds mistakes, says nothing about formatting.
import fs from "node:fs";
import js from "@eslint/js";
import globals from "globals";

// The panel has no modules: index.html loads the scripts one after the other, and they share one scope. Every name
// declared at the top level of one script is therefore known in all others, plus the Bridge… objects.
const plugin = new URL("../plugin/", import.meta.url);
const shared = fs.readdirSync(plugin).filter((f) => f.endsWith(".js")).flatMap((f) => {
  const src = fs.readFileSync(new URL(f, plugin), "utf8");
  return [...src.matchAll(/^(?:async )?(const|let|function) (\w+)|globalThis\.(Bridge\w+) =/gm)].map((m) => [m[2] ?? m[3], m[1] === "let" ? "writable" : "readonly"]);
});

export default [
  { ignores: ["**/node_modules/", "evals/fixture/media/", "evals/runs/", "evals/template/", "evals/work/"] },
  js.configs.recommended,
  { rules: {
    "no-empty": ["error", { allowEmptyCatch: true }], // a value Premiere does not return simply stays empty
    "no-unused-vars": ["error", { caughtErrors: "none", argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
  } },
  { files: ["**/*.mjs"], languageOptions: { globals: globals.node } },
  { files: ["docs/*.js"], languageOptions: { sourceType: "script", globals: globals.browser } },
  { files: ["plugin/*.js"],
    languageOptions: { sourceType: "script",
      globals: { ...globals.browser, require: "readonly", module: "readonly", ...Object.fromEntries(shared) } },
    rules: { "no-redeclare": ["error", { builtinGlobals: false }], "no-unused-vars": ["error", { vars: "local", caughtErrors: "none" }] } },
];
