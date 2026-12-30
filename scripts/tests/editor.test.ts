import test from "node:test";
import assert from "node:assert/strict";
import { extractMeta, readHtmlMetadata } from "../../lib/parsers/shared";
import { getInstrumentalCoverHeight, getInstrumentalDesign } from "../../lib/card-layout-engine";
import { resolveCardTextColor } from "../../lib/palette-background";
import { inkFor } from "../../lib/lyric-light";
import { normalizeDraftStyle } from "../../shared/card-style-contract";
import { defaultState } from "../../components/editor/editor-defaults";
import { __internalStepperLayout } from "../../components/editor/hooks/useBalancedStepperLayout";
import { migrateLyricDocumentV2 } from "../../lib/lyrics-document-migrate";
import { createLyricDocumentV2, moveUnit, serializeLyricDocument } from "../../lib/lyrics-document";
import { DocumentTransactionController } from "../../lib/editor/document-transactions";
import { AITranslationOrchestrator } from "../../lib/editor/ai-translation-orchestrator";
import { parseStructuredTranslation } from "../../lib/ai/structured-translation";
import { consumeOpenAICompatibleSSE } from "../../shared/ai-stream";
import { normalizeNeteaseLyrics, normalizeNeteaseSearchSongs } from "../../lib/music-search/netease";
import { POST as parseLocalAudio } from "../../app/api/parse-local-audio/route";

test("numbered steps share label tracks and reserve links only between columns", () => {
  const layout = (containerWidth: number) => __internalStepperLayout.chooseStepperLayout({
    containerWidth, itemWidths: [105, 70, 160, 110, 112, 74], stepCount: 6,
    gapPx: 16, comfortableMinItemWidth: 64, compactMinItemWidth: 76
  });
  assert.deepEqual(layout(711), { columns: 6, compact: false });
  assert.deepEqual(layout(710), { columns: 3, compact: false });
  assert.deepEqual(layout(414), { columns: 3, compact: false });
  assert.deepEqual(layout(413), { columns: 2, compact: false });
  assert.deepEqual(layout(285), { columns: 2, compact: true });
});

test("instrumental artwork extends the gradient only for the first two extra title lines", () => {
  const design = getInstrumentalDesign(1080, 1512);
  assert.equal(design.infoBottom, 1440);
  assert.deepEqual([1, 2, 3, 4].map(lines => getInstrumentalCoverHeight(1512, lines)), [1330, 1282, 1234, 1234]);
});

test("lyric material survives draft loading independently of the solid text color", () => {
  const { lyricMaterial, ...legacy } = defaultState.style;
  assert.equal(lyricMaterial, "solid");
  assert.equal(normalizeDraftStyle(legacy)?.lyricMaterial, undefined);
  const restored = normalizeDraftStyle({ ...legacy, lyricMaterial: "light", textColorMode: "custom", customTextColor: "#234567" });
  assert.equal(restored?.lyricMaterial, "light");
  assert.equal(restored?.customTextColor, "#234567");
});

test("luminous ink preserves neutral colors and responds to the green channel", () => {
  for (const bright of [true, false]) {
    const [r, g, b] = inkFor(80, 80, 80, bright);
    assert.equal(r, g);
    assert.equal(g, b);
    const green = inkFor(80, 180, 80, bright);
    assert.ok(green[1] > green[0] && green[1] > green[2]);
  }
});

test("instrumental automatic text follows the shaded palette or the selected solid color", () => {
  const style = { ...defaultState.style, contentMode: "instrumental" as const, solidColor: "#FFFFFF" };
  assert.equal(resolveCardTextColor({ ...style, solidColorSource: "auto" }), "#FFFFFF");
  assert.equal(resolveCardTextColor({ ...style, solidColorSource: "user" }), "#000000");
});

