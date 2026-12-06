const crypto = require("node:crypto");
const {
  MAX_HISTORY_TRANSFER_BYTES,
  MAX_HISTORY_TRANSFER_RECORDS,
  MAX_MANUAL_SAVE_JSON_DEPTH,
  historyError,
  isObject,
  isRemoteHistoryRecord
} = require("./import-history-primitives");
const { jsonLikeTreeFitsWithinByteLimit } = require("./import-history-manual-save");
const { normalizeImportHistoryRecord } = require("./import-history-normalization");
const { importHistoryDedupeKey, withHistoryLimit } = require("./import-history-policy");

function parseRemoteHistoryTransfer(text, path) {
  if (typeof text !== "string" || text.length > MAX_HISTORY_TRANSFER_BYTES ||
      Buffer.byteLength(text, "utf8") > MAX_HISTORY_TRANSFER_BYTES) throw historyError("transfer_too_large");
  let input;
  try { input = JSON.parse(text); } catch { throw historyError("invalid_transfer"); }
  if (!jsonLikeTreeFitsWithinByteLimit(input, MAX_HISTORY_TRANSFER_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH) ||
      !isObject(input) || input.format !== "lyrics-card-remote-history" || input.version !== 1 ||
      !Array.isArray(input.records) || input.records.length === 0 || input.records.length > MAX_HISTORY_TRANSFER_RECORDS) {
    throw historyError("invalid_transfer");
  }
  return input.records.map((candidate, index) => {
    if (!isRemoteHistoryRecord(candidate) || !candidate.lyricsSnapshot) throw historyError("invalid_transfer");
    const record = normalizeImportHistoryRecord({ ...candidate, id: `transfer-${index}`, importedFromJson: true }, path);
    if (!record) throw historyError("invalid_transfer");
    // Incoming cover data is discarded even if another producer included it.
    delete record.display.remoteCoverUrl;
    return record;
  });
}

function remoteHistoryContentKey(record, path) {
  const snapshot = record.lyricsSnapshot;
  const content = snapshot ? {
    lyrics: snapshot.lyrics, translationText: snapshot.translationText, translationEnabled: snapshot.translationEnabled,
    formatting: snapshot.lyricDocument.formatting,
    blocks: snapshot.lyricDocument.blocks.map((block) => ({
      formatting: block.formatting,
      units: block.units.map((unit) => ({ source: unit.source, translation: unit.translation }))
    }))
  } : null;
  // JSON transfer compares source + authored lyrics, independent of local draft ownership.
  return importHistoryDedupeKey({ ...record, editorDraft: undefined, importedFromJson: false }, path) + ":" +
    crypto.createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

function remoteHistoryImportPlan(document, candidates, limit, path) {
  const known = new Set(document.records.filter(isRemoteHistoryRecord).map((record) => remoteHistoryContentKey(record, path)));
  const existingIds = new Set(document.records.map((record) => record.id));
  const additions = [];
  let duplicates = 0;
  for (const candidate of candidates) {
    const key = remoteHistoryContentKey(candidate, path);
    if (known.has(key)) { duplicates += 1; continue; }
    known.add(key);
    let id = candidate.id;
    while (existingIds.has(id)) id = `_${id}`;
    existingIds.add(id);
    additions.push({ ...candidate, id });
  }
  // A duplicate-only import is a no-op, including when a preference limit changed.
  const next = additions.length ? withHistoryLimit({ ...document, records: [...additions, ...document.records] }, limit) : document;
  const addedIds = new Set(additions.map((record) => record.id));
  const added = next.records.filter((record) => addedIds.has(record.id)).length;
  return {
    document: next,
    preview: {
      version: crypto.createHash("sha256").update(JSON.stringify({ document, candidates, limit })).digest("hex"),
      added, duplicates,
      trimmed: document.records.length + additions.length - next.records.length
    }
  };
}


module.exports = { parseRemoteHistoryTransfer, remoteHistoryContentKey, remoteHistoryImportPlan };
