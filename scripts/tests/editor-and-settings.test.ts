import test from "node:test";
import { getPortraitLayout } from "../../lib/card-layout-engine";
import { createLandscapeLayoutPlan } from "../../lib/landscape-plan";
import { cleanAITranslation, validateConfiguredSettings, getLocalePromptOverrides, normalizeAISettings, normalizePromptLibrary, setLocalePromptOverrides, DEFAULT_AI_SETTINGS } from "../../lib/ai/client";
import { buildLyricsTranslationPrompt, getDefaultFormatRules, getDefaultStylePrompt, PROMPT_OUTPUT_RULES } from "../../lib/ai/prompt";
import { getTranslationPresets, getTranslationStyles } from "../../lib/ai/styles";
import { getAIUiCopy } from "../../lib/ai/ui-copy";
import { buildUpdateResult, getUpdateLink } from "../../lib/github-update";
import { proxiedImageUrl } from "../../lib/image-utils";
import { clearLyricContent, hasClearableLyricContent } from "../../lib/clear-content";
import { defaultState, applyNewCardFooterDefaults } from "../../components/editor/editor-defaults";
import { FONT_PREVIEW_COLORS, FONT_PREVIEW_PALETTE, FONT_SCHEME_PRESETS, identifyFontPreset, normalizeFontScheme } from "../../lib/font-schemes";
import { messages, createT } from "../../lib/i18n";
import { getActiveFontMode, getResolvedFontStyle, quoteSingleFontFamily, sanitizeCssFontFamilyName } from "../../lib/fonts";
import { buildFontOptions, previewTextForCategory } from "../../lib/font-picker-options";
import { formatChineseTranslation, splitAlternatingLyrics } from "../../lib/lyrics-document";
import type { CardStyle, AppState, Locale } from "../../lib/types";
import { compareVersionStrings } from "../../lib/version-compare";
import { extractAppleTrackId } from "../../lib/parsers/apple";
import { extractNeteaseSongId } from "../../lib/parsers/netease";
import { extractQQSongId } from "../../lib/parsers/qq";
import { extractSpotifyTrackId, resolveSpotifyMetadata } from "../../lib/parsers/spotify";
import { detectSource } from "../../lib/song-parser";
import { ensureAllLocalesLoaded } from "../../lib/locale-bundle";
import assert from "node:assert/strict";
import { getContrastRatio, resolveReadableTextColor, resolveReadableTextTokens } from "../../lib/color/contrast";
import { DEFAULT_USER_SETTINGS, EXPORT_FORMAT_OPTIONS, EXPORT_QUALITY_OPTIONS } from "../../lib/settings/types";
import { validateUiFontFamily, UI_ACCENT_PRESETS, resolveUiAccentColor, normalizeUserSettings, resetUserSettings, resolveEffectiveAppBackgroundColor, resolveEffectiveUiThemeId, SUPPORT_METHODS } from "../../lib/settings/user-settings";
import { hasAuthoredDocument } from "../../lib/editor/document-transactions";
import { parsePrecisionValue } from "../../lib/precision-value";
import { productivityCopy } from "../../lib/editor-productivity-copy";
import { resolvePreviewCommandState, shouldLocateLyricsToolOnly } from "../../components/editor/AppCommands";
import { loadLyricsWorkspaceCopy } from "../../components/editor/lyrics-workspace-copy";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile, utimes, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EditorAutosave } from "../../lib/persistence/editor-autosave";
import { createEditorDraftSnapshot, editorDraftChangeKey, restoreEditorDraft } from "../../lib/editor-draft";
import { withLyricPlainText } from "../../lib/lyrics-document-state";
import { getLyricDocumentRows } from "../../lib/lyrics-document";
import { applyEditorStyleChange } from "../../lib/editor/apply-style-change";
import { ShutdownCoordinator } from "../../lib/persistence/shutdown-coordinator";
import { EXAMPLE_SONGS, EXAMPLE_TRANSLATION_LANGUAGES, resolveExampleTranslation } from "../../lib/examples";
import { getAIPromptUiCopy } from "../../lib/ai/prompt-ui-copy";
import { isExistingPage, resetPromptLibraryToInitial } from "../../components/settings/AiSettingsSection";
import { resolveAISettingsPage } from "../../components/settings/ai-settings-routing";
import { createSettingsDestination, getSettingsRouteBreadcrumbs, sameSettingsDestination } from "../../components/settings/settings-routing";
import { settingsCopy } from "../../lib/settings/copy";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import jsQR from "jsqr";
import { enqueueToastNotice, expireToastNotices, getToastDurationMs, getVisibleToastNotices, pauseToastNotices, resumeToastNotices, type ToastNotice, type ToastTone } from "../../components/feedback/toast-queue";