test("opening a legacy draft removes separator units without shifting translations", () => {
  const draft = createLyricDocumentV2("First\nSecond", "第一行\n第二行");
  const units = draft.blocks[0].units;
  units.splice(1, 0, { id: "legacy-divider", source: ["<separator />"] });
  const restored = migrateLyricDocumentV2(draft);
  assert.deepEqual(restored.blocks[0].units, [units[0], units[2]]);
  assert.deepEqual(serializeLyricDocument(restored), { source: "First\nSecond", translation: "第一行\n第二行" });
});

test("bilingual editing preserves whitespace and moves translations with their originals", () => {
  const source = "\nFirst line\nSecond line\n\n尾行🙂\n";
  const translation = "译文一\n译文二\n\n译文三\n\n";
  assert.deepEqual(serializeLyricDocument(createLyricDocumentV2(source, translation)), { source, translation });

  const document = createLyricDocumentV2("A\nB", "甲\n乙");
  const block = document.blocks[0];
  const moved = moveUnit(document, block.units[1].id, block.id, 0);
  assert.deepEqual(serializeLyricDocument(moved), { source: "B\nA", translation: "乙\n甲" });
});

test("late imports cannot replace a newer song or manual edit", () => {
  const controller = new DocumentTransactionController();
  const old = controller.begin("link");
  const latest = controller.begin("search");
  assert.notEqual(controller.tryCommit(latest), null);
  assert.equal(controller.tryCommit(old), null);

  const pending = controller.begin("local-audio");
  controller.mutate();
  assert.equal(controller.tryCommit(pending), null);
});

test("only a completed AI translation replaces the user's previous translation", async () => {
  const document = createLyricDocumentV2("source", "original");
  const payload = JSON.stringify([{ id: document.blocks[0].units[0].id, translation: ["translated"] }]);
  const event = (data: unknown) => "data: " + JSON.stringify(data) + "\n\n";
  const content = event({ choices: [{ delta: { content: payload } }] });
  const stop = event({ choices: [{ finish_reason: "stop" }] });

  for (const outcome of ["success", "interrupted", "cancelled"]) {
    const orchestrator = new AITranslationOrchestrator<string, "connecting" | "streaming" | "idle">();
    const current = { revision: 1, songIdentity: "song" };
    let translation = "original";
    const apply = (text: string) => { translation = text; return true; };
    await orchestrator.run({
      ...current, previousTranslation: translation, getCurrentDocument: () => current,
      applyPartial: apply, commitTerminal: apply,
      stream: async (signal, events) => {
        if (outcome === "cancelled") {
          events.onDelta(payload, payload);
          orchestrator.cancel();
          return payload;
        }
        const response = new Response(content + (outcome === "success" ? stop : ""));
        return (await consumeOpenAICompatibleSSE(response, events, { signal })).content;
      },
      clean: value => value.trim(),
      toValue: raw => parseStructuredTranslation(raw, document).text,
      createEmptyResponseError: () => new Error("empty"),
      onStart() {}, onStatus() {}, onReasoning() {}, onStreaming() {},
      onSuccess() {}, onFailure() {}, onCancelled() {}, onInvalidated() {}, onSettled() {}
    });
    assert.equal(translation, outcome === "success" ? "translated" : "original", outcome);
  }
});

test("search results identify the song and artist for both provider formats", () => {
  for (const artistKey of ["artists", "ar"]) {
    const song = { id: 123, name: "Song", [artistKey]: [{ name: "Artist" }] };
    const [result] = normalizeNeteaseSearchSongs({ result: { songs: [song] } }, 8);
    assert.equal(result.title, "Song");
    assert.equal(result.artist, "Artist");
    assert.equal(result.pageUrl, "https://music.163.com/song?id=123");
  }
});

