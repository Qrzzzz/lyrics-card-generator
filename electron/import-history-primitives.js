const defaultPath = require("node:path");

const IMPORT_HISTORY_SCHEMA_VERSION = 2;
const LEGACY_IMPORT_HISTORY_SCHEMA_VERSION = 1;
const DEFAULT_IMPORT_HISTORY_LIMIT = 10;
const IMPORT_HISTORY_LIMITS = new Set(["none", 5, 10, "unlimited"]);
const MAX_RECORD_BYTES = 512 * 1024;
const MAX_HISTORY_TRANSFER_BYTES = 16 * 1024 * 1024;
const MAX_HISTORY_TRANSFER_RECORDS = 1000;
const MAX_MANUAL_SAVE_V2_BYTES = 2 * 1024 * 1024;
const MAX_MANUAL_SAVE_JSON_DEPTH = 128;
const LEGACY_MANUAL_SAVE_ENVELOPE_VERSION = 1;
const MANUAL_SAVE_ENVELOPE_VERSION = 2;
const MANUAL_SAVE_ENVELOPE_PREFIX = `{"version":${MANUAL_SAVE_ENVELOPE_VERSION},"snapshot":`;
const LEGACY_MANUAL_SAVE_ENVELOPE_PREFIX = `{"version":${LEGACY_MANUAL_SAVE_ENVELOPE_VERSION},"snapshot":`;
const MAX_MANUAL_SAVE_ENVELOPE_BYTES = MAX_MANUAL_SAVE_V2_BYTES + Buffer.byteLength(`${MANUAL_SAVE_ENVELOPE_PREFIX}}`, "utf8");
// Structured v2 snapshots may repeat text alongside stable IDs, so they use a
// separate 2 MiB cap. Stored records additionally repeat bounded display metadata.
const MAX_MANUAL_SAVE_RECORD_BYTES = MAX_MANUAL_SAVE_V2_BYTES + (32 * 1024);
const LEGACY_MANUAL_SAVE_SNAPSHOT_FIELDS = Object.freeze([
  "source",
  "title",
  "artist",
  "album",
  "explicit",
  "originalCoverUrl",
  "coverUrl",
  "originalUrl",
  "finalUrl",
  "parseMethod",
  "lyrics",
  "translationText",
  "translationEnabled"
]);
const MANUAL_SAVE_SNAPSHOT_FIELDS = Object.freeze([
  ...LEGACY_MANUAL_SAVE_SNAPSHOT_FIELDS,
  "lyricDocument"
]);
const MANUAL_SAVE_STRING_LIMITS = Object.freeze({
  title: 512,
  artist: 512,
  album: 512,
  originalCoverUrl: 8192,
  coverUrl: 8192,
  originalUrl: 8192,
  finalUrl: 8192,
  parseMethod: 128,
  lyrics: 120_000,
  translationText: 120_000
});
const NETEASE_MANUAL_IDENTITY_HOSTS = new Set(["music.163.com", "y.music.163.com"]);
const APPLE_MANUAL_IDENTITY_HOSTS = new Set(["music.apple.com"]);
const QQ_MANUAL_IDENTITY_HOSTS = new Set(["y.qq.com"]);
const SPOTIFY_MANUAL_IDENTITY_HOSTS = new Set(["open.spotify.com", "play.spotify.com"]);
const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_IMPORT_FILE_STREAM_TTL_MS = 2 * 60 * 1000;
const DEFAULT_IMPORT_FILE_STREAMS_PER_SENDER = 4;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const AUDIO_EXTENSIONS = new Set([".mp3", ".flac", ".m4a"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const HISTORY_KINDS = new Set(["link", "search", "local-audio", "manual-cover", "manual-save", "draft"]);
const SONG_SOURCES = new Set(["qq", "netease", "apple", "spotify", "unknown"]);

function isRemoteHistoryRecord(record) {
  return record?.kind === "link" || record?.kind === "search";
}


function normalizeDisplay(input, kind) {
  if (!isObject(input)) return null;
  const title = boundedString(input.title, 512);
  const artist = boundedString(input.artist, 512);
  const album = boundedString(input.album, 512);
  const source = boundedString(input.source, 64).toLowerCase() || "unknown";
  const remoteCoverUrl = normalizeHttpUrl(input.remoteCoverUrl);
  if (!title && !artist && kind !== "manual-cover" && kind !== "manual-save") return null;
  return {
    title,
    artist,
    album,
    source,
    ...(remoteCoverUrl ? { remoteCoverUrl } : {})
  };
}


function normalizeParseMethod(value) {
  const method = boundedString(value, 128);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(method) ? method : "";
}


function normalizeHttpUrl(value) {
  const text = boundedString(value, 8192);
  if (!text || text.startsWith("blob:") || text.startsWith("data:")) return "";
  try {
    const url = new URL(text);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return "";
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return "";
  }
}


function extractHttpUrl(value) {
  return boundedString(value, 8192).match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? "";
}

function asciiLowercase(value) {
  return value.replace(/[A-Z]/gu, (character) => (
    String.fromCharCode(character.charCodeAt(0) + 0x20)
  ));
}

function hostnameForUrl(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeAbsolutePath(value, path = defaultPath) {
  const text = boundedString(value, 32_768);
  if (!text || !path.isAbsolute(text)) return "";
  return path.normalize(text);
}

function historySearchText(record) {
  const source = record.source ?? {};
  const snapshot = record.snapshot ?? {};
  return normalizeSearchText([
    record.display.title,
    record.display.artist,
    record.display.album,
    record.display.source,
    record.kind,
    source.fileName,
    source.inputUrl,
    source.normalizedUrl,
    source.finalUrl,
    source.query,
    source.platform,
    source.songId,
    source.pageUrl,
    snapshot.parseMethod
  ].filter(Boolean).join("\n"));
}

function normalizeSearchText(value) {
  return boundedString(value, 4096).toLocaleLowerCase();
}

function boundedString(value, maximum, trim = true) {
  if (typeof value !== "string") return "";
  const text = trim ? value.trim() : value;
  return text.slice(0, maximum);
}

function normalizeId(value) {
  const id = boundedString(value, 128);
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : "";
}

function normalizeTimestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= MAX_TIMESTAMP_MS
    ? Math.floor(number)
    : null;
}

function boundedInteger(value, minimum, maximum, fallback) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, number));
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function historyError(code) {
  /** @type {NodeJS.ErrnoException} */
  const error = new Error(code);
  error.code = code;
  return error;
}