test("v2-core", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  const baseStyle: CardStyle = {
    backgroundMode: "palette",
    layoutMode: "portrait",
    ratio: "custom",
    width: 1040,
    height: 1400,
    autoWidth: false,
    autoHeight: true,
    font: "sans-heavy",
    customFontEnabled: false,
    customFontFamily: "",
    lyricFontSize: 60,
    lineHeight: 1.8,
    align: "center",
    textColorMode: "auto",
    textColorPreset: "white",
    customTextColor: "#FFFFFF",
    resolvedTextColor: "#FFFFFF",
    translationEnabled: true,
    translationText: "翻译",
    translationScale: 0.75,
    allowMultiLineTitle: false,
    contentMode: "lyrics",
    instrumentalText: "Instrumental Track",
    showCover: true,
    showSongInfo: true,
    showAlbumName: true,
    showGeneratedWatermark: true,
    showSharedBy: true,
    sharedByText: "Shared by Test",
    showWatermark: true,
    showFineGrid: true,
    fineGridDensity: "medium",
    coverCropScale: 1,
    watermark: "Qrzzzz/lyrics-card-generator"
  };

  // Keep broad legacy contracts in one smoke entry point; focused regression
  // suites cover the deeper transaction and platform-specific edge cases.
  function main() {
    testLyricFormat();
    testVersionCompare();
    testUpdateResult();
    testLayoutEngine();
    testImageProxy();
    testFontResolution();
    testFontPickerOptions();
    testFontSchemeTranslations();
    testAITranslationPrompt();
    testClearLyricContent();
    testSongLinkExtraction();
    testSpotifyMetadataFixtures();
    console.log(JSON.stringify({ ok: true, tests: 12 }, null, 2));
  }

  function testSongLinkExtraction() {
    const qqUrl = "https://y.qq.com/n/ryqq/songDetail/577816187";
    const neteaseUrl = "https://music.163.com/#/song?id=186016";
    const appleUrl = "https://music.apple.com/us/song/sunny-day/1721464906?l=zh-Hant-TW";
    const spotifyUrl = "https://open.spotify.com/track/5pIcwtJYNJx93l420oR2Vm";

    assertEqual(detectSource(qqUrl), "qq", "detect numeric QQ song URL");
    assertEqual(extractQQSongId(qqUrl)?.type, "songid", "numeric QQ songDetail path uses songid API key");
    assertEqual(extractQQSongId(qqUrl)?.value, "577816187", "extract numeric QQ song id");
    assertEqual(
      extractQQSongId("https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV")?.type,
      "songmid",
      "alphanumeric QQ songDetail path keeps songmid API key"
    );
    assertEqual(
      extractQQSongId("https://y.qq.com/song?songmid=577816187")?.type,
      "songmid",
      "explicit QQ songmid query wins over numeric path heuristic"
    );
    assertEqual(detectSource(neteaseUrl), "netease", "detect NetEase hash song URL");
    assertEqual(extractNeteaseSongId(neteaseUrl), "186016", "extract NetEase hash song id");
    assertEqual(detectSource(appleUrl), "apple", "detect Apple Music song URL");
    assertEqual(extractAppleTrackId(appleUrl)?.id, "1721464906", "extract Apple Music track id");
    assertEqual(extractAppleTrackId(appleUrl)?.country, "us", "extract Apple Music storefront");
    assertEqual(detectSource(spotifyUrl), "spotify", "detect Spotify track URL");
    assertEqual(extractSpotifyTrackId(spotifyUrl), "5pIcwtJYNJx93l420oR2Vm", "extract Spotify track id");
  }

  function testSpotifyMetadataFixtures() {
    const fixtures = [
      {
        name: "title-only oEmbed uses the current Spotify document-title artist",
        rawTitle: "晴天",
        html: "<title>晴天 - song and lyrics by Jay Chou | Spotify</title>",
        title: "晴天",
        artist: "Jay Chou"
      },
      {
        name: "remaster suffix stays in the Queen track title",
        rawTitle: "Bohemian Rhapsody - Remastered 2011",
        html: '<meta name="music:musician_description" content="Queen">',
        title: "Bohemian Rhapsody - Remastered 2011",
        artist: "Queen"
      },
      {
        name: "confirmed legacy artist suffix is removed",
        rawTitle: "Blinding Lights - The Weeknd",
        html: '<meta name="music:musician_description" content="The Weeknd">',
        title: "Blinding Lights",
        artist: "The Weeknd"
      },
      {
        name: "current description format supplies the artist",
        rawTitle: "bad guy",
        html: '<meta name="description" content="Listen to bad guy on Spotify. Song · Billie Eilish · 2019">',
        title: "bad guy",
        artist: "Billie Eilish"
      },
      {
        name: "Open Graph description supplies the artist",
        rawTitle: "Control Track",
        html: '<meta property="og:description" content="Control Artist · Control Album · Song · 2026">',
        title: "Control Track",
        artist: "Control Artist"
      },
      {
        name: "explicit Spotify oEmbed wording remains supported",
        rawTitle: "Control Track - song and lyrics by Control Artist | Spotify",
        html: "",
        title: "Control Track",
        artist: "Control Artist"
      },
      {
        name: "structured page artist wins over an oEmbed text fallback",
        rawTitle: "Priority Track - song and lyrics by Fallback Artist | Spotify",
        html: '<meta name="music:musician_description" content="Primary Artist">',
        title: "Priority Track",
        artist: "Primary Artist"
      },
      {
        name: "title containing a hyphen, by, and mix suffix stays intact",
        rawTitle: "Stand by Me - 2024 Mix",
        html: '<meta name="music:musician_description" content="Ben E. King">',
        title: "Stand by Me - 2024 Mix",
        artist: "Ben E. King"
      },
      {
        name: "live suffix stays in the title",
        rawTitle: "Song Name - Live at Wembley",
        html: '<meta name="music:musician_description" content="Example Artist">',
        title: "Song Name - Live at Wembley",
        artist: "Example Artist"
      },
      {
        name: "unreliable suffix does not become an artist",
        rawTitle: "Mystery Song - Deluxe Version",
        html: '<meta name="description" content="Stream Mystery Song today.">',
        title: "Mystery Song - Deluxe Version",
        artist: ""
      }
    ];

    for (const fixture of fixtures) {
      const parsed = resolveSpotifyMetadata(fixture.rawTitle, fixture.html);
      assertEqual(parsed.title, fixture.title, `${fixture.name}: title`);
      assertEqual(parsed.artist, fixture.artist, `${fixture.name}: artist`);
    }
  }

  function testClearLyricContent() {
    assert(!hasClearableLyricContent(defaultState), "default state is already clear");
    assert(
      hasClearableLyricContent({ ...defaultState, song: { ...defaultState.song, explicit: true } }),
      "explicit-only metadata can be cleared"
    );

    const populated = {
      ...defaultState,
      song: { ...defaultState.song, source: "apple" as const, title: "Opalite", album: "Album" },
      lyrics: "One line",
      style: { ...defaultState.style, showSharedBy: true, sharedByText: "Shared by Test" }
    };
    assert(hasClearableLyricContent(populated), "song content can be cleared");

    const cleared = clearLyricContent(populated);
    assert(!hasClearableLyricContent(cleared), "cleared state rejects repeated clear");
    assertEqual(cleared.style.showSharedBy, true, "clear keeps card defaults and visual settings");
    assertEqual(cleared.style.sharedByText, "Shared by Test", "clear keeps default sharer text");
  }

  function testLyricFormat() {
    const split = splitAlternatingLyrics(
      [
        "English 1",
        "\u4E2D\u6587 1",
        "\u541B\u306E\u540D\u306F",
        "\uC0AC\uB791\uD574",
        "English 2",
        "\u4E2D\u6587 2"
      ].join("\n")
    );
    assertEqual(split.lyrics, "English 1\n\u541B\u306E\u540D\u306F\n\uC0AC\uB791\uD574\nEnglish 2", "split lyrics");
    assertEqual(split.translationText, "\u4E2D\u6587 1\n\u4E2D\u6587 2", "split translation");
    const traditionalChineseSplit = splitAlternatingLyrics("English line\n\u7E41\u9AD4\u4E2D\u6587 1", "zh-TW");
    assertEqual(traditionalChineseSplit.lyrics, "English line", "split Traditional Chinese target lyrics");
    assertEqual(traditionalChineseSplit.translationText, "\u7E41\u9AD4\u4E2D\u6587 1", "split Traditional Chinese target translation");
    const englishSplit = splitAlternatingLyrics("君の名は\nI remember your name", "en");
    assertEqual(englishSplit.lyrics, "君の名は", "split English target lyrics");
    assertEqual(englishSplit.translationText, "I remember your name", "split English target translation");
    const frenchSplit = splitAlternatingLyrics("I miss you tonight\nTu me manques ce soir", "fr");
    assertEqual(frenchSplit.lyrics, "I miss you tonight", "split French target lyrics");
    assertEqual(frenchSplit.translationText, "Tu me manques ce soir", "split French target translation");
    const japaneseSplit = splitAlternatingLyrics("I remember your name\n君の名前を覚えている", "ja");
    assertEqual(japaneseSplit.lyrics, "I remember your name", "split Japanese target lyrics");
    assertEqual(japaneseSplit.translationText, "君の名前を覚えている", "split Japanese target translation");
    const spanishSplit = splitAlternatingLyrics("I miss you tonight\nTe echo de menos esta noche", "es");
    assertEqual(spanishSplit.lyrics, "I miss you tonight", "split Spanish target lyrics");
    assertEqual(spanishSplit.translationText, "Te echo de menos esta noche", "split Spanish target translation");
    assertEqual(
      formatChineseTranslation("\u4F60\u6765,\u6211\u8D70\u3002\u518D\u89C1\uFF0C\u4E0D\u9001."),
      "\u4F60\u6765 \u6211\u8D70\n\u518D\u89C1 \u4E0D\u9001\n",
      "format translation"
    );
  }

  function testVersionCompare() {
    assert(compareVersionStrings("v2.0.0", "1.1.0")! > 0, "v prefix compare");
    assert(compareVersionStrings("2.0.0", "2.0.0-beta.1")! > 0, "release beats prerelease");
    assert(compareVersionStrings("2.0.0-beta.2", "2.0.0-beta.1")! > 0, "prerelease numeric compare");
  }

  function testUpdateResult() {
    const result = buildUpdateResult(
      {
        tag_name: "v2.0.0",
        html_url: "https://github.com/Qrzzzz/lyrics-card-generator/releases/tag/v2.0.0",
        assets: [
          {
            name: "Lyrics.Card.Generator.Setup.2.0.0.exe",
            browser_download_url: "https://example.com/setup.exe"
          }
        ]
      },
      "1.1.0"
    );
    assert(result.status === "update-available", "update available");
    if (result.status === "update-available") {
      assertEqual(result.installerUrl, "https://example.com/setup.exe", "installer URL");
      assertEqual(getUpdateLink(result), "https://github.com/Qrzzzz/lyrics-card-generator/releases/tag/v2.0.0", "update link opens release page");
    }

    const historicalPortableUser = buildUpdateResult(
      {
        tag_name: "v2.0.0",
        html_url: "https://github.com/Qrzzzz/lyrics-card-generator/releases/tag/v2.0.0",
        assets: [
          {
            name: "Lyrics.Card.Generator.Setup.2.0.0.exe",
            browser_download_url: "https://example.com/setup.exe"
          },
          {
            name: "Lyrics.Card.Generator-2.0.0-portable.exe",
            browser_download_url: "https://example.com/legacy-portable.exe"
          }
        ]
      },
      "1.1.0"
    );
    assert(historicalPortableUser.status === "update-available", "historical portable users still receive an update");
    if (historicalPortableUser.status === "update-available") {
      assertEqual(historicalPortableUser.installerUrl, "https://example.com/setup.exe", "historical portable users are directed to Setup");
      assertEqual(getUpdateLink(historicalPortableUser), historicalPortableUser.releaseUrl, "historical portable users can open the Setup-only release page");
    }
  }

  function testLayoutEngine() {
    const portrait = getPortraitLayout({ width: 1040, height: 1400 }, baseStyle, { source: "apple", album: "Album" });
    const portraitWithoutAlbum = getPortraitLayout({ width: 1040, height: 1400 }, baseStyle, { source: "apple", album: "" });
    assert(Math.abs(centerX(portrait.safeRect) - centerX(portrait.lyricsRect)) < 1, "portrait center lyrics");
    assert(portrait.lyricsRect.width <= portrait.safeRect.width, "portrait lyrics inside safe area");
    assert(
      portrait.headerRect && portraitWithoutAlbum.headerRect && portrait.headerRect.height > portraitWithoutAlbum.headerRect.height,
      "portrait reserves album height only when album text exists"
    );

    const landscape = createLandscapeLayoutPlan({
      measurementKey: "v2-core",
      settings: { autoLyricsWidth: false, lyricsWidth: 880, autoHeight: true, requestedHeight: 1080 },
      left: { coverWidth: 480, coverHeight: 480, metadataWidth: 480, metadataHeight: 260, accessoriesWidth: 480, accessoriesHeight: 72 },
      lyricsCandidates: [{ lyricsWidth: 880, naturalHeight: 760, lines: [{ key: "lyric:0", kind: "lyric", visualLineCount: 1, lastLineFill: 0.7, averageLineFill: 0.7, severeOrphan: false, horizontalOverflow: false }] }]
    });
    assert(landscape, "landscape plan resolves");
    assert(landscape.lyricsRect.x > landscape.coverRect.x + landscape.coverRect.width, "landscape columns do not overlap");
    assert(landscape.lyricsRect.height === 760, "landscape preserves measured natural lyrics height");
    assert(landscape.canvas.height >= landscape.coverRect.height + landscape.metadataRect.height + 168, "landscape contains the complete left unit");
  }

  function testImageProxy() {
    assertEqual(proxiedImageUrl("blob:http://localhost/id", "http://localhost"), "blob:http://localhost/id", "own blob not proxied");
    assertEqual(proxiedImageUrl("data:image/png;base64,YWJj"), "data:image/png;base64,YWJj", "bounded image data not proxied");
    assertEqual(proxiedImageUrl("file:///C:/cover.png"), "", "file URLs blocked");
    assertEqual(proxiedImageUrl("https://example.com/cover.jpg"), "/api/image-proxy?url=https%3A%2F%2Fexample.com%2Fcover.jpg", "http proxied");
  }

  function testFontResolution() {
    assertEqual(sanitizeCssFontFamilyName(' "Microsoft YaHei" (TrueType) '), "Microsoft YaHei", "sanitize registry family");
    assertEqual(sanitizeCssFontFamilyName("Arial, sans-serif"), "Arial", "drop fallback list");
    assertEqual(sanitizeCssFontFamilyName("Arial & Arial Unicode MS"), "Arial", "select one combined registry family");
    assertEqual(quoteSingleFontFamily("sans-serif"), "sans-serif", "generic family is unquoted");
    assertEqual(quoteSingleFontFamily('Test "Font"'), '"Test \\"Font\\""', "custom family is escaped");
    assertEqual(getActiveFontMode(baseStyle), "preset", "disabled custom font stays in preset mode");
    assert(
      getResolvedFontStyle(baseStyle)?.fontFamily?.startsWith('"Source Han Sans SC", var(--font-source-han-sans-heavy)'),
      "legacy default resolves to the Source Han Sans scheme"
    );

    const customStyle = {
      ...baseStyle,
      customFontEnabled: true,
      customFontFamily: "Microsoft YaHei",
      customFontLabel: "微软雅黑",
      customFontWeight: 700,
      customFontStyle: "italic" as const
    };
    assertEqual(getActiveFontMode(customStyle), "custom", "valid custom font activates custom mode");
    assert(
      getResolvedFontStyle(customStyle)?.fontFamily?.startsWith('"Microsoft YaHei", var(--font-source-han-sans-heavy)'),
      "resolved custom font keeps the shared export fallback stack"
    );
    assertEqual(getResolvedFontStyle(customStyle)?.fontWeight, 700, "resolved custom font keeps its face weight");
    assertEqual(getResolvedFontStyle(customStyle)?.fontStyle, "italic", "resolved custom font keeps its face style");

    const splitFontStyle = {
      ...baseStyle,
      fontScheme: {
        mode: "custom" as const,
        cjkFontFamily: "Source Han Sans SC",
        latinFontFamily: "Georgia"
      }
    };
    assertEqual(getActiveFontMode(splitFontStyle), "custom", "split CJK and Latin families activate custom mode");
    assert(
      getResolvedFontStyle(splitFontStyle)?.fontFamily?.startsWith('"Georgia", "Source Han Sans SC"'),
      "Latin family precedes the CJK fallback so each script resolves to its selected family"
    );
    assertEqual(
      identifyFontPreset(FONT_SCHEME_PRESETS["source-han-serif"]),
      "source-han-serif",
      "Source Han Serif fields are recognized as the serif preset"
    );
    assertEqual(
      normalizeFontScheme({
        mode: "custom",
        cjkFontFamily: "Source Han Sans SC",
        latinFontFamily: "Source Han Sans SC"
      }).presetId,
      "source-han-sans",
      "custom fields that exactly match a preset normalize to that preset"
    );
  }

  function testMonaSansPreset() {
    const restored = JSON.parse(JSON.stringify({ ...baseStyle, fontScheme: FONT_SCHEME_PRESETS["mona-sans"] })) as CardStyle;
    assertEqual(getActiveFontMode(restored), "preset", "restored Mona Sans remains a preset");
    assertEqual(normalizeFontScheme(restored.fontScheme!).presetId, "mona-sans", "Mona Sans survives save/restore normalization");
    assert(getResolvedFontStyle(restored)?.fontFamily?.startsWith('"Mona Sans",'), "Mona Sans resolves before bundled fallback fonts");
  }

  function testFontPickerOptions() {
    const fonts = [
      { label: "微软雅黑", family: "Microsoft YaHei", fontWeight: 400, fontStyle: "normal" as const },
      { label: "Arial", family: "Arial", fontWeight: 400, fontStyle: "normal" as const },
      { label: "游ゴシック", family: "Yu Gothic", fontWeight: 400, fontStyle: "normal" as const }
    ];
    const cjk = buildFontOptions("cjk", fonts);
    const latin = buildFontOptions("latin", fonts);
    assertEqual(cjk.filter((font) => font.family === "Microsoft YaHei").length, 1, "recommended and discovered CJK fonts deduplicate by family");
    assert(cjk.some((font) => font.family === "Yu Gothic"), "CJK discovery remains available in the inline picker");
    assert(latin.some((font) => font.family === "Arial"), "Latin discovery remains available in the inline picker");
    assert(cjk.some((font) => font.family === "Arial"), "font-name heuristics never hide a system font from the CJK role");
    assert(latin.some((font) => font.family === "Yu Gothic"), "font-name heuristics never hide a system font from the Latin role");
    assertEqual(previewTextForCategory("cjk"), "共に歩んだ旅路を辿れば", "CJK picker keeps its multilingual preview sample");
    assertEqual(previewTextForCategory("latin"), "tomoni ayunda tabiji wo tadoreba", "Latin picker keeps its preview sample");
  }

  function testFontSchemeTranslations() {
    const expectedTitles = {
      zh: "字体方案",
      "zh-TW": "字體方案",
      en: "Font Schemes",
      fr: "Jeux de polices",
      ja: "フォント構成",
      es: "Combinaciones tipográficas"
    } as const;

    for (const [locale, expectedTitle] of Object.entries(expectedTitles)) {
      assertEqual(messages[locale as keyof typeof messages].fontSchemeTitle, expectedTitle, `${locale} font scheme title`);
    }

    assertEqual(messages["zh-TW"].fontSchemeCurrentTitle, "目前方案", "Traditional Chinese current scheme wording");
    assertEqual(messages["zh-TW"].fontSchemeCustomTitle, "自訂方案", "Traditional Chinese custom scheme wording");
    assertEqual(messages["zh-TW"].fontSchemeCjkFont, "中日韓文字體", "Traditional Chinese CJK label");
    assertEqual(messages["zh-TW"].fontSchemeSaveCurrent, "儲存為目前方案", "Traditional Chinese save action");
    assertEqual(
      messages["zh-TW"].fontSchemePreviewBackgroundDescription,
      "使用與真實歌詞卡片相同的背景演算法，並固定以深宵藍、鈷藍、天藍與冰藍取色。",
      "Traditional Chinese generated preview background description"
    );
    assertEqual(FONT_PREVIEW_COLORS.length, 4, "font preview uses four fixed palette inputs");
    assertEqual(FONT_PREVIEW_PALETTE.primary, "#0F2D58", "font preview midnight primary");
    assertEqual(FONT_PREVIEW_PALETTE.secondary, "#1E66B0", "font preview cobalt secondary");
    assertEqual(FONT_PREVIEW_PALETTE.accent, "#53A1DB", "font preview sky accent");
    assertEqual(FONT_PREVIEW_PALETTE.dark, "#9FCFEE", "font preview ice color");
  }

  function testAITranslationPrompt() {
    const prompt = buildLyricsTranslationPrompt({
      lyrics: "I miss you\nTonight",
      style: "recommended",
      targetLocale: "zh"
    });
    assert(prompt.includes("输出规则是最高优先级，必须严格遵守"), "strong output rules retained");
    assert(prompt.includes(PROMPT_OUTPUT_RULES), "output rule block included");
    assert(prompt.includes("原文几行，译文尽量对应几行"), "line-by-line correspondence retained");
    assert(!prompt.includes("有文学品味"), "exaggerated translator persona removed");
    assert(prompt.includes("采用“推荐版”风格：这是一个独立版本"), "recommended is its own style");
    assert(!prompt.includes("采用“抒情译版”风格"), "only selected style included");
    const frenchPrompt = buildLyricsTranslationPrompt({
      lyrics: "I miss you",
      style: "faithful",
      targetLocale: "fr"
    });
    assert(frenchPrompt.includes("traduction française"), "French UI requests French output");
    assert(frenchPrompt.includes("Fidèle et soignée"), "French style prompt is localized");
    assert(!frenchPrompt.includes("简体中文译文"), "French prompt does not request Chinese output");
    const localeTargets = {
      zh: "简体中文译文本身",
      "zh-TW": "繁體中文譯文本身",
      en: "English translation itself",
      fr: "traduction française elle-même",
      ja: "日本語の翻訳本文だけ",
      es: "traducción al español"
    } as const;
    for (const [targetLocale, marker] of Object.entries(localeTargets)) {
      const localizedPrompt = buildLyricsTranslationPrompt({
        lyrics: "I miss you",
        style: "recommended",
        targetLocale: targetLocale as keyof typeof localeTargets
      });
      assert(localizedPrompt.includes(marker), `${targetLocale} prompt targets its UI language`);
      assertEqual(getTranslationStyles(targetLocale as keyof typeof localeTargets).length, 6, `${targetLocale} has six localized styles`);
    }
    assertEqual(getAIUiCopy("zh-TW").settingsTitle, "應用程式設定", "Traditional Chinese AI UI copy");
    assertEqual(getAIUiCopy("fr").aiSection, "Traduction des paroles par IA", "French AI UI copy");
    assertEqual(getAIUiCopy("ja").settingsSaveFailed, "AI 設定を保存できませんでした。", "Japanese AI UI copy");
    assertEqual(getAIUiCopy("es").defaultStyle, "Estilo de traducción predeterminado", "Spanish AI UI copy");
    const promptLibrary = {
      localeOverrides: {
        zh: {
          formatRulesOverride: "只输出中文译文。",
          styleOverrides: [{ id: "lyrical" as const, title: "安静版", prompt: "保持中文表达安静克制。" }]
        },
        en: {
          formatRulesOverride: "ONLY THE TRANSLATED LINES.",
          styleOverrides: [{ id: "lyrical" as const, title: "Quiet cut", prompt: "Keep every line quiet and close." }]
        }
      },
      hiddenStyleIds: ["faithful" as const],
      customPresets: [
        { id: "custom:first", title: "Night drive", prompt: "Use cinematic night-drive imagery." },
        { id: "custom:second", title: "Bare", prompt: "Use plain and spare language." }
      ]
    };
    const customPrompt = buildLyricsTranslationPrompt({ lyrics: "I miss you", presetId: "custom:first", targetLocale: "en", promptLibrary });
    assert(customPrompt.includes("Use cinematic night-drive imagery."), "custom preset replaces the style module");
    assert(!customPrompt.includes("ONLY THE TRANSLATED LINES."), "saved format-rule overrides are ignored");
    assert(customPrompt.includes(getDefaultFormatRules("en")), "the immutable built-in format rules remain the shared module");
    assert(!customPrompt.includes("Use the Recommended style"), "custom preset does not inherit recommended style text");
    const englishStylePrompt = buildLyricsTranslationPrompt({ lyrics: "I miss you", presetId: "lyrical", targetLocale: "en", promptLibrary });
    assert(englishStylePrompt.includes("Keep every line quiet and close."), "English uses its own style override");
    assert(!englishStylePrompt.includes("保持中文表达安静克制"), "Chinese style override never leaks into English");
    const japanesePrompt = buildLyricsTranslationPrompt({ lyrics: "I miss you", presetId: "lyrical", targetLocale: "ja", promptLibrary });
    assert(japanesePrompt.includes(getDefaultStylePrompt("ja", "lyrical")), "Japanese keeps its localized default style");
    assert(!japanesePrompt.includes("ONLY THE TRANSLATED LINES."), "English format override never leaks into Japanese");
    assertEqual(getTranslationPresets("en", promptLibrary).length, 7, "one hidden default plus two custom presets resolve to seven entries");
    assertEqual(getTranslationPresets("zh", promptLibrary).find((preset) => preset.id === "lyrical")?.name, "安静版", "title override is locale scoped");
    assertEqual(getTranslationPresets("ja", promptLibrary).find((preset) => preset.id === "lyrical")?.name, "抒情的", "title-only edits do not leak across locales");
    const resetChinese = setLocalePromptOverrides(promptLibrary, "zh", { formatRulesOverride: "", styleOverrides: [] });
    assertEqual(getLocalePromptOverrides(resetChinese, "zh").styleOverrides.length, 0, "reset clears only the current locale");
    assertEqual(getLocalePromptOverrides(resetChinese, "en").styleOverrides.length, 1, "reset preserves other locale overrides");
    const normalizedLibrary = normalizeAISettings({
      ...DEFAULT_AI_SETTINGS,
      defaultStyle: "faithful",
      promptLibrary: {
        ...promptLibrary,
        customPresets: [...promptLibrary.customPresets, { id: "custom:third", title: "Third", prompt: "Ignored" }]
      }
    });
    assertEqual(normalizedLibrary.promptLibrary.customPresets.length, 2, "custom preset storage is capped at two");
    assertEqual(normalizedLibrary.defaultStyle, "recommended", "deleting the selected default falls back to recommended");
    const duplicateMigration = normalizePromptLibrary({
      customPresets: [
        { id: "custom:a", title: "A old", prompt: "First" },
        { id: "custom:a", title: "A", prompt: "Updated" },
        { id: "custom:b", title: "B", prompt: "Second" },
        { id: "custom:empty", title: "Empty", prompt: "" }
      ]
    });
    assertEqual(duplicateMigration.customPresets.length, 2, "custom migration filters, deduplicates, then caps at two");
    assertEqual(duplicateMigration.customPresets[1]?.id, "custom:b", "deduplication does not discard a later unique preset");
    assertEqual(duplicateMigration.customPresets[0]?.initialTitle, "A", "legacy custom presets capture their current title as the reset baseline");
    assertEqual(duplicateMigration.customPresets[0]?.initialPrompt, "Updated", "legacy custom presets capture their current prompt as the reset baseline");
    const emptyEditableDraft = normalizePromptLibrary({
      localeOverrides: { zh: { styleOverrides: [{ id: "lyrical", title: "", prompt: "" }] } }
    });
    assertEqual(getLocalePromptOverrides(emptyEditableDraft, "zh").styleOverrides.length, 1, "empty built-in draft remains present while replacing all text");
    assertEqual(cleanAITranslation("```text\n译文如下：\n想念你\n```"), "想念你", "clean AI wrapper text");
    assertThrows(
      () => validateConfiguredSettings({
        baseUrl: "https://api.example.com/v1",
        model: "model",
        temperature: 0.7,
        defaultStyle: "recommended",
        reasoningEnabled: false,
        promptLibrary: DEFAULT_AI_SETTINGS.promptLibrary,
        hasApiKey: false
      }),
      "AI_ERROR:missing_api_key",
      "missing API key validation"
    );
    assertThrows(
      () => validateConfiguredSettings({
        baseUrl: "https://api.example.com/v1",
        model: "",
        temperature: 0.7,
        defaultStyle: "recommended",
        reasoningEnabled: false,
        promptLibrary: DEFAULT_AI_SETTINGS.promptLibrary,
        hasApiKey: true
      }),
      "AI_ERROR:missing_model",
      "missing model validation"
    );
  }

  function centerX(rect: { x: number; width: number }) {
    return rect.x + rect.width / 2;
  }

  function assert(condition: unknown, message: string): asserts condition {
    if (!condition) {
      throw new Error(`Assertion failed: ${message}`);
    }
  }

  function assertEqual<T>(actual: T, expected: T, message: string) {
    if (actual !== expected) {
      throw new Error(`Assertion failed: ${message}. Expected ${String(expected)}, got ${String(actual)}`);
    }
  }

  function assertThrows(action: () => void, expectedMessage: string, message: string) {
    try {
      action();
    } catch (error) {
      assert(error instanceof Error && error.message.includes(expectedMessage), message);
      return;
    }
    throw new Error(`Assertion failed: ${message}. Expected function to throw.`);
  }

  testMonaSansPreset();
  await main();
  }
  await runWithLoadedLocales();
});

