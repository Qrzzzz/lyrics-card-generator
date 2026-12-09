const { extractAppleTrackId, extractNeteaseSongId, extractQQSongId, extractSpotifyTrackSegment } = require("../shared/song-url-identity");
const { MAX_DRAFT_BYTES, normalizeEditorDraft } = require("./editor-draft");
const defaultPath = require("node:path");
const crypto = require("node:crypto");
const defaultFs = require("node:fs/promises");
const { z } = require("zod");
const { isCanonicalLyricDocumentV2, serializeLyricDocumentTrack } = require("../shared/lyrics-document-v2-contract");

// --- Primitives & Budgets ---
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
const SONG_SOURCE_VALUES = ["qq", "netease", "apple", "spotify", "unknown"] as const;
const SongSourceSchema = z.enum(SONG_SOURCE_VALUES);
const ManualSaveSnapshotFieldsSchema = z.object({
  source: SongSourceSchema,
  title: z.string().max(512),
  artist: z.string().max(512),
  album: z.string().max(512),
  explicit: z.boolean(),
  originalCoverUrl: z.string().max(8192),
  coverUrl: z.string().max(8192),
  originalUrl: z.string().max(8192),
  finalUrl: z.string().max(8192),
  parseMethod: z.string().max(128),
  lyrics: z.string().max(120_000),
  translationText: z.string().max(120_000),
  translationEnabled: z.boolean()
});
const DraftSnapshotInputSchema = z.object({
  title: z.string().max(512),
  artist: z.string().max(1024),
  album: z.string().max(512).optional(),
  source: SongSourceSchema,
  translationEnabled: z.boolean(),
  lyrics: z.string().max(120_000),
  translationText: z.string().max(120_000)
});
const RemoteLyricsSnapshotInputSchema = z.object({
  lyrics: z.string().max(120_000),
  translationText: z.string().max(120_000),
  translationEnabled: z.boolean(),
  lyricDocument: z.object({
    schemaVersion: z.unknown(),
    id: z.unknown(),
    revision: z.unknown(),
    formatting: z.unknown().optional(),
    blocks: z.array(z.unknown())
  })
});
const ImportHistoryDocumentInputSchema = z.object({
  schemaVersion: z.union([z.literal(LEGACY_IMPORT_HISTORY_SCHEMA_VERSION), z.literal(IMPORT_HISTORY_SCHEMA_VERSION)]),
  records: z.array(z.unknown()),
  activeDraftId: z.string().optional()
});
const RemoteHistoryTransferSchema = z.object({
  format: z.literal("lyrics-card-remote-history"),
  version: z.literal(1),
  records: z.array(z.unknown()).min(1).max(MAX_HISTORY_TRANSFER_RECORDS)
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

function historyError(code: string) {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

// --- Atomic Storage ---
async function renameHistoryFile(fs, source, target) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(source, target); return; }
    catch (error) {
      if (attempt >= 3 || !["EACCES", "EBUSY", "EPERM"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, [10, 40, 100][attempt]));
    }
  }
}

async function writeHistoryRecoveryCopy(fs, target, document, observe = (_event, _detail) => {}) {
  const temporary = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    const serialized = JSON.stringify(document);
    const bytes = Buffer.byteLength(serialized, "utf8");
    observe("backup-serialize", { bytes });
    observe("backup-write", { bytes });
    await fs.writeFile(temporary, serialized, { encoding: "utf8", mode: 0o600 });
    const handle = await fs.open(temporary, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
    await renameHistoryFile(fs, temporary, target);
  } finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
}

// --- Manual URL Identity ---
function normalizeManualHttpUrl(value) {
  return normalizeManualHttpUrlDetails(value).url;
}

function normalizeManualHttpUrlDetails(value) {
  const normalized = normalizeHttpUrl(value);
  if (!normalized) return { url: "", identityKey: "", identityState: "absent" };
  const url = new URL(normalized);
  const identity = manualUrlIdentity(value, url);
  if (identity.state === "ambiguous") {
    return { url: "", identityKey: "", identityState: "ambiguous" };
  }
  // Drop arbitrary query/hash data, then restore only provider-specific identity fields.
  url.search = "";
  for (const [key, identityValue] of identity.parameters) {
    url.searchParams.set(key, identityValue);
  }
  if (identity.pathname) url.pathname = identity.pathname;
  const sanitized = url.toString();
  return sanitized.length <= 8192
    ? { url: sanitized, identityKey: identity.key, identityState: identity.state }
    : { url: "", identityKey: "", identityState: "absent" };
}

