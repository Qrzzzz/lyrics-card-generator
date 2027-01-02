import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chooseAutoWidth,
  getAutoWidthCandidates,
  getCoarseAutoWidthCandidates,
  getRefinementAutoWidthCandidates,
  type AutoWidthCandidateMetrics
} from "../../lib/auto-width";

function parseWorkflowJobIds(yamlContent: string): string[] {
  const jobsSection = yamlContent.split(/^jobs:\s*$/m)[1];
  if (!jobsSection) return [];
  const jobIds: string[] = [];
  for (const line of jobsSection.split(/\r?\n/)) {
    if (/^\S/.test(line) && !line.startsWith("#")) break;
    const match = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (match) jobIds.push(match[1]);
  }
  return jobIds;
}

function makeCandidateMetrics(canvasWidth: number, idealWidth: number): AutoWidthCandidateMetrics {
  const fill = Math.min(1.1, Math.max(0.25, (idealWidth / canvasWidth) * 0.625));
  return {
    canvasWidth,
    lines: [0, 1, 2, 3].map((index) => ({
      key: `lyric:${index}`,
      kind: "lyric",
      logicalUnitCount: 12 + index,
      visualLineCount: 1,
      lastLineUnitCount: 12 + index,
      lastLineFill: fill,
      maxLineFill: fill,
      averageLineFill: fill,
      severeOrphan: false,
      horizontalOverflow: false
    }))
  };
}

test("#331 two-stage auto-width candidate grid reduces forced layouts and preserves optimal selection", () => {
  const full = getAutoWidthCandidates();
  const coarse = getCoarseAutoWidthCandidates();
  const interiorRefinement = getRefinementAutoWidthCandidates(1040);
  const boundaryRefinement = getRefinementAutoWidthCandidates(720);

  assert.equal(full.length, 37);
  assert.equal(coarse.length, 10);
  assert.equal(coarse[0], 720);
  assert.equal(coarse[coarse.length - 1], 1440);
  assert.deepEqual(interiorRefinement, [980, 1000, 1020, 1060, 1080, 1100]);
  assert.deepEqual(boundaryRefinement, [740, 760, 780]);
  assert.ok(coarse.length + interiorRefinement.length <= 16);

  const idealWidth = 1020;
  const coarseMetrics = coarse.map((width) => makeCandidateMetrics(width, idealWidth));
  const coarseDecision = chooseAutoWidth(coarseMetrics, 1040);
  assert.equal(coarseDecision.confidence, "high");
  assert.equal(coarseDecision.reason, "optimized");
  assert.equal(coarseDecision.width, 1040);

  const refinedWidths = [...coarse, ...getRefinementAutoWidthCandidates(coarseDecision.width)]
    .sort((left, right) => left - right);
  const refinedMetrics = refinedWidths.map((width) => makeCandidateMetrics(width, idealWidth));
  const finalDecision = chooseAutoWidth(refinedMetrics, 1040);
  assert.equal(finalDecision.confidence, "high");
  assert.equal(finalDecision.reason, "optimized");
  assert.equal(finalDecision.width, idealWidth);

  // Missing a required coarse width must still fail closed.
  const incomplete = coarseMetrics.slice(1);
  const failedDecision = chooseAutoWidth(incomplete, 1040);
  assert.equal(failedDecision.reason, "measurement-failed");
});

test("#332 removes full-viewport Gaussian blur filters and isolates PaletteBackground", () => {
  const dynamicBg = readFileSync("components/layout/DynamicAppBackground.tsx", "utf8");
  assert.doesNotMatch(dynamicBg, /blur-\[/);
  assert.match(dynamicBg, /radial-gradient\(/);

  const globalsCss = readFileSync("app/globals.css", "utf8");
  const bodyBeforeMatch = globalsCss.match(/body::before\s*\{[\s\S]*?\}/);
  assert.ok(bodyBeforeMatch, "expected body::before rule in app/globals.css");
  assert.doesNotMatch(bodyBeforeMatch[0], /filter:\s*blur\(/);

  const paletteBg = readFileSync("components/preview/PaletteBackground.tsx", "utf8");
  assert.match(paletteBg, /contain:\s*"strict"/);
  assert.match(paletteBg, /shapeRendering="optimizeSpeed"/);
});

test("CI workflows are slimmed to 2 basic jobs (verify + release) without re-download or sha256 verification", () => {
  const ciRaw = readFileSync(".github/workflows/ci.yml", "utf8");
  const releaseRaw = readFileSync(".github/workflows/release.yml", "utf8");

  assert.deepEqual(parseWorkflowJobIds(ciRaw), ["verify"]);
  assert.deepEqual(parseWorkflowJobIds(releaseRaw), ["release"]);

  for (const forbidden of [
    "download-artifact",
    "upload-artifact",
    "sha256sum",
    "SHA256SUMS",
    "attest-build-provenance",
    "sbom-action"
  ]) {
    assert.ok(!ciRaw.includes(forbidden), `ci.yml must not contain ${forbidden}`);
    assert.ok(!releaseRaw.includes(forbidden), `release.yml must not contain ${forbidden}`);
  }
});