module.exports = {
  APPLE_MANUAL_IDENTITY_HOSTS,
  AUDIO_EXTENSIONS,
  DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
  DEFAULT_IMPORT_FILE_STREAMS_PER_SENDER,
  DEFAULT_IMPORT_FILE_STREAM_TTL_MS,
  DEFAULT_IMPORT_HISTORY_LIMIT,
  HISTORY_KINDS,
  IMAGE_EXTENSIONS,
  IMPORT_HISTORY_LIMITS,
  IMPORT_HISTORY_SCHEMA_VERSION,
  LEGACY_IMPORT_HISTORY_SCHEMA_VERSION,
  LEGACY_MANUAL_SAVE_ENVELOPE_VERSION,
  LEGACY_MANUAL_SAVE_SNAPSHOT_FIELDS,
  LEGACY_MANUAL_SAVE_ENVELOPE_PREFIX,
  MANUAL_SAVE_ENVELOPE_PREFIX,
  MANUAL_SAVE_ENVELOPE_VERSION,
  MANUAL_SAVE_SNAPSHOT_FIELDS,
  MANUAL_SAVE_STRING_LIMITS,
  MAX_AUDIO_BYTES,
  MAX_HISTORY_TRANSFER_BYTES,
  MAX_HISTORY_TRANSFER_RECORDS,
  MAX_IMAGE_BYTES,
  MAX_MANUAL_SAVE_ENVELOPE_BYTES,
  MAX_MANUAL_SAVE_JSON_DEPTH,
  MAX_MANUAL_SAVE_RECORD_BYTES,
  MAX_MANUAL_SAVE_V2_BYTES,
  MAX_RECORD_BYTES,
  MAX_TIMESTAMP_MS,
  NETEASE_MANUAL_IDENTITY_HOSTS,
  QQ_MANUAL_IDENTITY_HOSTS,
  SONG_SOURCES,
  SPOTIFY_MANUAL_IDENTITY_HOSTS,
  asciiLowercase,
  boundedInteger,
  boundedString,
  extractHttpUrl,
  historyError,
  historySearchText,
  hostnameForUrl,
  isObject,
  isRemoteHistoryRecord,
  normalizeDisplay,
  normalizeHttpUrl,
  normalizeId,
  normalizeParseMethod,
  normalizeSearchText,
  normalizeTimestamp,
  normalizeAbsolutePath
};