function normalizeManualSongUrls(original, final) {
  if (original.identityState === "ambiguous" || final.identityState === "ambiguous") {
    return null;
  }
  if (original.identityKey && final.identityKey && original.identityKey !== final.identityKey) {
    return null;
  }
  // Store one sanitized provenance URL; conflicting original/final song identities are rejected above.
  const selected = original.identityState === "unique"
    ? original
    : final.identityState === "unique"
      ? final
      : original.url
        ? original
        : final;
  const provenanceUrl = selected.url;
  return { originalUrl: provenanceUrl, finalUrl: provenanceUrl };
}

// Recognize identities only on exact provider hosts/routes and canonical, non-duplicated parameters.
function manualUrlIdentity(value, normalizedUrl) {
  const absentIdentity = { state: "absent", key: "", parameters: [], pathname: "" };
  const ambiguousIdentity = { state: "ambiguous", key: "", parameters: [], pathname: "" };
  let original;
  try {
    original = new URL(boundedString(value, 8192));
  } catch {
    return absentIdentity;
  }

  if (
    original.protocol !== "https:" ||
    original.port ||
    normalizedUrl.protocol !== "https:" ||
    normalizedUrl.port
  ) {
    return absentIdentity;
  }

  const host = normalizedUrl.hostname.toLowerCase();
  const originalPath = original.pathname;
  const hashRoute = original.hash.startsWith("#/") ? original.hash.slice(1) : "";
  const hashQueryIndex = hashRoute.indexOf("?");
  const hashPath = hashQueryIndex >= 0 ? hashRoute.slice(0, hashQueryIndex) : hashRoute;
  const hashParameters = new URLSearchParams(hashQueryIndex >= 0 ? hashRoute.slice(hashQueryIndex + 1) : "");
  const parameters = (names) => {
    const canonicalNames = new Set(names);
    const foldedNames = new Set(names.map(asciiLowercase));
    return [original.searchParams, hashParameters].flatMap((searchParameters) => (
      Array.from(searchParameters.entries())
        .filter(([name]) => foldedNames.has(asciiLowercase(name)))
        .map(([name, parameterValue]) => ({
          name,
          value: parameterValue,
          canonical: canonicalNames.has(name)
        }))
    ));
  };
  const exactPath = (candidate, expected) => candidate.replace(/\/+$/u, "") === expected;

  if (
    NETEASE_MANUAL_IDENTITY_HOSTS.has(host) &&
    (exactPath(originalPath, "/song") || exactPath(hashPath, "/song"))
  ) {
    const identityParameters = parameters(["id"]);
    if (identityParameters.length > 1) return ambiguousIdentity;
    if (
      identityParameters.length === 1 &&
      identityParameters[0].canonical &&
      /^\d{1,32}$/.test(identityParameters[0].value) &&
      extractNeteaseSongId(value) === identityParameters[0].value
    ) {
      const id = extractNeteaseSongId(value);
      return {
        state: "unique",
        key: `netease:${id}`,
        parameters: [["id", id]],
        pathname: exactPath(originalPath, "/song") ? "" : "/song"
      };
    }
    return absentIdentity;
  }

  if (APPLE_MANUAL_IDENTITY_HOSTS.has(host)) {
    const trackParameters = parameters(["i"]);
    const albumMatch = originalPath.match(/^\/[a-z]{2}\/album\/[^/]+\/\d+\/?$/iu);
    if (albumMatch) {
      if (trackParameters.length > 1) return ambiguousIdentity;
      const parsedTrack = extractAppleTrackId(value);
      if (
        trackParameters.length === 1 &&
        trackParameters[0].canonical &&
        /^\d{1,32}$/.test(trackParameters[0].value) &&
        parsedTrack?.id === trackParameters[0].value
      ) {
        const id = parsedTrack.id;
        return { state: "unique", key: `apple:${id}`, parameters: [["i", id]], pathname: "" };
      }
      return absentIdentity;
    }
    const songMatch = originalPath.match(/^\/[a-z]{2}\/song\/[^/]+\/(\d{1,32})\/?$/iu);
    if (songMatch) {
      if (trackParameters.length !== 0) return ambiguousIdentity;
      const parsedTrack = extractAppleTrackId(value);
      return parsedTrack?.id === songMatch[1]
        ? { state: "unique", key: `apple:${parsedTrack.id}`, parameters: [], pathname: "" }
        : absentIdentity;
    }
  }

  if (QQ_MANUAL_IDENTITY_HOSTS.has(host)) {
    const identityParameters = parameters(["songid", "songmid"]);
    const pathCandidate = hashPath || originalPath;
    const pathMatch = pathCandidate.match(/^\/(?:n\/ryqq\/)?songDetail\/([A-Za-z0-9]{1,64})\/?$/iu);
    const parsedSong = extractQQSongId(value);
    if (pathMatch) {
      if (identityParameters.length !== 0) return ambiguousIdentity;
      if (!parsedSong || parsedSong.value !== pathMatch[1]) return absentIdentity;
      const id = parsedSong.value;
      const kind = parsedSong.type;
      return {
        state: "unique",
        key: `qq:${kind}:${id}`,
        parameters: [],
        pathname: hashPath ? pathCandidate : ""
      };
    }
    const permitsQueryIdentity = ["/song", "/portal/player.html", "/player"].some((candidate) => (
      exactPath(originalPath, candidate) || exactPath(hashPath, candidate)
    ));
    if (permitsQueryIdentity && identityParameters.length > 1) return ambiguousIdentity;
    if (permitsQueryIdentity && identityParameters.length === 1 && identityParameters[0].canonical) {
      const { name, value: id } = identityParameters[0];
      const valid = name === "songid" ? /^\d{1,32}$/u.test(id) : /^[A-Za-z0-9]{1,64}$/u.test(id);
      const expectedType = name === "songid" ? "songid" : "songmid";
      if (valid && parsedSong?.type === expectedType && parsedSong.value === id) {
        return {
          state: "unique",
          key: `qq:${name}:${id}`,
          parameters: [[name, id]],
          pathname: !exactPath(originalPath, pathCandidate) && hashPath ? pathCandidate : ""
        };
      }
    }
    if (permitsQueryIdentity) return absentIdentity;
  }

  if (SPOTIFY_MANUAL_IDENTITY_HOSTS.has(host)) {
    const trackMatch = originalPath.match(/^\/track\/([A-Za-z0-9]{1,64})\/?$/u);
    const track = extractSpotifyTrackSegment(value);
    if (trackMatch && track === trackMatch[1]) {
      return { state: "unique", key: `spotify:${track}`, parameters: [], pathname: "" };
    }
  }

  return absentIdentity;
}

