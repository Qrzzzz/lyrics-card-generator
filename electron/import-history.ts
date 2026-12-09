const crypto = require("node:crypto");
const defaultFs = require("node:fs/promises");
const defaultPath = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { MAX_DRAFT_BYTES, normalizeEditorDraft } = require("./editor-draft");
const { MAX_HISTORY_DOCUMENT_BYTES, historyBudgetError, readHistoryJson, hasRemovedHistoryRecords } = require("./history-budget");
const P = require("./import-history-core");
const {
  renameHistoryFile,
  writeHistoryRecoveryCopy,
  emptyHistoryDocument,
  normalizeFileSource,
  normalizeImportHistoryDocument,
  normalizeImportHistoryRecord,
  normalizeManualSaveWriteRecord,
  normalizeManualSnapshot,
  normalizeManualSaveDisplay,
  parseManualSaveEnvelope,
  jsonLikeTreeFitsWithinByteLimit,
  normalizeRemoteLyricsSnapshot,
  parseRemoteHistoryTransfer,
  remoteHistoryImportPlan,
  importHistoryDedupeKey,
  importHistoryDocumentVersion,
  normalizeImportHistoryLimit,
  toPublicImportHistoryRecord,
  withHistoryLimit,
  cleanupImportHistoryTemporaryFiles,
  preserveCorruptHistoryFile
} = P;
const {
  DEFAULT_IMPORT_HISTORY_LIMIT,
  IMPORT_HISTORY_SCHEMA_VERSION,
  MAX_HISTORY_TRANSFER_BYTES,
  MAX_HISTORY_TRANSFER_RECORDS,
  MAX_MANUAL_SAVE_JSON_DEPTH,
  HISTORY_KINDS,
  boundedInteger,
  boundedString,
  historyError,
  historySearchText,
  isObject,
  isRemoteHistoryRecord,
  normalizeId,
  normalizeSearchText
} = P;

class ImportHistoryStore {
  filePath: string;
  maximumDocumentBytes: number;
  fs: any;
  path: any;
  now: () => number;
  createId: () => string;
  performanceObserver: any;
  document: any;
  loadPromise: Promise<any> | null;
  writeQueue: Promise<any>;
  notice: any;
  draftLeases: Map<string, any>;
  draftAssets: any;
  searchTextCache: WeakMap<object, string>;
  dedupeKeyCache: WeakMap<object, string>;