test("v32-settings", async () => {
  // Normalization tests intentionally mix legacy, invalid, and current fields to
  // prove migrations preserve valid preferences while clamping unsafe values.
  const defaults = normalizeUserSettings(undefined);
  assert.equal(defaults.previewMotionEnabled, true, "existing preview behavior remains enabled by default");
  assert.equal(defaults.sparkCursorEnabled, true, "decorative feedback remains enabled by default per user feedback");
  assert.equal(normalizeUserSettings({ previewMotionEnabled: true, sparkCursorEnabled: true }).previewMotionEnabled, true);
  assert.equal(normalizeUserSettings({ previewMotionEnabled: true, sparkCursorEnabled: true }).sparkCursorEnabled, true);
  assert.equal(normalizeUserSettings({ previewMotionEnabled: false }).previewMotionEnabled, false);
  assert.equal(normalizeUserSettings({ previewMotionEnabled: "false", sparkCursorEnabled: "false" }).previewMotionEnabled, true);
  assert.equal(normalizeUserSettings({ sparkCursorEnabled: "false" }).sparkCursorEnabled, true);
  assert.equal(resetUserSettings(normalizeUserSettings({ previewMotionEnabled: false, sparkCursorEnabled: false }), { persist: false }).previewMotionEnabled, true);
  for (const acrylic of [false, true]) {
    const system = normalizeUserSettings({ uiThemeMode: "system", uiAcrylicEnabled: acrylic });
    assert.equal(system.uiThemeMode, "system");
    assert.equal(resolveEffectiveUiThemeId(system, true), acrylic ? "dark-acrylic" : "dark");
    assert.equal(resolveEffectiveUiThemeId(system, false), acrylic ? "light-acrylic" : "light");
    assert.equal(resolveEffectiveAppBackgroundColor(system, "#123456", true), acrylic ? "#141821" : "#08090C");
    assert.equal(resolveEffectiveAppBackgroundColor(system, "#123456", false), acrylic ? "#F3F6FA" : "#FFFFFF");
  }
  for (const mode of ["album-dynamic", "dark", "light"] as const) {
    const manual = normalizeUserSettings({ uiThemeMode: mode });
    assert.equal(resolveEffectiveUiThemeId(manual, true), mode);
    assert.equal(resolveEffectiveUiThemeId(manual, false), mode, "system changes preserve existing explicit theme choices");
  }
  assert.equal(defaults.uiThemeMode, DEFAULT_USER_SETTINGS.uiThemeMode);
  assert.equal(defaults.uiTitlebarStyle, "traffic-lights", "new and legacy users keep the traffic lights by default");
  assert.equal(normalizeUserSettings({ uiTitlebarStyle: "windows" }).uiTitlebarStyle, "windows");
  assert.equal(normalizeUserSettings({ uiTitlebarStyle: "traffic-lights" }).uiTitlebarStyle, "traffic-lights");
  assert.equal(normalizeUserSettings({ uiTitlebarStyle: "native" }).uiTitlebarStyle, "traffic-lights", "unknown styles fall back safely");
  assert.equal(defaults.uiAcrylicEnabled, false);
  assert.equal(defaults.reduceMotionEnabled, false);
  assert.equal(defaults.uiAccentMode, "album-dynamic");
  assert.equal(resolveUiAccentColor({ settings: defaults, palette: { colors: [], primary: "#2255AA", dark: "#111827", light: "#FFFFFF", muted: "#64748B", averageLuminance: 0.2, averageSaturation: 0.6, hueVariance: 0.5, isLightCover: false, kind: "colorful" } }), "#2255AA");
  assert.equal("appBackground" in defaults, false);
  assert.equal(defaults.defaultExportPixelRatio, DEFAULT_USER_SETTINGS.defaultExportPixelRatio);
  assert.equal(defaults.defaultExportFormat, "png");
  assert.equal(defaults.defaultShowGeneratedWatermark, false);
  assert.equal(defaults.defaultShowSharedBy, false);
  assert.equal(defaults.defaultSharedByText, "");
  assert.equal(defaults.importHistoryLimit, 10);

  const migrated = normalizeUserSettings({
    sparkCursorEnabled: false,
    reduceMotionEnabled: true,
    uiTheme: "light-blue",
    defaultShowGeneratedWatermark: true,
    defaultShowSharedBy: true,
    defaultSharedByText: "Shared by Test",
    defaultExportFormat: "webp",
    defaultExportQuality: "ultra",
    defaultExportPixelRatio: 99,
    appBackground: { mode: "image-cover", solidColor: "invalid", overlayOpacity: 2, blurAmount: -4 }
  });
  assert.equal(migrated.sparkCursorEnabled, false);
  assert.equal(migrated.reduceMotionEnabled, true);
  assert.equal(migrated.uiThemeMode, "light");
  assert.equal(migrated.defaultExportQuality, "high");
  assert.equal(migrated.defaultExportFormat, "webp");
  assert.equal(migrated.defaultExportPixelRatio, 2);
  assert.equal(migrated.defaultShowGeneratedWatermark, true);
  assert.equal(migrated.defaultShowSharedBy, true);
  assert.equal(migrated.defaultSharedByText, "Shared by Test");
  assert.equal(migrated.importHistoryLimit, 10, "legacy settings migrate without losing fields and receive the default history limit");
  assert.equal("appBackground" in migrated, false, "legacy background settings are safely ignored");
  assert.deepEqual(EXPORT_QUALITY_OPTIONS.map((item) => item.pixelRatio), [1, 1.4, 2]);
  assert.deepEqual(EXPORT_FORMAT_OPTIONS.map((item) => item.id), ["png", "webp", "jpg"]);
  assert.deepEqual(EXPORT_FORMAT_OPTIONS.map((item) => item.mimeType), ["image/png", "image/webp", "image/jpeg"]);
  assert.equal(normalizeUserSettings({ defaultExportFormat: "jpg" }).defaultExportFormat, "jpg");
  assert.equal(normalizeUserSettings({ defaultExportFormat: "svg" }).defaultExportFormat, "png");
  assert.equal(normalizeUserSettings({ importHistoryLimit: 5 }).importHistoryLimit, 5);
  assert.equal(normalizeUserSettings({ importHistoryLimit: 10 }).importHistoryLimit, 10);
  assert.equal(normalizeUserSettings({ importHistoryLimit: "unlimited" }).importHistoryLimit, "unlimited");
  assert.equal(normalizeUserSettings({ importHistoryLimit: "none" }).importHistoryLimit, "none");
  assert.equal(normalizeUserSettings({ importHistoryLimit: 50 }).importHistoryLimit, 10);
  assert.ok(getContrastRatio("#FFFFFF", "#191612") > 15);
  assert.equal(resolveReadableTextColor("#FFFFFF"), "#191612");
  assert.equal(resolveReadableTextTokens("#FFFFFF").primary, "#191612");
  assert.equal(resolveReadableTextTokens("#08090C").primary, "#FFFFFF");

  const legacyCustom = normalizeUserSettings({ uiTheme: "custom" });
  assert.equal(legacyCustom.uiThemeMode, "album-dynamic");
  assert.equal(normalizeUserSettings({ uiTheme: "dark-pink" }).uiThemeMode, "dark");
  assert.equal(normalizeUserSettings({ uiTheme: "dark" }).uiThemeMode, "dark");
  assert.equal(normalizeUserSettings({ uiTheme: "light" }).uiThemeMode, "light");
  assert.equal(resolveEffectiveUiThemeId(normalizeUserSettings({ uiTheme: "dark-acrylic" })), "dark-acrylic");
  assert.equal(resolveEffectiveUiThemeId(normalizeUserSettings({ uiTheme: "light-acrylic" })), "light-acrylic");
  assert.equal(resolveEffectiveUiThemeId(normalizeUserSettings({ uiThemeMode: "album-dynamic", uiAcrylicEnabled: true })), "album-dynamic");
  assert.equal(resolveEffectiveAppBackgroundColor(normalizeUserSettings({ uiTheme: "dark" }), "#123456"), "#08090C");
  assert.equal(resolveEffectiveAppBackgroundColor(normalizeUserSettings({ uiTheme: "light" }), "#123456"), "#FFFFFF");
  assert.equal(resolveEffectiveAppBackgroundColor(normalizeUserSettings({ uiTheme: "dark-acrylic" }), "#080910"), "#141821");
  assert.equal(resolveEffectiveAppBackgroundColor(normalizeUserSettings({ uiTheme: "light-acrylic" }), "#080910"), "#F3F6FA");
  const legacyAccent = normalizeUserSettings({ uiAccentColor: "#123abc" });
  assert.equal(legacyAccent.uiAccentMode, "custom");
  assert.equal(legacyAccent.uiCustomAccentColor, "#123ABC");
  assert.equal(resolveUiAccentColor({ settings: normalizeUserSettings({ uiAccentMode: "preset", uiAccentPreset: "red" }) }), UI_ACCENT_PRESETS.red);
  const imageBackground = normalizeUserSettings({ appBackground: { mode: "image-cover", extractedColor: "#336699" } });
  assert.equal("appBackground" in imageBackground, false);
  assert.equal(resolveEffectiveAppBackgroundColor(imageBackground, "#080910"), "#080910");
  assert.equal(defaults.defaultExportPixelRatio, 2);

  assert.deepEqual(validateUiFontFamily('"Source Han Sans SC", system-ui'), {
    valid: true,
    value: '"Source Han Sans SC", system-ui'
  });
  assert.equal(validateUiFontFamily("Segoe UI; color:red").valid, false);
  assert.equal(validateUiFontFamily("url(https://example.com/font)").valid, false);

  const scopedReset = resetUserSettings(normalizeUserSettings({
    uiThemeMode: "dark",
    uiTitlebarStyle: "windows",
    defaultExportFormat: "webp",
    importHistoryLimit: "none",
    firstLaunchLanguageSelected: true
  }), { persist: false });
  assert.equal(scopedReset.uiThemeMode, DEFAULT_USER_SETTINGS.uiThemeMode);
  assert.equal(scopedReset.uiTitlebarStyle, "traffic-lights", "restore defaults also restores the title bar");
  assert.equal(scopedReset.defaultExportFormat, DEFAULT_USER_SETTINGS.defaultExportFormat);
  assert.equal(scopedReset.importHistoryLimit, "none");
  assert.equal(scopedReset.firstLaunchLanguageSelected, true);

  const normalizedExportDefaults = normalizeUserSettings({
    reduceMotionEnabled: "yes",
    defaultShowGeneratedWatermark: 1,
    defaultShowSharedBy: "true",
    defaultSharedByText: "x".repeat(180)
  });
  assert.equal(normalizedExportDefaults.reduceMotionEnabled, false);
  assert.equal(normalizedExportDefaults.defaultShowGeneratedWatermark, false);
  assert.equal(normalizedExportDefaults.defaultShowSharedBy, false);
  assert.equal(normalizedExportDefaults.defaultSharedByText.length, 120);

  const newCardWithFooterDefaults = applyNewCardFooterDefaults(structuredClone(defaultState), {
    ...defaults,
    defaultShowGeneratedWatermark: true,
    defaultShowSharedBy: true,
    defaultSharedByText: "New card default"
  });
  assert.deepEqual({
    generated: newCardWithFooterDefaults.style.showGeneratedWatermark,
    legacyAlias: newCardWithFooterDefaults.style.showWatermark,
    sharedBy: newCardWithFooterDefaults.style.showSharedBy,
    text: newCardWithFooterDefaults.style.sharedByText
  }, {
    generated: true,
    legacyAlias: true,
    sharedBy: true,
    text: "New card default"
  });

  const loadedDocument = structuredClone(defaultState);
  loadedDocument.song.title = "Already loaded";
  loadedDocument.style.showGeneratedWatermark = false;
  loadedDocument.style.showWatermark = false;
  loadedDocument.style.showSharedBy = true;
  loadedDocument.style.sharedByText = "Document-owned footer";
  const loadedSnapshot = structuredClone(loadedDocument);
  const initializedDocument = hasAuthoredDocument(loadedDocument)
    ? loadedDocument
    : applyNewCardFooterDefaults(loadedDocument, {
      ...defaults,
      defaultShowGeneratedWatermark: true,
      defaultShowSharedBy: false,
      defaultSharedByText: "Changed preference"
    });
  assert.deepEqual(
    initializedDocument,
    loadedSnapshot,
    "new-card footer preferences never overwrite an already loaded document"
  );

  const currentDocument = structuredClone(defaultState);
  currentDocument.url = "https://example.com/song";
  currentDocument.song = {
    source: "apple",
    title: "Song",
    artist: "Artist",
    album: "Album",
    originalCoverUrl: "cover",
    coverUrl: "cover",
    proxiedCoverUrl: "cover",
    originalUrl: "url"
  };
  currentDocument.style.layoutMode = "landscape";
  currentDocument.style.font = "serif-heavy";
  currentDocument.style.showGeneratedWatermark = true;
  currentDocument.style.showWatermark = true;
  currentDocument.style.showSharedBy = true;
  currentDocument.style.sharedByText = "Keep after clear";
  currentDocument.style.translationEnabled = true;
  currentDocument.style.translationText = "translation";
  currentDocument.paletteWarning = "warning";
  const visualStateBeforeClear = {
    layoutMode: currentDocument.style.layoutMode,
    font: currentDocument.style.font,
    showGeneratedWatermark: currentDocument.style.showGeneratedWatermark,
    showWatermark: currentDocument.style.showWatermark,
    showSharedBy: currentDocument.style.showSharedBy,
    sharedByText: currentDocument.style.sharedByText
  };
  const cleared = clearLyricContent(currentDocument as AppState);
  assert.equal(cleared.url, "");
  assert.equal(cleared.song.title, "");
  assert.equal(cleared.lyrics, "");
  assert.equal(cleared.translationText, "");
  assert.deepEqual({
    layoutMode: cleared.style.layoutMode,
    font: cleared.style.font,
    showGeneratedWatermark: cleared.style.showGeneratedWatermark,
    showWatermark: cleared.style.showWatermark,
    showSharedBy: cleared.style.showSharedBy,
    sharedByText: cleared.style.sharedByText
  }, visualStateBeforeClear, "clearing content preserves the current card's visual and footer settings");

  console.log(JSON.stringify({ ok: true, settingsTests: 44 }, null, 2));
});