// --- File Streaming & Corrupt Recovery ---
function validateImportFileDescriptor(kind, filePath, stat, path = defaultPath) {
  if (kind !== "local-audio" && kind !== "manual-cover") {
    return { ok: false, code: "unsupported_file_kind" };
  }
  const normalizedPath = normalizeAbsolutePath(filePath, path);
  if (!normalizedPath) return { ok: false, code: "invalid_path" };
  const extension = path.extname(normalizedPath).toLowerCase();
  const accepted = kind === "local-audio" ? AUDIO_EXTENSIONS : IMAGE_EXTENSIONS;
  if (!accepted.has(extension)) return { ok: false, code: "unsupported_file_type" };
  const size = Number(stat?.size);
  const mtimeMs = Number(stat?.mtimeMs);
  const isFile = typeof stat?.isFile === "function" ? stat.isFile() : stat?.isFile === true;
  if (!isFile) return { ok: false, code: "invalid_file" };
  if (!Number.isSafeInteger(size) || size < 0) return { ok: false, code: "invalid_file" };
  if (!Number.isFinite(mtimeMs) || mtimeMs < 0 || mtimeMs > MAX_TIMESTAMP_MS) {
    return { ok: false, code: "invalid_file" };
  }
  const maximum = kind === "local-audio" ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES;
  if (size > maximum) return { ok: false, code: "file_too_large" };
  return { ok: true, path: normalizedPath, extension, size, mtimeMs };
}

