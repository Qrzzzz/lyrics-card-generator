import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  collectUsedFontSpecs,
  createFontEmbedCache,
  parseFontFamilyList,
  parseFontWeightRange,
  selectMatchingFontFaceRules,
  type FontFaceDescriptor
} from "../../lib/export-font-embed";

const SAMPLE_RULES: FontFaceDescriptor[] = [
  {
    family: "Mona Sans",
    weightRange: [200, 900],
    weightRaw: "200 900",
    style: "normal",
    display: "swap",
    srcUrl: "/fonts/MonaSans-VF.woff2?v=62e40f6e14e5bbb9",
    format: "woff2"
  },
  {
    family: "Mona Sans",
    weightRange: [200, 900],
    weightRaw: "200 900",
    style: "italic",
    display: "swap",
    srcUrl: "/fonts/MonaSans-Italic-VF.woff2?v=6dd9d760c5fc0c9a",
    format: "woff2"
  },
  {
    family: "Source Han Sans SC",
    weightRange: [700, 700],
    weightRaw: "700",
    style: "normal",
    display: "swap",
    srcUrl: "/fonts/SourceHanSansSC-Bold.otf?v=3baae4d7da5af781",
    format: "opentype"
  },
  {
    family: "Source Han Sans SC",
    weightRange: [900, 900],
    weightRaw: "900",
    style: "normal",
    display: "swap",
    srcUrl: "/fonts/SourceHanSansSC-Heavy.otf?v=4a8b2ee4f041fa56",
    format: "opentype"
  },
  {
    family: "Source Han Serif SC",
    weightRange: [400, 400],
    weightRaw: "",
    style: "normal",
    display: "swap",
    srcUrl: "/fonts/SourceHanSerifSC-Heavy.otf?v=d033af54f9653047",
    format: "opentype"
  }
];

test("parseFontFamilyList strips quotes, generics, and duplicates", () => {
  assert.deepEqual(
    parseFontFamilyList('"Mona Sans", "Source Han Sans SC", "mona sans", ui-sans-serif, system-ui, sans-serif'),
    ["Mona Sans", "Source Han Sans SC"]
  );
  assert.deepEqual(parseFontWeightRange("200 900"), [200, 900]);
  assert.deepEqual(parseFontWeightRange("bold"), [700, 700]);
});

test("selectMatchingFontFaceRules embeds only active families and weights", () => {
  // Heavy Sans card: should select only SourceHanSansSC-Heavy, skipping Bold and Serif.
  const sansHeavy = selectMatchingFontFaceRules(SAMPLE_RULES, [
    { family: "Source Han Sans SC", weight: 900, style: "normal" }
  ]);
  assert.deepEqual(
    sansHeavy.map((rule) => rule.srcUrl),
    ["/fonts/SourceHanSansSC-Heavy.otf?v=4a8b2ee4f041fa56"]
  );

  // Mona Sans preset (700 upright + Source Han Sans SC Bold): skips Heavy, Serif, and Italic.
  const monaPreset = selectMatchingFontFaceRules(SAMPLE_RULES, [
    { family: "Mona Sans", weight: 700, style: "normal" },
    { family: "Source Han Sans SC", weight: 700, style: "normal" }
  ]);
  assert.deepEqual(
    monaPreset.map((rule) => rule.srcUrl),
    [
      "/fonts/MonaSans-VF.woff2?v=62e40f6e14e5bbb9",
      "/fonts/SourceHanSansSC-Bold.otf?v=3baae4d7da5af781"
    ]
  );

  // Pure system font card: embeds 0 web fonts.
  const systemOnly = selectMatchingFontFaceRules(SAMPLE_RULES, [
    { family: "Microsoft YaHei", weight: 700, style: "normal" }
  ]);
  assert.deepEqual(systemOnly, []);
});

test("selectMatchingFontFaceRules skips fallback families reported unloaded by document.fonts", () => {
  const matched = selectMatchingFontFaceRules(
    SAMPLE_RULES,
    [
      { family: "Source Han Serif SC", weight: 900, style: "normal" },
      { family: "Source Han Sans SC", weight: 900, style: "normal" }
    ],
    [
      { family: '"Source Han Serif SC"', weight: "400", style: "normal", status: "loaded" },
      { family: '"Source Han Sans SC"', weight: "900", style: "normal", status: "unloaded" }
    ]
  );
  assert.deepEqual(
    matched.map((rule) => rule.srcUrl),
    ["/fonts/SourceHanSerifSC-Heavy.otf?v=d033af54f9653047"]
  );
});

test("collectUsedFontSpecs skips light-mask overlay nodes", () => {
  const childText = { hasAttribute: () => false } as unknown as Element;
  const lightOverlay = { hasAttribute: (name: string) => name === "data-lyric-light" } as unknown as Element;
  const root = {
    querySelectorAll: () => [childText, lightOverlay]
  } as unknown as HTMLElement;

  const specs = collectUsedFontSpecs(root, (el) => {
    if (el === lightOverlay) {
      return { fontFamily: '"Source Han Serif SC"', fontWeight: "900", fontStyle: "normal" };
    }
    return { fontFamily: '"Mona Sans", sans-serif', fontWeight: "700", fontStyle: "normal" };
  });

  assert.deepEqual(specs, [{ family: "Mona Sans", weight: 700, style: "normal" }]);
});

test("createFontEmbedCache caches versioned font fetches with force-cache and evicts failures", async () => {
  const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
  let shouldFail = true;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, cache: init?.cache });
    if (shouldFail) {
      shouldFail = false;
      return new Response(null, { status: 503 });
    }
    return new Response(Uint8Array.from([1, 2, 3, 4]), {
      status: 200,
      headers: { "content-type": "font/woff2" }
    });
  }) as typeof fetch;

  const cache = createFontEmbedCache(mockFetch);
  const monaRule = [SAMPLE_RULES[0]];

  // First call fails and must not poison the cache.
  await assert.rejects(() => cache.buildCss(monaRule, "http://127.0.0.1:3000/"));
  assert.equal(cache.size(), 0);

  // Second call fetches once with force-cache and returns inlined data URI.
  const cssFirst = await cache.buildCss(monaRule, "http://127.0.0.1:3000/");
  assert.match(cssFirst, /font-family: "Mona Sans"/);
  assert.match(cssFirst, /data:font\/woff2;base64,AQIDBA==/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cache, "force-cache");

  // Third call hits memory cache with zero additional fetches.
  const cssSecond = await cache.buildCss(monaRule, "http://127.0.0.1:3000/");
  assert.equal(cssSecond, cssFirst);
  assert.equal(calls.length, 2);

  // Empty rule list produces empty CSS with zero fetches.
  assert.equal(await cache.buildCss([], "http://127.0.0.1:3000/"), "");
  assert.equal(calls.length, 2);
});

test("app/globals.css does not declare duplicate @font-face URLs", () => {
  const css = readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
  const urls = Array.from(css.matchAll(/url\(["'](\/fonts\/[^"')]+)["']\)/g), (match) => match[1]);
  const uniqueUrls = new Set(urls);
  assert.equal(urls.length, uniqueUrls.size, `Duplicate @font-face font URLs found: ${urls.join(", ")}`);
});
