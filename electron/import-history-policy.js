const crypto = require("node:crypto");
const defaultPath = require("node:path");
const defaultPath = require("node:path");
const {
  DEFAULT_IMPORT_HISTORY_LIMIT,
  IMPORT_HISTORY_LIMITS,
  IMPORT_HISTORY_SCHEMA_VERSION,
  SONG_SOURCES,
  boundedString,
  hostnameForUrl,
  isRemoteHistoryRecord,
  normalizeAbsolutePath,
  normalizeHttpUrl
} = require("./import-history-primitives");

function importHistoryDedupeKey(record, path = defaultPath) {
  if (record.editorDraft || record.kind === "draft") return `draft:${record.id}`;
  if (isRemoteHistoryRecord(record) && record.importedFromJson) return `remote-json:${record.id}`;
  if (record.kind === "manual-save") return `manual-save:${record.id}`;
  if (record.kind === "search") {
    return `song:${record.source.platform}:${record.source.songId.toLowerCase()}`;
  }
  if (record.kind === "link") {
    const url = record.source.finalUrl || record.source.normalizedUrl;
    // Prefer a platform song identity so tracking/query variants collapse to the same history record.
    return platformSongKey(record.display.source, url) || `url:${normalizeHttpUrl(url).toLowerCase()}`;
  }
  const normalizedPath = normalizeAbsolutePath(record.source.path, path);
  const pathKey = process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
  return `${record.kind}:${pathKey}`;
}

function platformSongKey(source, value) {
  const normalized = normalizeHttpUrl(value);
  if (!normalized) return "";
  try {
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    if (host === "music.163.com" || host.endsWith(".music.163.com")) {
      const id = url.searchParams.get("id") || url.pathname.match(/\/song\/(\d+)/)?.[1];
      if (id && /^\d+$/.test(id)) return `song:netease:${id}`;
    }
    if (host === "open.spotify.com") {
      const id = url.pathname.match(/^\/track\/([A-Za-z0-9]+)(?:\/|$)/)?.[1];
      if (id) return `song:spotify:${id.toLowerCase()}`;
    }
    if (host === "y.qq.com" || host.endsWith(".y.qq.com")) {
      const id = url.searchParams.get("songmid") || url.pathname.match(/\/songDetail\/([A-Za-z0-9]+)/i)?.[1];
      if (id) return `song:qq:${id.toLowerCase()}`;
    }
    if (host === "music.apple.com" || host.endsWith(".music.apple.com")) {
      const id = url.searchParams.get("i") || url.pathname.match(/\/(\d+)(?:\?|$)/)?.[1];
      if (id && /^\d+$/.test(id)) return `song:apple:${id}`;
    }
    if (SONG_SOURCES.has(source) && source !== "unknown") {
      return `url:${source}:${normalized.toLowerCase()}`;
    }
  } catch {
    return "";
  }
  return "";
}

function withHistoryLimit(document, limit) {
  const normalized = normalizeImportHistoryLimit(limit);
  if (normalized === "unlimited") {
    return { ...document, schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records: [...document.records] };
  }
  const automaticLimit = normalized === "none" ? 0 : normalized;
  let automaticCount = 0;
  return {
    ...document,
    schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION,
    records: document.records.filter((record) => {
      if (record.kind === "manual-save" || record.editorDraft || record.kind === "draft") return true;
      automaticCount += 1;
      return automaticCount <= automaticLimit;
    })
  };
}

function importHistoryDocumentVersion(document) {
  // The digest binds destructive trim confirmation to record content and ordering without exposing it.
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(document.records))
    .digest("base64url");
}

function normalizeImportHistoryLimit(value) {
  return IMPORT_HISTORY_LIMITS.has(value) ? value : DEFAULT_IMPORT_HISTORY_LIMIT;
}

function toPublicImportHistoryRecord(record) {
  let detail = "";
  if (record.kind === "link") {
    detail = hostnameForUrl(record.source.finalUrl || record.source.normalizedUrl);
  } else if (record.kind === "search") {
    detail = hostnameForUrl(record.source.pageUrl) || record.source.platform;
  } else if (record.kind !== "manual-save" && record.kind !== "draft") {
    detail = record.source.fileName;
  }
  return {
    id: record.id,
    kind: record.kind,
    title: record.display.title,
    artist: record.display.artist,
    album: record.display.album,
    source: record.display.source,
    importedAt: record.lastUsedAt,
    detail,
    ...(record.editorDraft ? { hasEditorDraft: true } : {}),
    ...(isRemoteHistoryRecord(record) ? { hasLyricsSnapshot: Boolean(record.lyricsSnapshot) } : {}),
    ...(record.display.remoteCoverUrl ? { remoteCoverUrl: record.display.remoteCoverUrl } : {})
  };
}


module.exports = {
  importHistoryDedupeKey,
  importHistoryDocumentVersion,
  normalizeImportHistoryLimit,
  platformSongKey,
  toPublicImportHistoryRecord,
  withHistoryLimit
};