/**
 * Reads through one file handle and validates metadata both before and after the byte stream.
 * This closes the path-replacement race and rejects files that change during replay preparation.
 */
async function readValidatedImportFile(kind, filePath, {
  fs = defaultFs,
  path = defaultPath,
  chunkSize = 64 * 1024
} = {}) {
  const normalizedPath = normalizeAbsolutePath(filePath, path);
  if (!normalizedPath) return { ok: false, code: "invalid_path" };

  let handle;
  try {
    handle = await fs.open(normalizedPath, "r");
    const before = await handle.stat();
    const validated = validateImportFileDescriptor(kind, normalizedPath, before, path);
    if (!validated.ok) return validated;

    const maximum = kind === "local-audio" ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES;
    const safeChunkSize = boundedInteger(chunkSize, 4 * 1024, 1024 * 1024, 64 * 1024);
    const chunks = [];
    let total = 0;
    while (total <= maximum) {
      const buffer = Buffer.allocUnsafe(Math.min(safeChunkSize, maximum + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, total);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > maximum) return { ok: false, code: "file_too_large" };

    const after = await handle.stat();
    const revalidated = validateImportFileDescriptor(kind, normalizedPath, after, path);
    if (!revalidated.ok) return revalidated;
    const beforeCtimeMs = Number(before.ctimeMs);
    const afterCtimeMs = Number(after.ctimeMs);
    const ctimeChanged = Number.isFinite(beforeCtimeMs) && Number.isFinite(afterCtimeMs) &&
      Math.abs(beforeCtimeMs - afterCtimeMs) > 1;
    if (
      validated.size !== revalidated.size ||
      Math.abs(validated.mtimeMs - revalidated.mtimeMs) > 1 ||
      ctimeChanged ||
      total !== revalidated.size
    ) {
      return { ok: false, code: "file_changed_during_read" };
    }

    return {
      ok: true,
      bytes: Buffer.concat(chunks, total),
      path: revalidated.path,
      extension: revalidated.extension,
      size: revalidated.size,
      mtimeMs: revalidated.mtimeMs
    };
  } catch (error) {
    return {
      ok: false,
      code: error?.code === "ENOENT" ? "file_missing" : "file_invalid"
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Sender-bound sequential file capabilities keep native paths in main while
 * bounding every renderer IPC payload. A single stable handle is validated
 * before and after streaming, and every terminal path closes it.
 */
class ImportHistoryFileStreamRegistry {
  fs: any;
  path: any;
  now: () => number;
  createToken: () => string;
  chunkSize: number;
  ttlMs: number;
  maxStreamsPerSender: number;
  scheduleExpiry: any;
  entries: Map<string, any>;

  constructor({
    fs = defaultFs,
    path = defaultPath,
    now = () => Date.now(),
    createToken = () => crypto.randomUUID(),
    chunkSize = DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
    ttlMs = DEFAULT_IMPORT_FILE_STREAM_TTL_MS,
    maxStreamsPerSender = DEFAULT_IMPORT_FILE_STREAMS_PER_SENDER,
    scheduleExpiry = defaultStreamExpiryScheduler
  } = {}) {
    this.fs = fs;
    this.path = path;
    this.now = now;
    this.createToken = createToken;
    this.chunkSize = boundedInteger(chunkSize, 64 * 1024, DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES, DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES);
    this.ttlMs = boundedInteger(ttlMs, 10, 30 * 60 * 1000, DEFAULT_IMPORT_FILE_STREAM_TTL_MS);
    this.maxStreamsPerSender = boundedInteger(maxStreamsPerSender, 1, 16, DEFAULT_IMPORT_FILE_STREAMS_PER_SENDER);
    this.scheduleExpiry = scheduleExpiry;
    this.entries = new Map();
  }

  get activeCount() {
    return this.entries.size;
  }

  async open(senderId, kind, filePath) {
    if (!isValidStreamSender(senderId) || kind !== "local-audio") {
      return { ok: false, code: "unsupported_file_kind" };
    }
    const normalizedPath = normalizeAbsolutePath(filePath, this.path);
    if (!normalizedPath) return { ok: false, code: "invalid_path" };
    await this.pruneExpired();
    let senderStreams = 0;
    for (const entry of this.entries.values()) {
      if (entry.senderId === senderId) senderStreams += 1;
    }
    if (senderStreams >= this.maxStreamsPerSender) {
      return { ok: false, code: "too_many_open_files" };
    }

    let handle;
    let retained = false;
    try {
      handle = await this.fs.open(normalizedPath, "r");
      const before = await handle.stat();
      const validated = validateImportFileDescriptor(kind, normalizedPath, before, this.path);
      if (!validated.ok) return validated;
      let token = "";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = this.createToken();
        if (isValidStreamToken(candidate) && !this.entries.has(candidate)) {
          token = candidate;
          break;
        }
      }
      if (!token) return { ok: false, code: "file_invalid" };
      senderStreams = 0;
      for (const current of this.entries.values()) {
        if (current.senderId === senderId) senderStreams += 1;
      }
      if (senderStreams >= this.maxStreamsPerSender) {
        return { ok: false, code: "too_many_open_files" };
      }
      const entry = {
        token,
        senderId,
        handle,
        path: validated.path,
        extension: validated.extension,
        size: validated.size,
        mtimeMs: validated.mtimeMs,
        ctimeMs: Number(before.ctimeMs),
        position: 0,
        queue: Promise.resolve(),
        readPending: false,
        cancelled: false,
        closed: false,
        cancelExpiry: null,
        expiresAt: 0
      };
      this.entries.set(token, entry);
      this.#refreshExpiry(entry);
      retained = true;
      return {
        ok: true,
        streamToken: token,
        path: validated.path,
        extension: validated.extension,
        size: validated.size,
        mtimeMs: validated.mtimeMs
      };
    } catch (error) {
      return {
        ok: false,
        code: error?.code === "ENOENT" ? "file_missing" : "file_invalid"
      };
    } finally {
      if (!retained) await handle?.close().catch(() => undefined);
    }
  }

  read(senderId, token) {
    const entry = isValidStreamToken(token) ? this.entries.get(token) : null;
    if (!entry || entry.senderId !== senderId || entry.cancelled) {
      return Promise.resolve({ ok: false, code: "file_reference_expired" });
    }
    if (entry.readPending) return Promise.resolve({ ok: false, code: "read_in_progress" });
    entry.readPending = true;
    this.#refreshExpiry(entry);
    const operation = entry.queue.then(() => this.#readEntry(entry));
    entry.queue = operation.then(
      () => { entry.readPending = false; },
      () => { entry.readPending = false; }
    );
    return operation;
  }

  async release(senderId, token) {
    const entry = isValidStreamToken(token) ? this.entries.get(token) : null;
    if (!entry || entry.senderId !== senderId) return false;
    entry.cancelled = true;
    this.#detach(entry);
    await entry.queue;
    await this.#close(entry);
    return true;
  }

  async releaseSender(senderId) {
    const matching = [...this.entries.values()].filter((entry) => entry.senderId === senderId);
    await Promise.all(matching.map((entry) => this.release(senderId, entry.token)));
    return matching.length;
  }

  async closeAll() {
    const entries = [...this.entries.values()];
    for (const entry of entries) {
      entry.cancelled = true;
      this.#detach(entry);
    }
    await Promise.all(entries.map(async (entry) => {
      await entry.queue;
      await this.#close(entry);
    }));
  }

  async pruneExpired() {
    const expired = [...this.entries.values()].filter((entry) => entry.expiresAt <= this.now());
    await Promise.all(expired.map((entry) => this.release(entry.senderId, entry.token)));
    return expired.length;
  }

  async #readEntry(entry) {
    if (entry.cancelled || this.entries.get(entry.token) !== entry) {
      return { ok: false, code: "cancelled" };
    }
    try {
      const remaining = entry.size - entry.position;
      const expected = Math.min(this.chunkSize, Math.max(0, remaining));
      const buffer = Buffer.allocUnsafe(expected);
      let total = 0;
      while (total < expected) {
        const { bytesRead } = await entry.handle.read(
          buffer,
          total,
          expected - total,
          entry.position + total
        );
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (entry.cancelled) return { ok: false, code: "cancelled" };
      entry.position += total;
      const done = entry.position >= entry.size;
      if (total !== expected || done) {
        const after = await entry.handle.stat();
        const revalidated = validateImportFileDescriptor("local-audio", entry.path, after, this.path);
        const afterCtimeMs = Number(after.ctimeMs);
        const ctimeChanged = Number.isFinite(entry.ctimeMs) && Number.isFinite(afterCtimeMs) &&
          Math.abs(entry.ctimeMs - afterCtimeMs) > 1;
        if (
          !revalidated.ok ||
          revalidated.size !== entry.size ||
          Math.abs(revalidated.mtimeMs - entry.mtimeMs) > 1 ||
          ctimeChanged ||
          total !== expected
        ) {
          await this.#finishWithError(entry);
          return { ok: false, code: "file_changed_during_read" };
        }
      }
      if (done) {
        this.#detach(entry);
        await this.#close(entry);
      }
      return { ok: true, bytes: buffer.subarray(0, total), done };
    } catch (error) {
      await this.#finishWithError(entry);
      return {
        ok: false,
        code: error?.code === "ENOENT" ? "file_missing" : "file_invalid"
      };
    }
  }

  #refreshExpiry(entry) {
    entry.cancelExpiry?.();
    entry.expiresAt = this.now() + this.ttlMs;
    entry.cancelExpiry = this.scheduleExpiry(() => {
      if (this.entries.get(entry.token) !== entry) return;
      if (entry.expiresAt > this.now()) {
        this.#refreshExpiry(entry);
        return;
      }
      void this.release(entry.senderId, entry.token);
    }, this.ttlMs);
  }

  #detach(entry) {
    if (this.entries.get(entry.token) === entry) this.entries.delete(entry.token);
    entry.cancelExpiry?.();
    entry.cancelExpiry = null;
  }

  async #finishWithError(entry) {
    entry.cancelled = true;
    this.#detach(entry);
    await this.#close(entry);
  }

  async #close(entry) {
    if (entry.closed) return;
    entry.closed = true;
    await entry.handle.close().catch(() => undefined);
  }
}

