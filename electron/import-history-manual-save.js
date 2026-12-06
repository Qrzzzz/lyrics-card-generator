const { MAX_DRAFT_BYTES } = require("./editor-draft");
const {
  LEGACY_MANUAL_SAVE_ENVELOPE_VERSION,
  LEGACY_MANUAL_SAVE_SNAPSHOT_FIELDS,
  LEGACY_MANUAL_SAVE_ENVELOPE_PREFIX,
  MANUAL_SAVE_ENVELOPE_VERSION,
  MANUAL_SAVE_ENVELOPE_PREFIX,
  MANUAL_SAVE_SNAPSHOT_FIELDS,
  MANUAL_SAVE_STRING_LIMITS,
  MAX_MANUAL_SAVE_ENVELOPE_BYTES,
  MAX_MANUAL_SAVE_JSON_DEPTH,
  MAX_MANUAL_SAVE_V2_BYTES,
  MAX_RECORD_BYTES,
  SONG_SOURCES,
  boundedString,
  isObject,
  normalizeDisplay,
  normalizeParseMethod
} = require("./import-history-primitives");
const { normalizeManualHttpUrl, normalizeManualHttpUrlDetails, normalizeManualSongUrls } = require("./import-history-url-identity");
const { isCanonicalLyricDocumentV2, serializeLyricDocumentTrack } = require("../shared/lyrics-document-v2-contract");

function normalizeRemoteLyricsSnapshot(input) {
  if (!jsonLikeTreeFitsWithinByteLimit(input, MAX_MANUAL_SAVE_V2_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH) ||
      !isObject(input) || typeof input.lyrics !== "string" || input.lyrics.length > 120_000 ||
      typeof input.translationText !== "string" || input.translationText.length > 120_000 ||
      typeof input.translationEnabled !== "boolean") return null;
  // JSON member order is not significant in the public transfer format. Canonicalize
  // only structure; never trim, split, truncate or infer the authored text.
  const doc = input.lyricDocument;
  if (!isObject(doc) || !Array.isArray(doc.blocks)) return null;
  const formatting = (value) => isObject(value) ? {
    sourcePresent: value.sourcePresent, translationPresent: value.translationPresent,
    sourceSeparatorAfter: value.sourceSeparatorAfter, translationSeparatorAfter: value.translationSeparatorAfter
  } : value;
  const canonical = {
    schemaVersion: doc.schemaVersion, id: doc.id, revision: doc.revision,
    ...(doc.formatting !== undefined ? { formatting: isObject(doc.formatting) ? {
      sourcePrefix: doc.formatting.sourcePrefix, translationPrefix: doc.formatting.translationPrefix
    } : doc.formatting } : {}),
    blocks: doc.blocks.map((block) => !isObject(block) || !Array.isArray(block.units) ? block : ({
      id: block.id,
      ...(block.formatting !== undefined ? { formatting: formatting(block.formatting) } : {}),
      units: block.units.map((unit) => !isObject(unit) ? unit : ({
        id: unit.id, source: unit.source,
        ...(unit.translation !== undefined ? { translation: unit.translation } : {})
      }))
    }))
  };
  const lyricDocument = normalizeManualLyricDocument(canonical, input.lyrics, input.translationText);
  return lyricDocument ? { lyrics: input.lyrics, translationText: input.translationText,
    translationEnabled: input.translationEnabled, lyricDocument } : null;
}