test("editor-productivity", async () => {
  for (const text of ["", "-", ".", "1.", "1e2", "Infinity", "NaN", "1.83", "1.49", "2.11"]) {
    assert.equal(parsePrecisionValue(text, 1.5, 2.1, 0.05), null, text);
  }
  for (const text of ["1.5", "1.65", "2.10", "1,75"]) {
    assert.equal(parsePrecisionValue(text, 1.5, 2.1, 0.05), Number(text.replace(",", ".")));
  }
  assert.equal(parsePrecisionValue("1001", 720, 1440, 1), 1001);
  assert.equal(parsePrecisionValue("0,79", 0.6, 0.9, 0.01), 0.79);
  for (const value of [undefined, null, 2, "unknown"]) assert.equal(normalizeUserSettings({ uiTextSize: value }).uiTextSize, "standard");
  for (const value of ["standard", "large", "extra-large"] as const) {
    const stored = JSON.parse(JSON.stringify(normalizeUserSettings({ uiTextSize: value, uiThemeMode: "light" })));
    assert.equal(normalizeUserSettings(stored).uiTextSize, value);
    assert.equal(resetUserSettings(stored, { persist: false }).uiTextSize, "standard");
    assert.equal(normalizeUserSettings(stored).uiThemeMode, "light");
  }

  const locales: Locale[] = ["en", "zh", "zh-TW", "fr", "ja", "es"];
  for (const locale of locales) {
    const copy = productivityCopy[locale];
    const t = createT(locale);
    assert.ok(copy.previewUnavailable.length > 0, `${locale} previewUnavailable copy`);
    assert.ok(copy.previewAlwaysVisible.length > 0, `${locale} previewAlwaysVisible copy`);

    const desktopPreviewStep = resolvePreviewCommandState({
      previewAvailable: true,
      previewAlwaysVisible: true,
      previewVisible: true,
      locale
    });
    assert.equal(desktopPreviewStep.disabledReason, copy.previewAlwaysVisible, `${locale} desktop preview disabled`);
    assert.equal(desktopPreviewStep.label, copy.preview, `${locale} disabled preview keeps generic label`);

    const nonPreviewStep = resolvePreviewCommandState({
      previewAvailable: false,
      previewAlwaysVisible: false,
      previewVisible: true,
      locale
    });
    assert.equal(nonPreviewStep.disabledReason, copy.previewUnavailable, `${locale} non-preview view disabled`);

    const nonPreviewDesktop = resolvePreviewCommandState({
      previewAvailable: false,
      previewAlwaysVisible: true,
      previewVisible: true,
      locale
    });
    assert.equal(nonPreviewDesktop.disabledReason, copy.previewUnavailable, `${locale} non-preview takes precedence over wide screen`);

    const guardedPreview = resolvePreviewCommandState({
      guarded: copy.guarded,
      previewAvailable: true,
      previewAlwaysVisible: false,
      previewVisible: true,
      locale
    });
    assert.equal(guardedPreview.disabledReason, copy.guarded, `${locale} guard takes highest precedence`);

    const narrowVisible = resolvePreviewCommandState({
      previewAvailable: true,
      previewAlwaysVisible: false,
      previewVisible: true,
      locale
    });
    assert.equal(narrowVisible.disabledReason, undefined, `${locale} narrow preview step enabled`);
    assert.equal(narrowVisible.label, t("step.hidePreview"), `${locale} enabled visible preview shows Hide Preview`);

    const narrowHidden = resolvePreviewCommandState({
      previewAvailable: true,
      previewAlwaysVisible: false,
      previewVisible: false,
      locale
    });
    assert.equal(narrowHidden.disabledReason, undefined, `${locale} narrow hidden preview enabled`);
    assert.equal(narrowHidden.label, t("step.showPreview"), `${locale} enabled hidden preview shows Show Preview`);
  }

  // #299: cross-step separator navigation locates instead of immediately mutating line 1.
  assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 3, true), true, "cross-step separator navigation locates tool only");
  assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator", locateOnly: true }, 1, true), true, "explicit locateOnly flag is honored");
  assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 1, false), true, "overlay surface separator navigation locates tool only");
  assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 1, true), false, "in-step separator command runs directly at cursor");
  assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "trim" }, 3, true), false, "non-separator tools keep default behavior");

  // #298, #301, #302, #303: verify six-locale copy completeness.
  async function verifyLocaleCopy() {
    for (const locale of locales) {
      const copy = productivityCopy[locale];
      assert.ok(copy.fetchRequiresSongLink.length > 0, `${locale} fetchRequiresSongLink copy`);
      assert.notEqual(copy.search, "Search", `${locale} command button label avoids ambiguous Search`);
      assert.notEqual(copy.search, "搜索", `${locale} command button label avoids ambiguous 搜索`);
      const wsCopy = await loadLyricsWorkspaceCopy(locale);
      assert.ok(wsCopy.instrumentalEmptyHint.length > 0, `${locale} instrumentalEmptyHint copy`);
      assert.ok(wsCopy.switchToLyricsMode.length > 0, `${locale} switchToLyricsMode copy`);
      assert.ok(wsCopy.columnLines.includes("{count}"), `${locale} columnLines copy`);
      assert.ok(wsCopy.addTranslation.length > 0, `${locale} addTranslation copy`);
      assert.ok(wsCopy.lineDiffBadge.includes("{count}"), `${locale} lineDiffBadge copy`);
      assert.ok(wsCopy.lineBudgetCompact.includes("{total}"), `${locale} lineBudgetCompact copy`);
      assert.ok(wsCopy.dismissFeedback.length > 0, `${locale} dismissFeedback copy`);
      assert.ok(wsCopy.resizeWorkspace.length > 0, `${locale} resizeWorkspace copy`);
    }
  }
  void verifyLocaleCopy().then(() => {
    console.log("Precision draft bounds/steps/local decimals, interface-text preference migration/reset, and preview/command/locale checks passed.");
  });
});