  constructor({
    filePath,
    fs = defaultFs,
    path = defaultPath,
    now = () => Date.now(),
    createId = () => crypto.randomUUID(),
    performanceObserver = null,
    draftAssets = null,
    maximumDocumentBytes = MAX_HISTORY_DOCUMENT_BYTES
  }) {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
      throw new TypeError("Import history requires an absolute file path.");
    }
    if (!Number.isSafeInteger(maximumDocumentBytes) || maximumDocumentBytes < 1) {
      throw new TypeError("History byte budget must be a positive safe integer.");
    }
    this.filePath = filePath;
    this.maximumDocumentBytes = maximumDocumentBytes;
    this.fs = fs;
    this.path = path;
    this.now = now;
    this.createId = createId;
    this.performanceObserver = typeof performanceObserver === "function" ? performanceObserver : null;
    this.document = null;
    this.loadPromise = null;
    this.writeQueue = Promise.resolve();
    this.notice = null;
    this.draftLeases = new Map();
    this.draftAssets = draftAssets;
    // Normalized records are immutable within a document snapshot. Derived
    // search and identity strings can therefore be retained without changing
    // ordering, pagination, filtering, or dedupe semantics.
    this.searchTextCache = new WeakMap();
    this.dedupeKeyCache = new WeakMap();
  }

  list(options: Record<string, any> = {}) {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      const offset = boundedInteger(options.offset, 0, 1_000_000, 0);
      const limit = boundedInteger(options.limit, 1, 50, 24);
      const query = normalizeSearchText(options.query);
      const source = HISTORY_KINDS.has(options.source) ? options.source : "all";
      const filtered = document.records.filter((record) => {
        if (source !== "all" && record.kind !== source) return false;
        return !query || this.#searchText(record).includes(query);
      });
      // Recovery is surfaced once, after the replacement document is safe to read.
      const notice = this.notice;
      this.notice = null;
      return {
        records: filtered.slice(offset, offset + limit).map(toPublicImportHistoryRecord),
        total: filtered.length,
        notice
      };
    });
  }

  stats() {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      const manualTotal = document.records.filter((record) => record.kind === "manual-save" || record.editorDraft).length;
      return {
        total: document.records.length,
        automaticTotal: document.records.length - manualTotal,
        manualTotal,
        version: importHistoryDocumentVersion(document)
      };
    });
  }

  initialize() {
    return this.#enqueue(async () => {
      await cleanupImportHistoryTemporaryFiles({
        filePath: this.filePath,
        fs: this.fs,
        path: this.path
      });
      await this.#collectDraftAssets();
    });
  }

  collectDraftAssets() {
    return this.#enqueue(() => this.#collectDraftAssets());
  }

  saveEditorDraftCover(dataUrl) {
    return this.#enqueue(() => this.draftAssets.save(dataUrl));
  }

  async #collectDraftAssets() {
    if (!this.draftAssets) return;
    try {
      const document = await this.#ensureLoaded();
      const documents = [document];
      try {
        const parsed = (await readHistoryJson(this.fs, `${this.filePath}.bak`, this.maximumDocumentBytes)).value;
        const backup = normalizeImportHistoryDocument(parsed, this.path);
        // An unreadable or partially normalized backup is not evidence of no references.
        if (!backup || backup.records.length !== parsed.records.length) return;
        documents.push(backup);
      } catch (error) { if (error?.code !== "ENOENT") return; }
      const references = new Set();
      for (const item of documents) for (const record of item.records) {
        for (const key of ["coverAsset", "formCoverAsset"]) {
          if (record.editorDraft?.[key]) references.add(record.editorDraft[key]);
        }
      }
      await this.draftAssets.collect(references);
    } catch {
      // Maintenance failure must not turn an already durable save into a failed save.
      // Startup, the periodic sweep, and later mutations retry the cleanup.
    }
  }

  beginEditorDraft(recordId) {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      if (recordId !== undefined && !document.records.some((record) => record.id === normalizeId(recordId))) {
        throw historyError("not_found");
      }
      const id = recordId ?? this.createId();
      const token = crypto.randomUUID();
      this.draftLeases.set(id, { token, revision: -1 });
      return { recordId: id, token };
    });
  }

  saveEditorDraft(recordId, token, revision, envelope) {
    if (typeof envelope !== "string" || Buffer.byteLength(envelope, "utf8") > MAX_DRAFT_BYTES ||
      !Number.isSafeInteger(revision) || revision < 0) return Promise.reject(historyError("invalid_snapshot"));
    let input;
    try { input = JSON.parse(envelope); } catch { return Promise.reject(historyError("invalid_snapshot")); }
    if (!jsonLikeTreeFitsWithinByteLimit(input, MAX_DRAFT_BYTES, MAX_MANUAL_SAVE_JSON_DEPTH)) {
      return Promise.reject(historyError("invalid_snapshot"));
    }
    const editorDraft = normalizeEditorDraft(input, (content) => normalizeManualSnapshot(content, "draft"));
    if (!editorDraft) return Promise.reject(historyError("invalid_snapshot"));
    return this.#mutate(async (document) => {
      const lease = this.draftLeases.get(recordId);
      if (!lease || lease.token !== token || revision <= lease.revision) throw historyError("stale_draft");
      // A suspended renderer can outlive the orphan grace period. Never commit
      // a dangling reference; its next autosave retries from the live image.
      if (this.draftAssets) {
        for (const key of ["coverAsset", "formCoverAsset"]) {
          if (editorDraft[key]) await this.draftAssets.read(editorDraft[key]);
        }
      }
      const existing = document.records.find((record) => record.id === recordId);
      const now = this.now();
      const record = {
        ...(existing ?? { id: recordId, kind: "draft", createdAt: now }),
        lastUsedAt: now, display: normalizeManualSaveDisplay(editorDraft.content), editorDraft,
        ...(existing?.kind === "manual-save" ? { snapshot: editorDraft.content } : {}),
        ...(isRemoteHistoryRecord(existing) ? { lyricsSnapshot: {
          lyrics: editorDraft.content.lyrics, translationText: editorDraft.content.translationText,
          translationEnabled: editorDraft.content.translationEnabled, lyricDocument: editorDraft.content.lyricDocument
        } } : {})
      };
      return {
        document: { ...document, activeDraftId: recordId, records: [record, ...document.records.filter((item) => item.id !== recordId)] },
        result: toPublicImportHistoryRecord(record),
        afterWrite: () => { lease.revision = revision; }
      };
    });
  }

  getActiveEditorDraft() {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      return document.records.find((record) => record.id === document.activeDraftId && record.editorDraft) ?? null;
    });
  }

  activateEditorDraft(recordId) {
    return this.#mutate((document) => {
      if (recordId !== null && !document.records.some((record) => record.id === recordId && record.editorDraft)) {
        throw historyError("not_found");
      }
      return { document: { ...document, activeDraftId: recordId }, result: true,
        write: (document.activeDraftId ?? null) !== recordId };
    });
  }

  get(recordId) {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      const id = normalizeId(recordId);
      if (!id) return null;
      return document.records.find((record) => record.id === id) ?? null;
    });
  }

  upsert(candidate, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    return this.#mutate((document) => {
      if (candidate?.kind === "manual-save" || candidate?.kind === "draft" || candidate?.editorDraft !== undefined) {
        throw historyError("invalid_kind");
      }
      const timestamp = this.now();
      const normalized = normalizeImportHistoryRecord({
        ...candidate,
        id: this.createId(),
        createdAt: timestamp,
        lastUsedAt: timestamp
      }, this.path);
      if (!normalized) {
        throw historyError("invalid_record");
      }
      if (normalizeImportHistoryLimit(limit) === "none") {
        return { document, result: toPublicImportHistoryRecord(normalized), write: false };
      }
      const key = this.#dedupeKey(normalized);
      const duplicate = document.records.find((record) => this.#dedupeKey(record) === key);
      // Reimports retain stable identity and creation time while refreshing content and recency.
      const record = duplicate
        ? { ...normalized, id: duplicate.id, createdAt: duplicate.createdAt, lastUsedAt: timestamp }
        : normalized;
      const records = [
        record,
        ...document.records.filter((existing) => existing.id !== record.id && this.#dedupeKey(existing) !== key)
      ];
      return {
        document: withHistoryLimit({ schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records }, limit),
        result: toPublicImportHistoryRecord(record)
      };
    });
  }

  // Parse outside the queue so an invalid transport envelope cannot trigger load or persistence side effects.
  updateRemoteLyrics(recordId, input) {
    const lyricsSnapshot = normalizeRemoteLyricsSnapshot(input);
    if (!lyricsSnapshot) return Promise.reject(historyError("invalid_snapshot"));
    return this.#mutate((document) => {
      const existing = document.records.find((record) => record.id === normalizeId(recordId));
      if (!existing) throw historyError("not_found");
      if (!isRemoteHistoryRecord(existing)) throw historyError("invalid_kind");
      if (existing.editorDraft) throw historyError("stale_draft");
      const updated = { ...existing, lyricsSnapshot };
      return {
        document: { ...document, records: document.records.map((record) => record === existing ? updated : record) },
        result: toPublicImportHistoryRecord(updated),
        write: JSON.stringify(existing.lyricsSnapshot) !== JSON.stringify(lyricsSnapshot)
      };
    });
  }

  exportRemoteHistory(recordId) {
    return this.#enqueue(async () => {
      const document = await this.#ensureLoaded();
      const candidates = document.records.filter((record) => isRemoteHistoryRecord(record) &&
        (recordId === undefined || record.id === normalizeId(recordId)));
      const records = candidates.filter((record) => record.lyricsSnapshot).map((record) => ({
        kind: record.kind,
        createdAt: record.createdAt,
        lastUsedAt: record.lastUsedAt,
        display: { title: record.display.title, artist: record.display.artist, album: record.display.album, source: record.display.source },
        source: record.source,
        lyricsSnapshot: record.lyricsSnapshot
      }));
      if (!records.length) throw historyError(candidates.length ? "missing_lyrics" : "no_remote_history");
      if (records.length > MAX_HISTORY_TRANSFER_RECORDS) throw historyError("transfer_too_large");
      // One compact, versioned document; cover URLs, images and local file paths never cross this boundary.
      const header = JSON.stringify({ format: "lyrics-card-remote-history", version: 1, exportedAt: this.now() }).slice(0, -1) + ',"records":[';
      let bytes = Buffer.byteLength(header, "utf8") + 2;
      const encoded = [];
      for (const record of records) {
        const text = JSON.stringify(record);
        bytes += Buffer.byteLength(text, "utf8") + (encoded.length ? 1 : 0);
        if (bytes > MAX_HISTORY_TRANSFER_BYTES) throw historyError("transfer_too_large");
        encoded.push(text);
      }
      const json = header + encoded.join(",") + "]}";
      return { json, count: records.length, skipped: candidates.length - records.length };
    });
  }

  previewRemoteHistory(text, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    const records = parseRemoteHistoryTransfer(text, this.path);
    return this.#enqueue(async () => remoteHistoryImportPlan(await this.#ensureLoaded(), records, limit, this.path).preview);
  }

  importRemoteHistory(text, expectedVersion, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    const records = parseRemoteHistoryTransfer(text, this.path);
    return this.#mutate((document) => {
      const plan = remoteHistoryImportPlan(document, records, limit, this.path);
      if (expectedVersion !== plan.preview.version) throw historyError("history_confirmation_stale");
      const existingIds = new Set(document.records.map((record) => record.id));
      const nextRecords = plan.document.records.map((record) => existingIds.has(record.id)
        ? record : { ...record, id: this.createId() });
      return { document: { ...document, records: nextRecords }, result: plan.preview, write: plan.preview.added > 0 };
    });
  }

  createManualSave(envelope, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    const snapshot = parseManualSaveEnvelope(envelope);
    if (!snapshot) return Promise.reject(historyError("invalid_snapshot"));
    return this.#mutate((document) => {
      const timestamp = this.now();
      const record = normalizeManualSaveWriteRecord(snapshot, {
        id: this.createId(),
        createdAt: timestamp,
        lastUsedAt: timestamp
      }, this.path);
      if (!record) throw historyError("invalid_snapshot");
      const records = [record, ...document.records];
      return {
        document: withHistoryLimit({ schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records }, limit),
        result: toPublicImportHistoryRecord(record)
      };
    });
  }

  updateManualSave(recordId, envelope, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    const snapshot = parseManualSaveEnvelope(envelope);
    if (!snapshot) return Promise.reject(historyError("invalid_snapshot"));
    return this.#mutate((document) => {
      const id = normalizeId(recordId);
      const existing = id ? document.records.find((record) => record.id === id) : null;
      if (!existing) throw historyError("not_found");
      if (existing.kind !== "manual-save") throw historyError("invalid_kind");

      const record = normalizeManualSaveWriteRecord(snapshot, {
        id: existing.id,
        createdAt: existing.createdAt,
        lastUsedAt: this.now()
      }, this.path);
      if (!record) throw historyError("invalid_snapshot");
      const records = [record, ...document.records.filter((current) => current.id !== existing.id)];
      return {
        document: withHistoryLimit({ schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records }, limit),
        result: toPublicImportHistoryRecord(record)
      };
    });
  }

  touch(recordId, limit = DEFAULT_IMPORT_HISTORY_LIMIT) {
    return this.#mutate((document) => {
      const id = normalizeId(recordId);
      const existing = id ? document.records.find((record) => record.id === id) : null;
      if (!existing) {
        return { document, result: false, write: false };
      }
      const touched = { ...existing, lastUsedAt: this.now() };
      const records = [touched, ...document.records.filter((record) => record.id !== id)];
      return {
        document: withHistoryLimit({ schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records }, limit),
        result: true
      };
    });
  }

  remove(recordId) {
    return this.#mutate((document) => {
      const id = normalizeId(recordId);
      const records = id ? document.records.filter((record) => record.id !== id) : document.records;
      if (records.length === document.records.length) {
        return { document, result: false, write: false };
      }
      return {
        document: { schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records },
        result: true,
        afterWrite: () => this.draftLeases.delete(id)
      };
    });
  }

  clear() {
    return this.#mutate((document) => {
      if (document.records.length === 0) {
        this.draftLeases.clear();
        return { document, result: 0, write: false };
      }
      return {
        document: { schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records: [] },
        result: document.records.length,
        afterWrite: () => this.draftLeases.clear()
      };
    });
  }

  trim(limit) {
    return this.#mutate((document) => {
      const next = withHistoryLimit(document, limit);
      const trimmed = document.records.length - next.records.length;
      return { document: next, result: trimmed, write: trimmed > 0 };
    });
  }

  /**
   * @param {string} recordId
   * @param {{ limit?: number, file?: unknown }} [options]
   */
  commitReplay(recordId: string, { limit = DEFAULT_IMPORT_HISTORY_LIMIT, file }: { limit?: number; file?: unknown } = {}) {
    // The renderer calls this only after document commit, making relocation, touch, and dedupe one mutation.
    return this.#mutate((document) => {
      const id = normalizeId(recordId);
      const existing = id ? document.records.find((record) => record.id === id) : null;
      if (!existing) {
        return { document, result: false, write: false };
      }

      let source = existing.source;
      if (file !== undefined) {
        if (existing.kind !== "local-audio" && existing.kind !== "manual-cover") {
          throw historyError("invalid_file");
        }
        source = normalizeFileSource(file, existing.kind, this.path);
        if (!source) throw historyError("invalid_file");
      }

      const updated = normalizeImportHistoryRecord({
        ...existing,
        source,
        lastUsedAt: this.now()
      }, this.path);
      if (!updated) throw historyError("invalid_record");
      const key = this.#dedupeKey(updated);
      const records = [
        updated,
        ...document.records.filter((record) => (
          record.id !== id && this.#dedupeKey(record) !== key
        ))
      ];
      return {
        document: withHistoryLimit({ schemaVersion: IMPORT_HISTORY_SCHEMA_VERSION, records }, limit),
        result: true
      };
    });
  }

  applyLimitTransaction(limit, confirmation, persistPreferences) {
    if (typeof persistPreferences !== "function") {
      throw new TypeError("Import history limit transactions require a preference writer.");
    }
    return this.#enqueue(async () => {
      const current = await this.#ensureLoaded();
      const next = withHistoryLimit(current, limit);
      const trimmed = current.records.length - next.records.length;
      if (trimmed > 0) {
        // Bind destructive confirmation to the exact document and trim count the user reviewed.
        const expectedVersion = boundedString(confirmation?.expectedVersion, 128);
        const confirmedTrimCount = Number(confirmation?.confirmedTrimCount);
        if (
          expectedVersion !== importHistoryDocumentVersion(current) ||
          !Number.isSafeInteger(confirmedTrimCount) ||
          confirmedTrimCount !== trimmed
        ) {
          throw historyError("history_confirmation_stale");
        }

        await this.#writeDocument(next);
        try {
          const persisted = await persistPreferences();
          this.document = next;
          await this.#collectDraftAssets();
          return { trimmed, persisted };
        } catch (error) {
          // Preference persistence and history trimming form one logical transaction.
          try {
            await this.#writeDocument(current);
          } catch (rollbackError) {
            this.document = next;
            if (isObject(error)) error.rollbackError = rollbackError;
          }
          throw error;
        }
      }

      return { trimmed: 0, persisted: await persistPreferences() };
    });
  }

  async flush() {
    await this.writeQueue;
    if (this.loadPromise) await this.loadPromise;
  }

  #observePerformance(name, detail = {}) {
    try {
      this.performanceObserver?.({ name, ...detail });
    } catch {
      // Diagnostics must never affect history durability or user operations.
    }
  }

  #searchText(record) {
    const cached = this.searchTextCache.get(record);
    if (cached !== undefined) return cached;
    const value = historySearchText(record);
    this.searchTextCache.set(record, value);
    this.#observePerformance("search-index-build");
    return value;
  }

  #dedupeKey(record) {
    const cached = this.dedupeKeyCache.get(record);
    if (cached !== undefined) return cached;
    const value = importHistoryDedupeKey(record, this.path);
    this.dedupeKeyCache.set(record, value);
    this.#observePerformance("dedupe-index-build");
    return value;
  }

  #enqueue(operation) {
    // Continue the same chain after failures so a rejected operation never opens a parallel mutation lane.
    const result = this.writeQueue
      .catch(() => undefined)
      .then(operation);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  #mutate(mutator) {
    return this.#enqueue(async () => {
      const current = await this.#ensureLoaded();
      const mutation = await mutator(current);
      if (mutation.write === false) return mutation.result;
      const activeDraftId = Object.hasOwn(mutation.document, "activeDraftId")
        ? mutation.document.activeDraftId : current.activeDraftId;
      if (activeDraftId && mutation.document.records.some((record) => record.id === activeDraftId && record.editorDraft)) {
        mutation.document.activeDraftId = activeDraftId;
      } else {
        delete mutation.document.activeDraftId;
      }
      await this.#writeDocument(mutation.document);
      this.document = mutation.document;
      mutation.afterWrite?.();
      await this.#collectDraftAssets();
      return mutation.result;
    });
  }

  #ensureLoaded() {
    if (this.document) return Promise.resolve(this.document);
    // Concurrent first-use operations share migration/recovery instead of racing independent reads.
    if (!this.loadPromise) {
      this.loadPromise = this.#readDocument().finally(() => {
        this.loadPromise = null;
      });
    }
    return this.loadPromise;
  }

  async #readDocument() {
    await cleanupImportHistoryTemporaryFiles({
      filePath: this.filePath,
      fs: this.fs,
      path: this.path
    });

    let parsed;
    try {
      this.#observePerformance("read");
      const read = await readHistoryJson(this.fs, this.filePath, this.maximumDocumentBytes);
      parsed = read.value;
      this.#observePerformance("read-bytes", { bytes: read.bytes });
    } catch (error) {
      if (error?.code === "ENOENT") {
        return this.#recoverCorruptDocument(false);
      }
      if (!(error instanceof SyntaxError)) throw error;
      return this.#recoverCorruptDocument();
    }

    const normalized = normalizeImportHistoryDocument(parsed, this.path);
    if (!normalized) return this.#recoverCorruptDocument();
    // Persist schema migration and privacy normalization before exposing the document to callers.
    if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
      try {
        await this.#writeDocument(normalized);
      } catch (cause) {
        const error = historyError("history_migration_failed");
        error.cause = cause;
        throw error;
      }
    }
    this.document = normalized;
    return normalized;
  }

  async #recoverCorruptDocument(corrupt = true) {
    let recovered = null;
    try {
      const backup = (await readHistoryJson(this.fs, `${this.filePath}.bak`, this.maximumDocumentBytes)).value;
      const candidate = normalizeImportHistoryDocument(backup, this.path);
      if (candidate && candidate.records.length === backup.records.length &&
          isDeepStrictEqual(candidate, backup)) {
        recovered = candidate;
      }
    } catch (error) { if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    const backupPath = corrupt ? await preserveCorruptHistoryFile({
      filePath: this.filePath,
      fs: this.fs,
      path: this.path,
      now: this.now()
    }) : "";
    const empty = recovered ?? emptyHistoryDocument();
    if (corrupt || recovered) await this.#writeDocument(empty);
    if (corrupt) this.notice = {
      code: "corrupt_recovered",
      backupFileName: backupPath ? this.path.basename(backupPath) : ""
    };
    this.document = empty;
    return empty;
  }

  async #writeDocument(document) {
    const serialized = `${JSON.stringify(document, null, 2)}\n`;
    const serializedBytes = Buffer.byteLength(serialized, "utf8");
    this.#observePerformance("serialize", { bytes: serializedBytes });
    // Check before touching the backup as well as the primary. Rejected writes
    // leave the last durable document and its recovery assets intact.
    if (serializedBytes > this.maximumDocumentBytes) throw historyBudgetError();
    try {
      if ((await this.fs.stat(`${this.filePath}.bak`)).size > this.maximumDocumentBytes) throw historyBudgetError();
    } catch (error) { if (error?.code !== "ENOENT") throw error; }
    const directory = this.path.dirname(this.filePath);
    const temporary = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
    await this.fs.mkdir(directory, { recursive: true });
    try {
      // Keep a last-known-good draft document. Deletion replaces this recovery
      // copy with the reduced document so recovery cannot resurrect removed work.
      if (this.document?.records.some((record) => record.editorDraft)) {
        const removed = hasRemovedHistoryRecords(this.document.records, document.records,
          (event) => this.#observePerformance(event));
        await writeHistoryRecoveryCopy(this.fs, `${this.filePath}.bak`, removed ? document : this.document,
          (event, detail) => this.#observePerformance(event, detail));
      } else if (document.records.some((record) => record.editorDraft)) {
        // The first successfully saved draft also needs a durable recovery copy.
        await writeHistoryRecoveryCopy(this.fs, `${this.filePath}.bak`, document,
          (event, detail) => this.#observePerformance(event, detail));
      }
      // Rename publishes a complete restricted file; a failed write leaves the previous document intact.
      this.#observePerformance("write", { bytes: serializedBytes });
      await this.fs.writeFile(temporary, serialized, {
        encoding: "utf8",
        mode: 0o600
      });
      const handle = await this.fs.open(temporary, "r+");
      try { await handle.sync(); } finally { await handle.close(); }
      await renameHistoryFile(this.fs, temporary, this.filePath);
      await this.fs.chmod(this.filePath, 0o600).catch(() => undefined);
    } catch (error) {
      await this.fs.rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}


module.exports = {
  AUDIO_EXTENSIONS: P.AUDIO_EXTENSIONS,
  DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES: P.DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
  DEFAULT_IMPORT_HISTORY_LIMIT: P.DEFAULT_IMPORT_HISTORY_LIMIT,
  IMAGE_EXTENSIONS: P.IMAGE_EXTENSIONS,
  IMPORT_HISTORY_SCHEMA_VERSION: P.IMPORT_HISTORY_SCHEMA_VERSION,
  ImportHistoryFileStreamRegistry: P.ImportHistoryFileStreamRegistry,
  ImportHistoryStore,
  MAX_AUDIO_BYTES: P.MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES: P.MAX_IMAGE_BYTES,
  cleanupImportHistoryTemporaryFiles: P.cleanupImportHistoryTemporaryFiles,
  importHistoryDedupeKey: P.importHistoryDedupeKey,
  importHistoryDocumentVersion: P.importHistoryDocumentVersion,
  isCanonicalManualSaveEnvelope: P.isCanonicalManualSaveEnvelope,
  normalizeHttpUrl: P.normalizeHttpUrl,
  normalizeImportHistoryDocument: P.normalizeImportHistoryDocument,
  normalizeImportHistoryLimit: P.normalizeImportHistoryLimit,
  normalizeImportHistoryRecord: P.normalizeImportHistoryRecord,
  platformSongKey: P.platformSongKey,
  preserveCorruptHistoryFile: P.preserveCorruptHistoryFile,
  readValidatedImportFile: P.readValidatedImportFile,
  toPublicImportHistoryRecord: P.toPublicImportHistoryRecord,
  validateImportFileDescriptor: P.validateImportFileDescriptor,
  withHistoryLimit: P.withHistoryLimit,
  writeHistoryRecoveryCopy: P.writeHistoryRecoveryCopy
};
