import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDesktopRuntimeAuditInput } from "../desktop-runtime-dependency-policy.mjs";

const fixture = JSON.parse(await readFile("scripts/fixtures/desktop-runtime-audit/input.json", "utf8"));
const generated = createDesktopRuntimeAuditInput(fixture);
assert.deepEqual(
  generated.inventory.closure.map((entry) => `${entry.name}@${entry.version}`).sort(),
  [...fixture.expectedClosure].sort(),
  "the desktop audit input contains only the explicit Electron-rooted lock closure"
);
assert.deepEqual(
  generated.packageJson.dependencies,
  { electron: "42.9.3" },
  "the dev-declared packaged runtime becomes the only production root in the synthetic audit input"
);
assert.ok(!generated.packageLock.packages["node_modules/electron"].dev, "Electron is not omitted by npm --omit=dev");
assert.ok(!generated.packageLock.packages["node_modules/runtime-helper"].dev, "Electron transitive dependencies are not omitted");
for (const excluded of ["node_modules/next", "node_modules/test-only", "node_modules/test-helper"]) {
  assert.ok(!generated.packageLock.packages[excluded], `${excluded} stays outside the desktop-only audit closure`);
}

const ranged = structuredClone(fixture);
ranged.rootPackage.devDependencies.electron = "^42.9.3";
ranged.rootLock.packages[""].devDependencies.electron = "^42.9.3";
assert.throws(
  () => createDesktopRuntimeAuditInput(ranged),
  "a ranged Electron declaration fails closed"
);

const missingTransitive = structuredClone(fixture);
delete missingTransitive.rootLock.packages["node_modules/runtime-helper"];
assert.throws(
  () => createDesktopRuntimeAuditInput(missingTransitive),
  "a broken package-lock closure fails closed"
);

const exceptionPolicy = structuredClone(fixture);
exceptionPolicy.policy.exceptions.push({ advisory: "GHSA-2345-6789-cfgh" });
assert.throws(
  () => createDesktopRuntimeAuditInput(exceptionPolicy),
  "Electron advisories cannot be hidden behind a desktop-runtime exception"
);