test("online and embedded MP3 lyrics remove timestamps without losing section labels", async () => {
  const boundaryLrc = [
    "[ar:周杰伦]",
    "[ti:晴天]",
    "[al:叶惠美]",
    "[by:LRC]",
    "[offset:+500]",
    "[length:04:29]",
    "[00:01.00][Chorus]",
    "[00:02.50] [合] Hello <00:03.00>world [00:03.50]again",
    "[00:04.00]你<00:04.20>好<00:04.50>世界",
    "[00:05.00]",
    "[00:06.00]",
    "[Verse 1]",
    "[00:07.12][00:08.12][男] 第一句",
    "[00:09.00][女] 第二句"
  ].join("\n");

  const expectedCleanedLrc = [
    "[Chorus]",
    "[合] Hello world again",
    "你好世界",
    "",
    "[Verse 1]",
    "[男] 第一句",
    "[女] 第二句"
  ].join("\n");

  const neteaseBoundaryLyrics = normalizeNeteaseLyrics({ lrc: { lyric: boundaryLrc } });
  assert.equal(neteaseBoundaryLyrics, expectedCleanedLrc);

  function buildMp3WithUsltLyrics(title: string, lyricsText: string): ArrayBuffer {
    const toSynchsafe = (value: number) => [
      (value >> 21) & 0x7f,
      (value >> 14) & 0x7f,
      (value >> 7) & 0x7f,
      value & 0x7f
    ];
    const makeFrame = (id: string, payload: Buffer) => {
      const header = Buffer.alloc(10);
      header.write(id, 0, "ascii");
      header.writeUInt32BE(payload.length, 4);
      return Buffer.concat([header, payload]);
    };
    const tit2 = makeFrame("TIT2", Buffer.concat([Buffer.from([0x03]), Buffer.from(title, "utf8")]));
    const uslt = makeFrame(
      "USLT",
      Buffer.concat([Buffer.from([0x03]), Buffer.from("zho", "ascii"), Buffer.from([0x00]), Buffer.from(lyricsText, "utf8")])
    );
    const body = Buffer.concat([tit2, uslt]);
    const tagHeader = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, ...toSynchsafe(body.length)]);
    const mpegFrame = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...new Array(413).fill(0)]);
    const bytes = Buffer.concat([tagHeader, body, mpegFrame]);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  const previousOrigin = process.env.LYRICS_CARD_APP_ORIGIN;
  process.env.LYRICS_CARD_APP_ORIGIN = "http://localhost:3000";
  try {
    const form = new FormData();
    form.set("file", new File([buildMp3WithUsltLyrics("晴天", boundaryLrc)], "sample.mp3", { type: "audio/mpeg" }));
    const response = await parseLocalAudio(
      new Request("http://localhost:3000/api/parse-local-audio", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "x-lyrics-card-request": "1"
        },
        body: form
      })
    );
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok?: boolean; data?: { lyrics?: string } };
    assert.equal(payload.ok, true);
    assert.equal(payload.data?.lyrics, expectedCleanedLrc);
  } finally {
    if (previousOrigin === undefined) delete process.env.LYRICS_CARD_APP_ORIGIN;
    else process.env.LYRICS_CARD_APP_ORIGIN = previousOrigin;
  }
});

test("song metadata preserves document order, entity decoding and Open Graph precedence", () => {
  const html = [
    "<title>Fallback &amp; Artist</title><title>Ignored</title>",
    '<meta name="og:title" content="Named title">',
    '<meta property="og:title" content="Song &amp; Artist">',
    '<meta property="og:title" content="Duplicate title">',
    '<meta name="description" content="Track description">',
    '<meta name="music:musician_description" content="Artist &amp; Guest">',
    '<meta property="og:image" content="/cover.png">'
  ].join("");
  assert.deepEqual(extractMeta(html, "https://example.com/track"), {
    rawTitle: "Song & Artist",
    description: "Track description",
    image: "https://example.com/cover.png"
  });
  const metadata = readHtmlMetadata(html);
  assert.equal(metadata.title, "Fallback & Artist");
  assert.equal(metadata.byName("music:musician_description"), "Artist & Guest");
  assert.equal(extractMeta("<title>Fallback &amp; Artist</title>", "https://example.com").rawTitle, "Fallback & Artist");
});