test("editor-autosave", async () => {
  const require = createRequire(import.meta.url);
  const { ImportHistoryStore } = require("../../dist-electron/electron/import-history");
  const { EditorDraftAssets } = require("../../dist-electron/electron/editor-draft");
  const settle = async () => { for (let index = 0; index < 15; index++) await Promise.resolve(); };

  async function main() {
    let now = 0;
    let id = 0;
    const timers = new Map<number, { run: () => void; at: number }>();
    const writes: string[] = [];
    let fail = false;
    const controller = new EditorAutosave({
      write: async (text: string) => { if (fail) throw new Error("disk_failed"); writes.push(text); },
      onStatus: () => undefined, now: () => now,
      schedule: ((run: () => void, delay: number) => { timers.set(++id, { run, at: now + delay }); return id; }) as unknown as typeof setTimeout,
      cancel: ((key: number) => timers.delete(key)) as unknown as typeof clearTimeout
    });
    const advance = async (ms: number) => {
      now += ms;
      for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.run(); }
      await settle();
    };
    controller.reset("initial");
    controller.update("first edit");
    await advance(4999);
    assert.deepEqual(writes, []);
    controller.update("last edit");
    await advance(4999);
    assert.deepEqual(writes, []);
    await advance(1);
    assert.deepEqual(writes, ["last edit"]);
    assert.equal(controller.getStatus(), "saved");
    controller.markUnsaved();
    assert.equal(controller.getStatus(), "pending");
    await controller.flush();
    assert.equal(writes.at(-1), "last edit", "failed active-pointer persistence remains retryable without a new edit");
    controller.update("close before 5 seconds");
    await controller.flush();
    assert.equal(writes.at(-1), "close before 5 seconds");
    fail = true;
    controller.update("retryable initial write");
    await advance(5000);
    assert.equal(controller.getStatus(), "error");
    fail = false;
    await controller.flush();
    assert.equal(writes.at(-1), "retryable initial write");
    controller.update("deleted");
    controller.suspend();
    await controller.flush();
    await advance(5000);
    assert.notEqual(writes.at(-1), "deleted");
    controller.reset("new document");
    controller.update("new edit");
    controller.setEnabled(false);
    await controller.flush();
    assert.notEqual(writes.at(-1), "new edit");
    controller.setEnabled(true);
    await controller.flush();
    assert.equal(writes.at(-1), "new edit");
    controller.dispose();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slowWrites: string[] = [];
    const slow = new EditorAutosave({ write: async (text: string) => { slowWrites.push(text); await gate; }, onStatus: () => undefined });
    slow.reset("initial");
    slow.update("old");
    const closing = slow.flush();
    slow.update("newest while saving");
    release();
    await closing;
    assert.deepEqual(slowWrites, ["old", "newest while saving"]);
    assert.equal(slow.getStatus(), "saved");
    slow.dispose();

    let rejectOld!: (error: Error) => void;
    const oldGate = new Promise<void>((_resolve, reject) => { rejectOld = reject; });
    const replacementWrites: string[] = [];
    const replaced = new EditorAutosave({ write: async (value: string) => {
      if (value === "old") await oldGate;
      else replacementWrites.push(value);
    }, onStatus: () => undefined });
    replaced.reset("old");
    replaced.update("old", true);
    const oldFlush = replaced.flush().catch(() => undefined);
    replaced.reset("replacement");
    replaced.update("latest replacement");
    const replacementFlush = replaced.flush();
    rejectOld(new Error("old session failed"));
    await Promise.all([oldFlush, replacementFlush]);
    assert.deepEqual(replacementWrites, ["latest replacement"]);
    assert.equal(replaced.getStatus(), "saved");
    replaced.dispose();

    const blank = createEditorDraftSnapshot(defaultState, { step: 0, exportFormat: "png", exportQuality: "high" });
    const measured = structuredClone(blank);
    measured.style.height += 300;
    measured.style.resolvedTextColor = "#fff";
    measured.style.instrumentalText = "Instrumental Track";
    assert.equal(editorDraftChangeKey(blank), editorDraftChangeKey(measured), "automatic measurement must not create an empty draft");
    measured.style.lyricFontSize += 1;
    assert.notEqual(editorDraftChangeKey(blank), editorDraftChangeKey(measured), "authored style changes are saved");

    const directory = await mkdtemp(path.join(tmpdir(), "lyrics-autosave-test-"));
    try {
      const filePath = path.join(directory, "history.json");
      const store = new ImportHistoryStore({ filePath });
      const state = withLyricPlainText({ ...defaultState, song: { ...defaultState.song, title: "  Draft title  ", album: "  Authored album  " },
        style: { ...defaultState.style, separatorStyle: "line", lyricFontSize: 77, layoutMode: "landscape", customTextColor: "#112233" } }, "\n  line one\n<separator />\n\n尾行🙂\n", "translation\n", true);
      const instrumental = applyEditorStyleChange(state, { ...state.style, contentMode: "instrumental" });
      assert.equal(instrumental.lyricDocument, state.lyricDocument, "a presentation switch preserves structured line identities");
      assert.equal(instrumental.translationText, state.translationText);
      assert.equal(instrumental.translationEnabled, false);
      const modeFile = path.join(directory, "instrumental.json");
      const modeStore = new ImportHistoryStore({ filePath: modeFile });
      const modeLease = await modeStore.beginEditorDraft();
      await modeStore.saveEditorDraft(modeLease.recordId, modeLease.token, 1, JSON.stringify(createEditorDraftSnapshot(instrumental, { step: 2, exportFormat: "png", exportQuality: "low" })));
      const modeDraft = await new ImportHistoryStore({ filePath: modeFile }).getActiveEditorDraft();
      const modeRestored = restoreEditorDraft(defaultState, { recordId: modeDraft.id, snapshot: modeDraft.editorDraft });
      const lyricsRestored = applyEditorStyleChange(modeRestored, { ...modeRestored.style, contentMode: "lyrics", translationEnabled: true });
      assert.equal(lyricsRestored.lyrics, state.lyrics);
      assert.equal(lyricsRestored.translationText, state.translationText, "inactive translation survives persisted instrumental mode and restart");
      assert.deepEqual(lyricsRestored.lyricDocument, state.lyricDocument, "line identities and separators survive restart and mode roundtrip");
      const snapshot = createEditorDraftSnapshot(state, { step: 3, exportFormat: "webp", exportQuality: "medium",
        songInfoDraft: { source: "unknown", title: "unfinished form", artist: "artist" } });
      const lease = await store.beginEditorDraft();
      await store.saveEditorDraft(lease.recordId, lease.token, 1, JSON.stringify(snapshot));
      const firstBackup = JSON.parse(await readFile(filePath + ".bak", "utf8"));
      assert.equal(firstBackup.activeDraftId, lease.recordId, "first save creates a recovery copy");
      assert.deepEqual(firstBackup, JSON.parse(await readFile(filePath, "utf8")));
      assert.equal((await store.list()).records[0].hasEditorDraft, true);
      assert.equal((await store.stats()).manualTotal, 1);
      await store.trim(5);
      const restarted = new ImportHistoryStore({ filePath });
      const active = await restarted.getActiveEditorDraft();
      assert.equal(active.id, lease.recordId);
      assert.equal(active.editorDraft.content.lyrics, state.lyrics);
      assert.equal(active.editorDraft.content.title, "  Draft title  ");
      assert.equal(active.editorDraft.content.album, "  Authored album  ");
      assert.equal(active.editorDraft.style.lyricFontSize, 77);
      assert.equal(active.editorDraft.view.songInfoDraft.title, "unfinished form");
      const restored = restoreEditorDraft(defaultState, { recordId: active.id, snapshot: active.editorDraft });
      assert.equal(restored.lyrics, state.lyrics);
      assert.equal(restored.style.lyricFontSize, 77);
      assert.equal(restored.style.layoutMode, "landscape");
      assert.equal(restored.style.separatorStyle, "line", "separator appearance survives the Electron draft validator and a restart");
      assert.equal(getLyricDocumentRows(restored.lyricDocument).filter((row) => row.isSeparator).length, 1);

      const remoteStore = new ImportHistoryStore({ filePath: path.join(directory, "remote.json") });
      const imported = await remoteStore.upsert({ kind: "search", query: "draft", platform: "netease", songId: "81234",
        display: { title: "draft", artist: "artist", source: "netease" } });
      const remoteLease = await remoteStore.beginEditorDraft(imported.id);
      await remoteStore.saveEditorDraft(imported.id, remoteLease.token, 1, JSON.stringify(snapshot));
      const exported = await remoteStore.exportRemoteHistory();
      const preview = await remoteStore.previewRemoteHistory(exported.json);
      assert.equal(preview.duplicates, 1, "remote JSON copy/paste deduplicates a local full draft");
      assert.equal(preview.added, 0);

      let failDelete = false;
      const failingStore = new ImportHistoryStore({ filePath: path.join(directory, "delete-failure.json"), fs: {
        ...fs, writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
          if (failDelete) throw Object.assign(new Error("disk failure"), { code: "EIO" });
          return fs.writeFile(...args);
        }
      } });
      const durableLease = await failingStore.beginEditorDraft();
      await failingStore.saveEditorDraft(durableLease.recordId, durableLease.token, 1, JSON.stringify(snapshot));
      failDelete = true;
      await assert.rejects(failingStore.remove(durableLease.recordId));
      await assert.rejects(failingStore.clear());
      failDelete = false;
      await failingStore.saveEditorDraft(durableLease.recordId, durableLease.token, 2, JSON.stringify(snapshot));
      assert.equal((await failingStore.list()).total, 1, "failed deletion must not revoke the still-durable draft lease");

      const replacementLease = await store.beginEditorDraft(lease.recordId);
      await assert.rejects(store.saveEditorDraft(lease.recordId, lease.token, 2, JSON.stringify(snapshot)), { code: "stale_draft" });
      await store.saveEditorDraft(replacementLease.recordId, replacementLease.token, 1, JSON.stringify(snapshot));
      await assert.rejects(store.saveEditorDraft(replacementLease.recordId, replacementLease.token, 0, JSON.stringify(snapshot)), { code: "stale_draft" });
      await assert.rejects(store.saveEditorDraft(replacementLease.recordId, replacementLease.token, 2, JSON.stringify({ ...snapshot, coverAsset: "../private" })), { code: "invalid_snapshot" });
      await assert.rejects(store.saveEditorDraft(replacementLease.recordId, replacementLease.token, 2, JSON.stringify({ ...snapshot, style: { ...snapshot.style, lyricFontSize: "bad" } })), { code: "invalid_snapshot" });
      const savedBytes = await readFile(filePath, "utf8");
      assert.ok(!savedBytes.includes("extractedPalette"));
      assert.ok(!savedBytes.includes("landscapePlan"));
      await writeFile(filePath, "{broken");
      const recovered = new ImportHistoryStore({ filePath });
      assert.equal((await recovered.getActiveEditorDraft()).editorDraft.content.lyrics, state.lyrics);

      const covers = new EditorDraftAssets(path.join(directory, "covers"));
      const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const asset = await covers.save(png);
      assert.equal(await covers.read(asset), png);
      assert.equal(await covers.save(png), asset);
      await assert.rejects(covers.read("../../private"));
      await assert.rejects(covers.save("data:image/svg+xml;base64,PHN2Zz4="));
      const hydrated = await covers.hydrate(active.id, { ...snapshot, coverAsset: asset });
      assert.equal(hydrated.coverDataUrl, png);
      const missingPath = path.join(directory, "missing-main.json");
      const missingStore = new ImportHistoryStore({ filePath: missingPath, draftAssets: covers });
      const missingLease = await missingStore.beginEditorDraft();
      const withCover = { ...snapshot, coverAsset: asset, formCoverAsset: asset };
      await missingStore.saveEditorDraft(missingLease.recordId, missingLease.token, 1, JSON.stringify(withCover));
      const savedMissing = JSON.parse(await readFile(missingPath, "utf8"));
      const reorderedBackup = { records: savedMissing.records, activeDraftId: savedMissing.activeDraftId,
        schemaVersion: savedMissing.schemaVersion };
      await writeFile(missingPath + ".bak", JSON.stringify(reorderedBackup));
      await rm(missingPath);
      const missingRestart = new ImportHistoryStore({ filePath: missingPath, draftAssets: covers });
      const restoredMissing = await missingRestart.getActiveEditorDraft();
      assert.equal(restoredMissing.id, missingLease.recordId);
      assert.deepEqual(restoredMissing.editorDraft, savedMissing.records[0].editorDraft);
      const hydratedMissing = await covers.hydrate(restoredMissing.id, restoredMissing.editorDraft);
      assert.equal(hydratedMissing.coverDataUrl, png);
      assert.equal(hydratedMissing.formCoverDataUrl, png);
      assert.equal(JSON.parse(await readFile(missingPath, "utf8")).activeDraftId, missingLease.recordId);
      await missingRestart.remove(missingLease.recordId);
      await rm(missingPath);
      assert.equal(await new ImportHistoryStore({ filePath: missingPath }).getActiveEditorDraft(), null,
        "missing primary cannot resurrect deleted drafts from a reduced backup");
      const freshPath = path.join(directory, "fresh.json");
      assert.equal((await new ImportHistoryStore({ filePath: freshPath }).list()).total, 0);
      for (const badBackup of ["{broken", JSON.stringify({ ...firstBackup, activeDraftId: "missing" }),
        JSON.stringify({ ...firstBackup, records: [...firstBackup.records, { id: "invalid" }] })]) {
        const badPath = path.join(directory, "bad-backup.json");
        await writeFile(badPath + ".bak", badBackup);
        const badStore = new ImportHistoryStore({ filePath: badPath });
        assert.equal(await badStore.getActiveEditorDraft(), null, "invalid backup is not a successful recovery");
        assert.equal((await badStore.list()).notice, null);
        assert.equal(await readFile(badPath + ".bak", "utf8"), badBackup, "invalid evidence stays available");
      }
      const removeLease = await recovered.beginEditorDraft(active.id);
      await recovered.remove(active.id);
      await assert.rejects(recovered.saveEditorDraft(active.id, removeLease.token, 1, JSON.stringify(snapshot)), { code: "stale_draft" });
      assert.equal(await recovered.getActiveEditorDraft(), null);
      assert.equal((await new ImportHistoryStore({ filePath }).list()).total, 0);
    } finally {
      assert.equal(path.dirname(directory), tmpdir());
      await rm(directory, { recursive: true, force: true });
    }
    console.log("editor autosave: 5s debounce, close flush, retries, in-flight edits, disabled/deleted states, full restart, stale leases, cover assets and corrupt recovery passed");
  }
  await main();
});