function normalizeManualSnapshot(input, kind = "manual-cover") {
  if (!isObject(input)) return null;
  if (kind === "draft" && (!jsonLikeTreeFitsWithinByteLimit(input, MAX_DRAFT_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH) ||
    typeof input.title !== "string" || input.title.length > 512 || typeof input.artist !== "string" || input.artist.length > 1024 ||
    (input.album !== undefined && (typeof input.album !== "string" || input.album.length > 512)) ||
    !SONG_SOURCES.has(input.source) || typeof input.translationEnabled !== "boolean" ||
    typeof input.lyrics !== "string" || input.lyrics.length > 120_000 || typeof input.translationText !== "string" || input.translationText.length > 120_000)) return null;
  const title = boundedString(input.title, 512);
  const artist = boundedString(input.artist, 512);
  const source = SONG_SOURCES.has(input.source) ? input.source : "unknown";
  const originalUrl = normalizeManualHttpUrlDetails(input.originalUrl);
  const finalUrl = normalizeManualHttpUrlDetails(input.finalUrl);
  const songUrls = kind === "manual-save"
    ? normalizeManualSongUrls(originalUrl, finalUrl)
    : { originalUrl: originalUrl.url, finalUrl: finalUrl.url };
  if (!songUrls) return null;
  const snapshot = {
    title: kind === "draft" ? input.title : title,
    artist: kind === "draft" ? input.artist : artist,
    album: kind === "draft" ? input.album ?? "" : boundedString(input.album, 512),
    source,
    originalUrl: songUrls.originalUrl,
    finalUrl: songUrls.finalUrl,
    lyrics: boundedString(input.lyrics, 120_000, false),
    translationText: boundedString(input.translationText, 120_000, false),
    translationEnabled: input.translationEnabled === true
  };
  const lyricDocument = normalizeManualLyricDocument(
    input.lyricDocument,
    snapshot.lyrics,
    snapshot.translationText
  );
  if (lyricDocument) snapshot.lyricDocument = lyricDocument;
  else if (input.lyricDocument !== undefined) return null;
  if (kind === "manual-save" || kind === "draft") {
    snapshot.explicit = input.explicit === true;
    snapshot.originalCoverUrl = normalizeManualHttpUrl(input.originalCoverUrl);
    snapshot.coverUrl = normalizeManualHttpUrl(input.coverUrl);
    snapshot.parseMethod = normalizeParseMethod(input.parseMethod);
    if (kind === "manual-save" && !isMeaningfulManualSaveSnapshot(snapshot)) return null;
  }
  return snapshot;
}


function normalizeManualSaveDisplay(snapshot) {
  return normalizeDisplay({
    title: snapshot.title,
    artist: snapshot.artist,
    album: snapshot.album,
    source: snapshot.source,
    remoteCoverUrl: snapshot.originalCoverUrl || snapshot.coverUrl
  }, "manual-save");
}

// Require one canonical JSON representation so preload and main validate the same bounded data protocol.

function parseManualSaveEnvelope(value) {
  if (
    typeof value !== "string" ||
    value.length > MAX_MANUAL_SAVE_ENVELOPE_BYTES ||
    Buffer.byteLength(value, "utf8") > MAX_MANUAL_SAVE_ENVELOPE_BYTES ||
    (!value.startsWith(MANUAL_SAVE_ENVELOPE_PREFIX) &&
      !value.startsWith(LEGACY_MANUAL_SAVE_ENVELOPE_PREFIX)) ||
    !value.endsWith("}")
  ) return null;
  let envelope;
  try { envelope = JSON.parse(value); } catch { return null; }
  if (!isObject(envelope) || Object.getPrototypeOf(envelope) !== Object.prototype) return null;
  const keys = Object.keys(envelope);
  if (keys.length !== 2 || keys[0] !== "version" || keys[1] !== "snapshot") return null;
  const version = envelope.version;
  if (
    (version !== MANUAL_SAVE_ENVELOPE_VERSION && version !== LEGACY_MANUAL_SAVE_ENVELOPE_VERSION) ||
    !manualSaveSnapshotFieldsFit(envelope.snapshot, version)
  ) return null;
  try {
    return JSON.stringify(envelope) === value
      ? normalizeManualSnapshot(envelope.snapshot, "manual-save")
      : null;
  } catch {
    return null;
  }
}
function isCanonicalManualSaveEnvelope(value) {
  return parseManualSaveEnvelope(value) !== null;
}
function manualSaveSnapshotFieldsFit(input, version = MANUAL_SAVE_ENVELOPE_VERSION) {
  const maximumBytes = version === LEGACY_MANUAL_SAVE_ENVELOPE_VERSION ? MAX_RECORD_BYTES : MAX_MANUAL_SAVE_V2_BYTES;
  const expectedFields = version === LEGACY_MANUAL_SAVE_ENVELOPE_VERSION
    ? LEGACY_MANUAL_SAVE_SNAPSHOT_FIELDS
    : MANUAL_SAVE_SNAPSHOT_FIELDS;
  if (!jsonLikeTreeFitsWithinByteLimit(input, maximumBytes, MAX_MANUAL_SAVE_JSON_DEPTH) || !isObject(input)) return false;
  const keys = Object.keys(input);
  if (keys.length !== expectedFields.length || keys.some((key, index) => key !== expectedFields[index])) return false;
  const fieldsFit = Object.entries(MANUAL_SAVE_STRING_LIMITS).every(([field, limit]) => (
    typeof input[field] === "string" && input[field].length <= limit
  ));
  if (!fieldsFit || !SONG_SOURCES.has(input.source) || typeof input.explicit !== "boolean" ||
      typeof input.translationEnabled !== "boolean") return false;
  if (version === LEGACY_MANUAL_SAVE_ENVELOPE_VERSION) return true;
  return isCanonicalLyricDocumentV2(input.lyricDocument) &&
    serializeLyricDocumentTrack(input.lyricDocument, "source") === input.lyrics &&
    serializeLyricDocumentTrack(input.lyricDocument, "translation") === input.translationText;
}
function normalizeManualLyricDocument(value, lyrics, translationText) {
  if (value === undefined) return null;
  if (
    !jsonLikeTreeFitsWithinByteLimit(value, MAX_MANUAL_SAVE_V2_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH) ||
    !isCanonicalLyricDocumentV2(value) ||
    serializeLyricDocumentTrack(value, "source") !== lyrics ||
    serializeLyricDocumentTrack(value, "translation") !== translationText
  ) return null;
  return {
    schemaVersion: 2,
    id: value.id,
    revision: value.revision,
    ...(value.formatting ? { formatting: { ...value.formatting } } : {}),
    blocks: value.blocks.map((block) => ({
      id: block.id,
      ...(block.formatting ? { formatting: { ...block.formatting } } : {}),
      units: block.units.map((unit) => ({
        id: unit.id,
        source: [...unit.source],
        ...(unit.translation ? { translation: [...unit.translation] } : {})
      }))
    }))
  };
}
/**
 * IPC Structured Clone and JSON.parse provide plain data trees. Enforce bounded
 * depth/node/byte budgets and reject accessor properties for direct service callers.
 */