function defaultStreamExpiryScheduler(callback, delayMs) {
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function isValidStreamSender(senderId) {
  return Number.isSafeInteger(senderId) && senderId > 0;
}

function isValidStreamToken(token) {
  return typeof token === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/.test(token);
}

async function cleanupImportHistoryTemporaryFiles({ filePath, fs = defaultFs, path = defaultPath }) {
  const directory = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.tmp-`;
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    // Cleanup is best effort and must not make an otherwise readable history unavailable.
    return 0;
  }

  let removed = 0;
  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry.name;
    const isFile = typeof entry === "string" || entry.isFile();
    if (!isFile || !name.startsWith(prefix) || !/^.+\.tmp-\d+-[a-f0-9]{12}$/i.test(name)) continue;
    try {
      await fs.rm(path.join(directory, name), { force: true });
      removed += 1;
    } catch {
      // Cleanup is best effort; an unreadable stale file must not block history loading.
    }
  }
  return removed;
}

async function preserveCorruptHistoryFile({ filePath, fs = defaultFs, path = defaultPath, now = Date.now() }) {
  const timestamp = new Date(now).toISOString().replaceAll(":", "-");
  const extension = path.extname(filePath);
  const stem = path.basename(filePath, extension);
  const directory = path.dirname(filePath);
  for (let index = 0; index < 100; index += 1) {
    const suffix = index === 0 ? "" : `-${index}`;
    const backupPath = path.join(directory, `${stem}.corrupt-${timestamp}${suffix}${extension || ".json"}`);
    try {
      await fs.rename(filePath, backupPath);
      return backupPath;
    } catch (error) {
      if (error?.code === "ENOENT") return "";
      if (error?.code === "EEXIST") continue;
      throw error;
    }
  }
  throw historyError("corrupt_backup_failed");
}

// --- Manual Save Envelopes ---
function normalizeRemoteLyricsSnapshot(input) {
  if (!jsonLikeTreeFitsWithinByteLimit(input, MAX_MANUAL_SAVE_V2_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH)) return null;
  const parsed = RemoteLyricsSnapshotInputSchema.safeParse(input);
  if (!parsed.success) return null;
  // JSON member order is not significant in the public transfer format. Canonicalize
  // only structure; never trim, split, truncate or infer the authored text.
  const doc = parsed.data.lyricDocument;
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
    !DraftSnapshotInputSchema.safeParse(input).success)) return null;
  const title = boundedString(input.title, 512);
  const artist = boundedString(input.artist, 512);
  const source = SONG_SOURCES.has(input.source) ? input.source : "unknown";
  const originalUrl = normalizeManualHttpUrlDetails(input.originalUrl);
  const finalUrl = normalizeManualHttpUrlDetails(input.finalUrl);
  const songUrls = kind === "manual-save"
    ? normalizeManualSongUrls(originalUrl, finalUrl)
    : { originalUrl: originalUrl.url, finalUrl: finalUrl.url };
  if (!songUrls) return null;
  const snapshot: Record<string, any> = {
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
  if (!ManualSaveSnapshotFieldsSchema.safeParse(input).success) return false;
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

// --- Record & Document Normalization ---
function emptyHistoryDocument() {
  return { schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records: [] };
}

function normalizeImportHistoryDocument(input, path = defaultPath) {
  const parsed = ImportHistoryDocumentInputSchema.safeParse(input);
  if (!parsed.success) return null;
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

// --- Dedupe, Limits & Public Projection ---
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

// --- Remote History JSON Transfer ---
function parseRemoteHistoryTransfer(text, path) {
  if (typeof text !== "string" || text.length > MAX_HISTORY_TRANSFER_BYTES ||
      Buffer.byteLength(text, "utf8") > MAX_HISTORY_TRANSFER_BYTES) throw historyError("transfer_too_large");
  let input;
  try { input = JSON.parse(text); } catch { throw historyError("invalid_transfer"); }
  if (!jsonLikeTreeFitsWithinByteLimit(input, MAX_HISTORY_TRANSFER_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH) ||
      !RemoteHistoryTransferSchema.safeParse(input).success) {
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


module.exports = {
  AUDIO_EXTENSIONS,
  DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
  DEFAULT_IMPORT_HISTORY_LIMIT,
  HISTORY_KINDS,
  IMAGE_EXTENSIONS,
  IMPORT_HISTORY_SCHEMA_VERSION,
  ImportHistoryFileStreamRegistry,
  MAX_AUDIO_BYTES,
  MAX_HISTORY_TRANSFER_BYTES,
  MAX_HISTORY_TRANSFER_RECORDS,
  MAX_IMAGE_BYTES,
  MAX_MANUAL_SAVE_JSON_DEPTH,
  boundedInteger,
  boundedString,
  cleanupImportHistoryTemporaryFiles,
  crypto,
  defaultFs,
  defaultPath,
  emptyHistoryDocument,
  historyError,
  historySearchText,
  importHistoryDedupeKey,
  importHistoryDocumentVersion,
  isCanonicalManualSaveEnvelope,
  isObject,
  isRemoteHistoryRecord,
  jsonLikeTreeFitsWithinByteLimit,
  normalizeFileSource,
  normalizeHttpUrl,
  normalizeId,
  normalizeImportHistoryDocument,
  normalizeImportHistoryLimit,
  normalizeImportHistoryRecord,
  normalizeManualSaveDisplay,
  normalizeManualSaveWriteRecord,
  normalizeManualSnapshot,
  normalizeRemoteLyricsSnapshot,
  normalizeSearchText,
  parseManualSaveEnvelope,
  parseRemoteHistoryTransfer,
  platformSongKey,
  preserveCorruptHistoryFile,
  readValidatedImportFile,
  remoteHistoryImportPlan,
  renameHistoryFile,
  toPublicImportHistoryRecord,
  validateImportFileDescriptor,
  withHistoryLimit,
  writeHistoryRecoveryCopy
};