test("draft-lifecycle", async () => {
  const require = createRequire(import.meta.url);
  const { ImportHistoryStore } = require("../../dist-electron/electron/import-history");
  const { EditorDraftAssets, ORPHAN_RETENTION_MS } = require("../../dist-electron/electron/editor-draft");

  async function main() {
    const root = await mkdtemp(path.join(tmpdir(), "draft-lifecycle-"));
    const snapshot = createEditorDraftSnapshot(defaultState, { step: 1, exportFormat: "png", exportQuality: "high" });
    try {
      for (const scheme of Object.values(FONT_SCHEME_PRESETS)) {
        const filePath = path.join(root, `font-${scheme.presetId}.json`);
        const store = new ImportHistoryStore({ filePath });
        const lease = await store.beginEditorDraft();
        const draft = structuredClone(snapshot);
        draft.style.fontScheme = scheme;
        const controller = new EditorAutosave<typeof draft>({
          write: async (value) => { await store.saveEditorDraft(lease.recordId, lease.token, 1, JSON.stringify(value)); },
          onStatus: () => undefined
        });
        controller.reset(snapshot);
        controller.update(draft, true);
        const shutdown = new ShutdownCoordinator();
        shutdown.register("editor-draft", () => controller.flush());
        await shutdown.flushAll();
        assert.deepEqual((await new ImportHistoryStore({ filePath }).getActiveEditorDraft()).editorDraft.style.fontScheme, scheme,
          `${scheme.presetId}: close before debounce must save and restore every selectable preset`);
        controller.dispose();
      }
      for (const limit of [5, 10, "none", "unlimited"]) {
        const filePath = path.join(root, `limit-${limit}.json`);
        const store = new ImportHistoryStore({ filePath });
        for (let i = 0; i < 12; i++) await store.upsert({ kind: "search", query: `song ${i}`, platform: "netease",
          songId: String(10000 + i), display: { title: `song ${i}`, artist: "artist", source: "netease" } }, "unlimited");
        const lease = await store.beginEditorDraft();
        await store.saveEditorDraft(lease.recordId, lease.token, 1, JSON.stringify(snapshot));
        const before = await readFile(filePath, "utf8");
        const confirmation = { expectedVersion: (await store.stats()).version,
          confirmedTrimCount: limit === "unlimited" ? 0 : 12 - (limit === "none" ? 0 : Number(limit)) };
        await assert.rejects(store.applyLimitTransaction(limit, confirmation, async () => { throw new Error("preferences failed"); }));
        assert.equal(await readFile(filePath, "utf8"), before, "failed settings transaction restores the entire document");
        assert.equal((await new ImportHistoryStore({ filePath }).getActiveEditorDraft()).id, lease.recordId);
        const result = await store.applyLimitTransaction(limit, confirmation, async () => ({ limit }));
        assert.equal(result.trimmed, confirmation.confirmedTrimCount);
        assert.equal((await new ImportHistoryStore({ filePath }).getActiveEditorDraft()).id, lease.recordId);
        await store.remove(lease.recordId);
        assert.equal(await new ImportHistoryStore({ filePath }).getActiveEditorDraft(), null);
      }

      const directory = path.join(root, "draft-covers");
      const assets = new EditorDraftAssets(directory);
      const filePath = path.join(root, "assets.json");
      const store = new ImportHistoryStore({ filePath, draftAssets: assets });
      const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const old = new Date(Date.now() - ORPHAN_RETENTION_MS - 60000);
      const age = (id: string) => utimes(path.join(directory, id), old, old);
      const asset = await store.saveEditorDraftCover(png);
      const first = await store.beginEditorDraft();
      const second = await store.beginEditorDraft();
      for (const lease of [first, second]) await store.saveEditorDraft(lease.recordId, lease.token, 1,
        JSON.stringify({ ...snapshot, coverAsset: asset, formCoverAsset: asset }));
      await age(asset);
      await store.remove(first.recordId);
      assert.equal(await assets.read(asset), png, "shared reference survives deletion");
      await store.saveEditorDraft(second.recordId, second.token, 2, JSON.stringify(snapshot));
      assert.equal(await assets.read(asset), png, "previous draft in recovery backup retains its cover");
      await store.saveEditorDraft(second.recordId, second.token, 3, JSON.stringify(snapshot));
      await assert.rejects(assets.read(asset), { code: "ENOENT" }, "replacement retires old cover after backup rotates");

      await store.saveEditorDraftCover(png);
      await store.clear();
      assert.equal(await assets.read(asset), png, "in-flight image gets a bounded grace period");
      await age(asset);
      // Re-saving a still-open local cover renews the grace period even if the ID is identical.
      await store.saveEditorDraftCover(png);
      await store.collectDraftAssets();
      assert.equal(await assets.read(asset), png);
      await age(asset);
      const partial = `${asset}.tmp-12345678-1234-1234-1234-123456789abc`;
      await writeFile(path.join(directory, partial), "interrupted");
      await age(partial);
      await writeFile(path.join(directory, "unrelated.txt"), "keep");
      await new ImportHistoryStore({ filePath, draftAssets: assets }).initialize();
      assert.deepEqual(await readdir(directory), ["unrelated.txt"], "restart clears expired orphans and interrupted writes only");
      const suspended = await store.beginEditorDraft();
      await assert.rejects(store.saveEditorDraft(suspended.recordId, suspended.token, 1,
        JSON.stringify({ ...snapshot, coverAsset: asset })), { code: "ENOENT" }, "suspended writers cannot commit a collected image");
      assert.equal((await store.stats()).total, 0);
      await store.saveEditorDraftCover(png);
      await store.saveEditorDraft(suspended.recordId, suspended.token, 1, JSON.stringify({ ...snapshot, coverAsset: asset }));
      assert.equal((await store.getActiveEditorDraft()).editorDraft.coverAsset, asset, "same revision retries after recreating its asset");
      await age(asset);
      await store.clear();
      await assert.rejects(assets.read(asset), { code: "ENOENT" }, "clear releases both primary and recovery references");

      await store.saveEditorDraftCover(png);
      await age(asset);
      await writeFile(`${filePath}.bak`, "{broken");
      await store.collectDraftAssets();
      assert.equal(await assets.read(asset), png, "unreadable recovery evidence fails closed");
    } finally {
      assert.equal(path.dirname(root), tmpdir());
      await rm(root, { recursive: true, force: true });
    }
    console.log("draft lifecycle: settings trim/restart/rollback, shared covers, recovery rotation, grace renewal and orphan cleanup passed");
  }
  await main();
});

