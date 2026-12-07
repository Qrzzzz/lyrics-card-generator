const crypto = require("node:crypto");
const defaultFs = require("node:fs/promises");
const defaultPath = require("node:path");
const {
  AUDIO_EXTENSIONS,
  DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
  DEFAULT_IMPORT_FILE_STREAMS_PER_SENDER,
  DEFAULT_IMPORT_FILE_STREAM_TTL_MS,
  IMAGE_EXTENSIONS,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TIMESTAMP_MS,
  boundedInteger,
  historyError,
  normalizeAbsolutePath
} = require("./import-history-primitives");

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


module.exports = {
  ImportHistoryFileStreamRegistry,
  cleanupImportHistoryTemporaryFiles,
  preserveCorruptHistoryFile,
  readValidatedImportFile,
  validateImportFileDescriptor
};
