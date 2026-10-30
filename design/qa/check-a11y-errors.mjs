// Every ErrorText a screen reader must hear: node design/qa/check-a11y-errors.mjs
// ErrorText itself is a plain <p> on purpose (about 20 call sites already sit in a live region and
// nested ones announce twice), so each use has to carry role="alert" (or role="status" for a note)
// on itself or on an element just above it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const silent = [];
for (const f of readdirSync("components").filter((x) => x.endsWith(".tsx"))) {
  const lines = readFileSync(`components/${f}`, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (!line.includes("<ErrorText")) return;
    const above = lines.slice(Math.max(0, i - 6), i + 1).join("\n");
    if (!/role="alert"|role="status"|aria-live/.test(above)) silent.push(`${f}:${i + 1}`);
  });
}
assert.deepEqual(silent, [], "these errors are never spoken: wrap them in role=\"alert\"");
console.log("check-a11y-errors: every ErrorText is in a live region");
