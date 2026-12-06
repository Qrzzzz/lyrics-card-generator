const defaultPath = require("node:path");
const defaultPath = require("node:path");
const { MAX_DRAFT_BYTES, normalizeEditorDraft } = require("./editor-draft");
const {
  IMPORT_HISTORY_SCHEMA_VERSION,
  LEGACY_IMPORT_HISTORY_SCHEMA_VERSION,
  MAX_MANUAL_SAVE_RECORD_BYTES,
  MAX_RECORD_BYTES,
  HISTORY_KINDS,
  boundedString,
  extractHttpUrl,
  isObject,
  isRemoteHistoryRecord,
  normalizeAbsolutePath,
  normalizeDisplay,
  normalizeHttpUrl,
  normalizeId,
  normalizeTimestamp
} = require("./import-history-primitives");
const {
  normalizeManualSnapshot,
  normalizeManualSaveDisplay,
  normalizeRemoteLyricsSnapshot
} = require("./import-history-manual-save");
const { validateImportFileDescriptor } = require("./import-history-file-stream");

function emptyHistoryDocument() {
  return { schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records: [] };
}

function normalizeImportHistoryDocument(input, path = defaultPath) {
  if (
    !isObject(input) ||
    (input.schemaVersion !== LEGACY_IMPORT_HISTORY_SCHEMA_VERSION && input.schemaVersion !== IMPORT_HISTORY_SCHEMA_VERSION) ||
    !Array.isArray(input.records)
  ) {
    return null;
  }
  const records = [];
  const recordIds = new Set();
  for (const candidate of input.records) {
    // Schema 1 predates trusted manual snapshots, so such records are never migrated forward.
    if (input.schemaVersion === LEGACY_IMPORT_HISTORY_SCHEMA_VERSION && candidate?.kind === "manual-save") continue;
    const record = normalizeImportHistoryRecord(candidate, path);
    if (!record) continue;
    if (recordIds.has(record.id)) continue;
    recordIds.add(record.id);
    records.push(record);
  }
  return { schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records,
    ...(records.some((record) => record.id === input.activeDraftId && record.editorDraft) ? { activeDraftId: input.activeDraftId } : {}) };
}

function normalizeImportHistoryRecord(input, path = defaultPath) {
  if (!isObject(input) || !HISTORY_KINDS.has(input.kind)) return null;
  const id = normalizeId(input.id);
  const createdAt = normalizeTimestamp(input.createdAt);
  const lastUsedAt = normalizeTimestamp(input.lastUsedAt);
  if (!id || createdAt === null || lastUsedAt === null) return null;
  let snapshot;
  const editorDraft = input.editorDraft === undefined ? undefined
    : normalizeEditorDraft(input.editorDraft, (content) => normalizeManualSnapshot(content, "draft"));
  if (editorDraft === null || (input.kind === "draft" && !editorDraft)) return null;
  const display = editorDraft ? normalizeManualSaveDisplay(editorDraft.content) : input.kind === "manual-save"
    ? (() => {
        snapshot = normalizeManualSnapshot(input.snapshot, "manual-save");
        return snapshot ? normalizeManualSaveDisplay(snapshot) : null;
      })()
    : normalizeDisplay(input.display, input.kind);
  if (!display) return null;

  let source;
  if (input.kind === "link") {
    source = normalizeLinkSource(input.source ?? input);
  } else if (input.kind === "search") {
    source = normalizeSearchSource(input.source ?? input);
  } else if (input.kind !== "manual-save" && input.kind !== "draft") {
    source = normalizeFileSource(input.source ?? input.file, input.kind, path);
  }
  if (input.kind !== "manual-save" && input.kind !== "draft" && !source) return null;
  if (input.kind === "manual-save" && editorDraft) snapshot = editorDraft.content;

  if (input.kind === "manual-cover") {
    snapshot = normalizeManualSnapshot(input.snapshot, "manual-cover");
    if (!snapshot) return null;
  }
  const lyricsSnapshot = isRemoteHistoryRecord(input) && input.lyricsSnapshot !== undefined
    ? normalizeRemoteLyricsSnapshot(input.lyricsSnapshot) : undefined;
  if (lyricsSnapshot === null) return null;
  const record = {
    id,
    kind: input.kind,
    createdAt,
    lastUsedAt: Math.max(createdAt, lastUsedAt),
    display,
    ...(source ? { source } : {}),
    ...(snapshot ? { snapshot } : {}),
    ...(lyricsSnapshot ? { lyricsSnapshot } : {}),
    ...(editorDraft ? { editorDraft } : {}),
    ...(isRemoteHistoryRecord(input) && input.importedFromJson === true ? { importedFromJson: true } : {})
  };
  const maximumRecordBytes = editorDraft ? MAX_DRAFT_BYTES + MAX_MANUAL_SAVE_RECORD_BYTES : input.kind === "manual-save" || snapshot?.lyricDocument || lyricsSnapshot
    ? MAX_MANUAL_SAVE_RECORD_BYTES
    : MAX_RECORD_BYTES;
  return Buffer.byteLength(JSON.stringify(record), "utf8") <= maximumRecordBytes ? record : null;
}


function normalizeLinkSource(input) {
  if (!isObject(input)) return null;
  const extracted = extractHttpUrl(input.inputUrl);
  const inputUrl = normalizeHttpUrl(extracted);
  const normalizedUrl = normalizeHttpUrl(input.normalizedUrl) || normalizeHttpUrl(extracted);
  const finalUrl = normalizeHttpUrl(input.finalUrl);
  if (!inputUrl && !normalizedUrl && !finalUrl) return null;
  return {
    ...(inputUrl ? { inputUrl } : {}),
    ...(normalizedUrl ? { normalizedUrl } : {}),
    ...(finalUrl ? { finalUrl } : {})
  };
}

function normalizeSearchSource(input) {
  if (!isObject(input)) return null;
  const query = boundedString(input.query, 1024);
  const platform = boundedString(input.platform, 32).toLowerCase();
  const songId = boundedString(input.songId, 256);
  const pageUrl = normalizeHttpUrl(input.pageUrl);
  if (!query || platform !== "netease" || !/^\d{1,32}$/.test(songId)) return null;
  return { query, platform, songId, ...(pageUrl ? { pageUrl } : {}) };
}

function normalizeFileSource(input, kind, path = defaultPath) {
  if (!isObject(input)) return null;
  const filePath = normalizeAbsolutePath(input.path, path);
  if (!filePath) return null;
  const validation = validateImportFileDescriptor(kind, filePath, {
    size: input.size,
    mtimeMs: input.mtimeMs,
    isFile: true
  }, path);
  if (!validation.ok) return null;
  return {
    path: filePath,
    fileName: boundedString(input.fileName, 512) || path.basename(filePath),
    size: validation.size,
    mtimeMs: validation.mtimeMs
  };
}


function normalizeManualSaveWriteRecord(snapshot, metadata, path = defaultPath) {
  return normalizeImportHistoryRecord({
    kind: "manual-save",
    id: metadata.id,
    createdAt: metadata.createdAt,
    lastUsedAt: metadata.lastUsedAt,
    snapshot
  }, path);
}


module.exports = {
  emptyHistoryDocument,
  normalizeFileSource,
  normalizeImportHistoryDocument,
  normalizeImportHistoryRecord,
  normalizeLinkSource,
  normalizeManualSaveWriteRecord,
  normalizeSearchSource
};