test("examples", async () => {
  const locales: Locale[] = ["zh", "zh-TW", "en", "fr", "ja", "es"];
  const forbiddenSizeKeys = ["height", "width", "cardHeight", "canvasHeight", "autoHeight", "ratio"] as const;
  const hexColorPattern = /^#[0-9A-F]{6}$/i;

  // Examples carry content and palette intent only; responsive card dimensions
  // must remain derived by the live layout engine.
  function effectiveLineCount(value: string) {
    return value.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  }

  assert.ok(EXAMPLE_SONGS.length > 0, "at least one example song is configured");

  const ids = new Set<string>();
  const allowedLanguages = new Set(EXAMPLE_TRANSLATION_LANGUAGES);

  for (const example of EXAMPLE_SONGS) {
    assert.ok(!ids.has(example.id), `duplicate example id: ${example.id}`);
    ids.add(example.id);

    assert.ok(example.title.trim(), `${example.id} title`);
    assert.ok(example.artist.trim(), `${example.id} artist`);
    assert.ok(example.album.trim(), `${example.id} album`);
    assert.ok(example.url.trim(), `${example.id} url`);
    assert.ok(example.lyrics.trim(), `${example.id} lyrics`);
    assert.ok(allowedLanguages.has(example.originalLanguage), `${example.id} original language is supported`);
    assert.ok(example.palette, `${example.id} palette`);
    assert.ok(example.palette.colors.length >= 2 && example.palette.colors.length <= 6, `${example.id} palette color count`);
    for (const color of example.palette.colors) {
      assert.match(color, hexColorPattern, `${example.id} palette color ${color}`);
    }
    assert.equal(example.palette.extractedFrom, "album-cover", `${example.id} palette source`);

    const expectedTranslations = locales.filter((locale) => {
      if (locale === example.originalLanguage) {
        return false;
      }
      return !(locale === "zh" && example.originalLanguage === "zh-TW") &&
        !(locale === "zh-TW" && example.originalLanguage === "zh");
    });
    assert.equal(example.translations.length, expectedTranslations.length, `${example.id} translations length`);

    const rawExample = example as unknown as Record<string, unknown>;
    for (const key of forbiddenSizeKeys) {
      assert.ok(!(key in rawExample), `${example.id} must not include ${key}`);
    }

    const lyricLineCount = effectiveLineCount(example.lyrics);
    const translationLanguages = new Set<string>();

    for (const translation of example.translations) {
      assert.ok(allowedLanguages.has(translation.language), `${example.id} ${translation.language} is supported`);
      assert.ok(!translationLanguages.has(translation.language), `${example.id} duplicate ${translation.language}`);
      translationLanguages.add(translation.language);
      assert.notEqual(translation.language, example.originalLanguage, `${example.id} translations exclude original language`);
      assert.ok(translation.label.trim(), `${example.id} ${translation.language} label`);
      assert.ok(translation.text.trim(), `${example.id} ${translation.language} text`);
      assert.equal(
        effectiveLineCount(translation.text),
        lyricLineCount,
        `${example.id} ${translation.language} line count`
      );
    }

    for (const locale of locales) {
      const resolved = resolveExampleTranslation(example, locale);
      const isChineseCrossLocale =
        (locale === "zh" && example.originalLanguage === "zh-TW") ||
        (locale === "zh-TW" && example.originalLanguage === "zh");

      if (locale === example.originalLanguage || isChineseCrossLocale) {
        assert.equal(resolved.text, "", `${example.id} keeps ${locale} translation empty`);
        assert.equal(resolved.language, locale, `${example.id} resolves ${locale}`);
      } else {
        assert.ok(resolved.text.trim(), `${example.id} resolves ${locale}`);
        assert.ok(
          example.translations.some((translation) => translation.language === resolved.language),
          `${example.id} resolved ${locale} is configured`
        );
      }
    }
  }

  console.log(`Example song data tests passed (${EXAMPLE_SONGS.length} examples)`);
});

