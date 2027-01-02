import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { computeInkInto, inkFor } from "../../lib/lyric-light";
import { findWrappedLineBreaks } from "../../lib/render-lyric-light";
import { createLyricLightSignature } from "../../components/preview/LyricLightLayer";
import { defaultState } from "../../components/editor/editor-defaults";
import { DEFAULT_PALETTE } from "../../lib/palette-background";

test("computeInkInto matches inkFor across neutral, chromatic bright, and dark tones", () => {
  const samples: Array<[number, number, number, boolean]> = [
    [128, 128, 128, true],
    [128, 128, 128, false],
    [40, 140, 220, true],
    [220, 60, 160, true],
    [210, 195, 170, false],
    [0, 0, 0, true],
    [255, 255, 255, false]
  ];
  const out = new Float64Array(3);
  for (const [r, g, b, bright] of samples) {
    computeInkInto(r, g, b, bright, out);
    assert.deepEqual(Array.from(out), inkFor(r, g, b, bright));
  }
});

test("findWrappedLineBreaks locates exact line breaks in logarithmic probes", () => {
  // 60 characters split into 3 visual rows of 20 chars each (y = 10, 50, 90).
  const offsets = Array.from({ length: 61 }, (_, index) => index);
  let probes = 0;
  const breaks = findWrappedLineBreaks(
    offsets,
    (startOffset) => {
      probes += 1;
      if (startOffset < 20) return 10;
      if (startOffset < 40) return 50;
      return 90;
    },
    18
  );

  assert.deepEqual(breaks, [20, 40]);
  assert.ok(probes < 25, `Expected logarithmic probes (<25), got ${probes}`);
});

test("createLyricLightSignature ignores unrelated heavy palette analysis blobs", () => {
  const rect = { x: 40, y: 120, width: 900, height: 800 };
  const baseStyle = { ...defaultState.style, extractedPalette: DEFAULT_PALETTE };
  const sigA = createLyricLightSignature({
    lyrics: { id: "doc-1", revision: 3 },
    style: baseStyle,
    rect,
    song: defaultState.song
  });
  const sigB = createLyricLightSignature({
    lyrics: { id: "doc-1", revision: 3 },
    style: {
      ...baseStyle,
      extractedPalette: {
        ...DEFAULT_PALETTE,
        analysis: { regions: [], sourceWidth: 1000, sourceHeight: 1000 } as unknown as typeof DEFAULT_PALETTE.analysis
      }
    },
    rect,
    song: defaultState.song
  });
  assert.equal(sigA, sigB);

  const sigChanged = createLyricLightSignature({
    lyrics: { id: "doc-1", revision: 4 },
    style: baseStyle,
    rect,
    song: defaultState.song
  });
  assert.notEqual(sigA, sigChanged);
});

test("render-lyric-light does not depend on html-to-image for background rasterization", () => {
  const source = readFileSync(path.join(process.cwd(), "lib/render-lyric-light.ts"), "utf8");
  assert.doesNotMatch(source, /from\s+["']html-to-image["']/);
});