function jsonLikeTreeFitsWithinByteLimit(root, maximumBytes, maximumDepth) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0 ||
      !Number.isSafeInteger(maximumDepth) || maximumDepth < 0) return false;
  const pending = [{ value: root, depth: 0 }];
  let visited = 0;
  try {
    while (pending.length) {
      const { value, depth } = pending.pop();
      visited += 1;
      if (depth > maximumDepth || visited > 100_000) return false;
      if (value === null || typeof value === "string" || typeof value === "boolean") continue;
      if (typeof value === "number") {
        if (!Number.isFinite(value)) return false;
        continue;
      }
      if (typeof value !== "object") return false;
      if (Array.isArray(value)) {
        if (Object.getPrototypeOf(value) !== Array.prototype) return false;
        const keys = Reflect.ownKeys(value);
        if (keys.length !== value.length + 1 || !keys.includes("length")) return false;
        for (let index = 0; index < value.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
          pending.push({ value: descriptor.value, depth: depth + 1 });
        }
        continue;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) return false;
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string") return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
        pending.push({ value: descriptor.value, depth: depth + 1 });
      }
    }
    const serialized = JSON.stringify(root);
    return typeof serialized === "string" && Buffer.byteLength(serialized, "utf8") <= maximumBytes;
  } catch {
    return false;
  }
}

function isMeaningfulManualSaveSnapshot(snapshot) {
  return Boolean(
    snapshot.source !== "unknown" ||
    snapshot.explicit ||
    snapshot.title ||
    snapshot.artist ||
    snapshot.album ||
    snapshot.originalCoverUrl ||
    snapshot.coverUrl ||
    snapshot.originalUrl ||
    snapshot.finalUrl ||
    snapshot.parseMethod ||
    snapshot.lyrics.trim() ||
    snapshot.translationText.trim() ||
    snapshot.translationEnabled
  );
}


module.exports = {
  isCanonicalManualSaveEnvelope,
  jsonLikeTreeFitsWithinByteLimit,
  normalizeManualLyricDocument,
  normalizeManualSaveDisplay,
  normalizeManualSnapshot,
  normalizeRemoteLyricsSnapshot,
  parseManualSaveEnvelope
};