test("settings-wing", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  // UI visibility, focus, persistence and navigation are exercised by the browser
  // and packaged settings suites. Keep direct routing and reset behavior here.
  const genericPresetDestination = createSettingsDestination("ai", ["library", "preset", "lyrical"]);
  assert.deepEqual(genericPresetDestination, { section: "ai", path: ["library", "preset", "lyrical"] });
  assert.equal(resolveAISettingsPage(genericPresetDestination.path), "preset:lyrical");
  assert.equal(sameSettingsDestination(genericPresetDestination, createSettingsDestination("ai", ["library", "preset", "lyrical"])), true);
  assert.equal(sameSettingsDestination(genericPresetDestination, createSettingsDestination("ai", ["library"])), false);
  const routeContext = { locale: "zh" as const, settings: DEFAULT_AI_SETTINGS };
  assert.deepEqual(
    getSettingsRouteBreadcrumbs(createSettingsDestination("ai"), settingsCopy.zh.ai, routeContext).map((item) => item.label),
    [getAIPromptUiCopy("zh").workspace],
    "the AI root omits the redundant sidebar category crumb"
  );
  assert.deepEqual(
    getSettingsRouteBreadcrumbs(createSettingsDestination("ai", ["api"]), settingsCopy.zh.ai, routeContext).map((item) => item.label),
    [getAIPromptUiCopy("zh").workspace, getAIPromptUiCopy("zh").apiConfiguration],
    "AI child pages retain their complete internal breadcrumb path"
  );
  const hiddenSettings = {
    ...DEFAULT_AI_SETTINGS,
    promptLibrary: { ...DEFAULT_AI_SETTINGS.promptLibrary, hiddenStyleIds: ["lyrical" as const] }
  };
  assert.equal(isExistingPage("preset:lyrical", hiddenSettings, null), false, "hidden built-in preset history is invalid");
  assert.equal(isExistingPage("preset:custom:missing", hiddenSettings, null), false, "missing custom preset history is invalid");
  assert.equal(isExistingPage("draft:custom:new", hiddenSettings, { id: "custom:new", title: "", prompt: "" }), true, "active draft page remains valid without persistence");

  const resetLibrary = resetPromptLibraryToInitial({
    localeOverrides: { zh: { formatRulesOverride: "changed", styleOverrides: [{ id: "lyrical", title: "changed", prompt: "changed" }] } },
    hiddenStyleIds: ["faithful"],
    customPresets: [{ id: "custom:reset", title: "Changed", prompt: "Changed prompt", initialTitle: "Original", initialPrompt: "Original prompt" }]
  });
  assert.deepEqual(resetLibrary.localeOverrides, {}, "reset all clears every localized override");
  assert.deepEqual(resetLibrary.hiddenStyleIds, [], "reset all restores removed defaults");
  assert.equal(resetLibrary.customPresets[0]?.title, "Original", "reset all restores a custom preset title");
  assert.equal(resetLibrary.customPresets[0]?.prompt, "Original prompt", "reset all restores a custom preset prompt");

  for (const locale of ["zh", "zh-TW", "en", "fr", "ja", "es"] satisfies Locale[]) {
    const copy = settingsCopy[locale];
    const aiCopy = getAIUiCopy(locale);
    const promptCopy = getAIPromptUiCopy(locale);
    assert.ok(aiCopy.loadFailed.trim(), `${locale} loadFailed`);
    assert.ok(aiCopy.saveFailed.trim(), `${locale} saveFailed`);
    for (const [key, value] of Object.entries(promptCopy)) {
      assert.ok(value.trim(), `${locale} prompt copy ${key}`);
    }
    for (const key of [
      "generalDescription",
      "appearanceDescription",
      "exportDescription",
      "aiDescription",
      "aboutDescription",
      "reduceMotion",
      "reduceMotionDescription",
      "defaultGeneratedWatermark",
      "defaultGeneratedWatermarkDescription",
      "defaultSharedBy",
      "defaultSharedByDescription",
      "defaultSharedByText",
      "defaultSharedByPlaceholder",
      "clearAlreadyEmpty"
    ] as const) {
      assert.ok(copy[key].trim(), `${locale} ${key}`);
    }
  }

  console.log(JSON.stringify({ ok: true, settingsRoutingAndCopy: true }, null, 2));

  }
  await runWithLoadedLocales();
});

test("support-addresses", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  const { createSupportAddressCopier } = createRequire(import.meta.url)("../../dist-electron/electron/support-addresses.js") as {
    createSupportAddressCopier: (clipboard: { writeText: (text: string) => void }) => (event: unknown, id: unknown) => boolean;
  };

  async function main() {
    const writes: string[] = [];
    const copyAddress = createSupportAddressCopier({ writeText: (text: string) => { writes.push(text); } });
    for (const invalid of [null, undefined, {}, ["tron"], "__proto__", "TRON", "xlayer ", "0x8499979b198c97a7c1cc67a8303532f4b8da0059"]) {
      assert.equal(copyAddress(null, invalid), false);
    }
    assert.equal(writes.length, 0, "unrecognized input never reaches the native clipboard");
    for (const method of SUPPORT_METHODS) {
      assert.equal(copyAddress(null, method.id), true);
      assert.equal(writes.at(-1), method.address);
    }
    assert.throws(() => createSupportAddressCopier({ writeText: () => { throw new Error("unavailable"); } })(null, "tron"), /unavailable/);
    assert.deepEqual(SUPPORT_METHODS.map(({ network, address }) => [network, address]), [
      ["TRON", "TNdPVGkb3BtZh6hmmU1jcSdvrhAZqqhw9u"],
      ["X Layer", "0x8499979b198c97a7c1cc67a8303532f4b8da0059"]
    ]);
    for (const method of SUPPORT_METHODS) {
      const svg = readFileSync(`public${method.qr}`);
      // Independent decoder verifies the actual shipped QR, including at display size.
      for (const size of [160, 192, 384]) {
        const { data, info } = await sharp(svg).resize(size, size).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
        assert.equal(decoded?.data, method.address, `${method.network} QR at ${size}px`);
      }
      const icon = readFileSync(`public${method.icon}`, "utf8");
      assert.doesNotMatch(icon, /<script|<foreignObject|(?:href|src)=|\bon\w+=/i);
    }
    const support = createSettingsDestination("about", ["support"]);
    assert.deepEqual(support.path, ["support"]);
    assert.deepEqual(createSettingsDestination("about", ["support", "bad"]).path, []);
    assert.deepEqual(createSettingsDestination("general", ["support"]).path, []);
    for (const locale of Object.keys(settingsCopy) as Locale[]) {
      const crumbs = getSettingsRouteBreadcrumbs(support, settingsCopy[locale].about, { locale, settings: DEFAULT_AI_SETTINGS });
      assert.deepEqual(crumbs.map(({ label }) => label), [settingsCopy[locale].about, settingsCopy[locale].supportAuthor]);
      assert.deepEqual(crumbs[0].destination, { section: "about", path: [] });
    }
    console.log("Support addresses, decoded QR assets and six-language navigation passed.");
  }
  await main();
  }
  await runWithLoadedLocales();
});

test("toast-queue", async () => {
  const shortSuccessDuration = getToastDurationMs("Saved", "success");
  const shortWarningDuration = getToastDurationMs("Please wait", "warning");
  const shortErrorDuration = getToastDurationMs("Export failed", "error");
  const longWarningDuration = getToastDurationMs(
    "This document still contains many non-empty logical lines and needs a longer reading window",
    "warning"
  );
  const cjkWarningDuration = getToastDurationMs(
    "当前内容仍有较多非空逻辑行，请删减原文或已启用的译文后重试",
    "warning"
  );

  assert.ok(shortSuccessDuration >= 2800 && shortSuccessDuration <= 5200);
  assert.ok(shortWarningDuration >= 3800 && shortWarningDuration <= 8000);
  assert.ok(shortErrorDuration >= 4200 && shortErrorDuration <= 8000);
  assert.ok(longWarningDuration > shortWarningDuration, "longer Latin copy receives more reading time");
  assert.ok(cjkWarningDuration > shortWarningDuration, "longer CJK copy receives more reading time");

  let queue: ToastNotice[] = [];
  queue = add(queue, 1, "first", "success", 0, 5000).notices;
  queue = add(queue, 2, "middle", "warning", 0, 1000).notices;
  queue = add(queue, 3, "latest", "error", 0, 3000).notices;
  assert.deepEqual(getVisibleToastNotices(queue).map((notice) => notice.message), ["first", "middle", "latest"]);

  queue = expireToastNotices(queue, 1001, 5, true) as ToastNotice[];
  assert.deepEqual(
    getVisibleToastNotices(queue).map((notice) => notice.message),
    ["first", "latest"],
    "an independently expiring middle notice leaves stable neighbors in chronological order"
  );

  let repeatedQueue: ToastNotice[] = [];
  repeatedQueue = add(repeatedQueue, 10, "same message", "warning", 0, 2000).notices;
  repeatedQueue = add(repeatedQueue, 11, "another message", "success", 0, 4000).notices;
  const repeated = add(repeatedQueue, 12, "same message", "warning", 750, 5000);
  repeatedQueue = repeated.notices;
  assert.equal(repeated.repeated, true);
  assert.equal(repeatedQueue.length, 2, "an exact repeat does not create another stack item");
  assert.equal(repeatedQueue[0].id, 10, "an exact repeat keeps the original stable identity");
  assert.equal(repeatedQueue[0].revision, 1, "an exact repeat advances the refresh animation revision");
  assert.equal(repeatedQueue[0].expiresAt, 5750, "an exact repeat refreshes only its own lifetime");
  assert.equal(repeatedQueue[1].expiresAt, 4000, "neighboring notice lifetimes remain unchanged");

  repeatedQueue = add(repeatedQueue, 13, "same message", "error", 800, 5000).notices;
  assert.equal(repeatedQueue.length, 3, "the same copy with a different tone remains semantically distinct");

  let capacityQueue: ToastNotice[] = [];
  capacityQueue = add(capacityQueue, 20, "one", "success", 0, 5000, 3).notices;
  capacityQueue = add(capacityQueue, 21, "two", "warning", 0, 1000, 3).notices;
  capacityQueue = add(capacityQueue, 22, "three", "error", 0, 5000, 3).notices;
  capacityQueue = add(capacityQueue, 23, "four", "success", 0, 4000, 3).notices;
  assert.equal(capacityQueue[3].stage, "pending");
  assert.equal(capacityQueue[3].expiresAt, null, "a queued notice does not spend its lifetime before display");

  capacityQueue = expireToastNotices(capacityQueue, 1001, 3, true) as ToastNotice[];
  assert.deepEqual(
    getVisibleToastNotices(capacityQueue).map((notice) => notice.message),
    ["one", "three", "four"],
    "a pending notice fills the exact gap left by a middle expiration"
  );
  const promoted = capacityQueue.find((notice) => notice.message === "four");
  assert.equal(promoted?.expiresAt, 5001, "a promoted notice starts its full lifetime when shown");

  const paused = pauseToastNotices(capacityQueue, 1500);
  assert.ok(paused.filter((notice) => notice.stage === "visible").every((notice) => notice.expiresAt === null));
  const resumed = resumeToastNotices(paused, 9000);
  const resumedFirst = resumed.find((notice) => notice.message === "one");
  assert.equal(resumedFirst?.expiresAt, 12500, "visibility pause preserves the remaining lifetime");

  console.log(JSON.stringify({
    ok: true,
    shortSuccessDuration,
    shortWarningDuration,
    shortErrorDuration,
    longWarningDuration,
    cjkWarningDuration
  }, null, 2));

  function add(
    notices: ToastNotice[],
    id: number,
    message: string,
    tone: ToastTone,
    now: number,
    durationMs: number,
    capacity = 5
  ) {
    return enqueueToastNotice(notices, {
      id,
      message,
      tone,
      now,
      durationMs,
      capacity,
      running: true
    });
  }
});
