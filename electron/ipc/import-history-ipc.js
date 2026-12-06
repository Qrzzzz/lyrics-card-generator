function registerImportHistoryIpc({
  handle,
  fs,
  path,
  dialog,
  clipboard,
  importFileCapabilities,
  validateImportFileDescriptor,
  readValidatedImportFile,
  importHistoryStore,
  trackImportHistoryMutation,
  readImportHistoryLimit,
  importHistoryErrorCode,
  getEditorDraftAssets,
  createImportHistoryReplayPayload,
  getImportHistoryFileStreams,
  waitForImportHistoryMutationQueue,
  createManualSaveIpcHandlers,
  getMainWindow
}) {
  handle("lyrics-card:import-file-register", async (event, input) => {
    const kind = input?.kind === "local-audio" || input?.kind === "manual-cover" ? input.kind : "";
    const filePath = typeof input?.path === "string" ? input.path : "";
    if (!kind || !filePath || !path.isAbsolute(filePath)) return null;
    try {
      // Renderer metadata is only a consistency hint; main re-stats and validates the native file itself.
      const stat = await fs.stat(filePath);
      const validated = validateImportFileDescriptor(kind, filePath, stat);
      if (!validated.ok) return null;
      const rendererSize = Number(input?.size);
      if (Number.isSafeInteger(rendererSize) && rendererSize >= 0 && rendererSize !== validated.size) return null;
      return importFileCapabilities.registerFile({
        senderId: event.sender.id,
        kind,
        file: {
          path: validated.path,
          fileName: path.basename(validated.path),
          size: validated.size,
          mtimeMs: validated.mtimeMs
        }
      });
    } catch {
      return null;
    }
  });

  handle("lyrics-card:import-history-list", async (_event, input) => {
    return importHistoryStore.list({
      offset: input?.offset,
      limit: input?.limit,
      query: input?.query,
      source: input?.source
    });
  });

  handle("lyrics-card:import-history-stats", () => importHistoryStore.stats());

  handle("lyrics-card:draft-begin", (_event, recordId) => trackImportHistoryMutation(async () => {
    try {
      if (await readImportHistoryLimit() === "none") return { ok: false, code: "autosave_disabled" };
      return { ok: true, data: await importHistoryStore.beginEditorDraft(recordId) };
    } catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  }));
  handle("lyrics-card:draft-write", (_event, recordId, token, revision, envelope) => trackImportHistoryMutation(async () => {
    try {
      if (await readImportHistoryLimit() === "none") return { ok: false, code: "autosave_disabled" };
      return { ok: true, record: await importHistoryStore.saveEditorDraft(recordId, token, revision, envelope) };
    } catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  }));
  handle("lyrics-card:draft-load-active", async () => {
    try {
      const record = await importHistoryStore.getActiveEditorDraft();
      return { ok: true, data: record ? await getEditorDraftAssets().hydrate(record.id, record.editorDraft) : null };
    } catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  });
  handle("lyrics-card:draft-activate", (_event, recordId) => trackImportHistoryMutation(
    () => importHistoryStore.activateEditorDraft(recordId)
  ));
  handle("lyrics-card:draft-cover", (_event, dataUrl) => trackImportHistoryMutation(async () => {
    try { return { ok: true, data: await importHistoryStore.saveEditorDraftCover(dataUrl) }; }
    catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  }));

  handle("lyrics-card:remote-history-lyrics", (_event, recordId, snapshot) => trackImportHistoryMutation(async () => {
    try { return { ok: true, record: await importHistoryStore.updateRemoteLyrics(recordId, snapshot) }; }
    catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  }));
  handle("lyrics-card:remote-history-copy", async (_event, recordId) => {
    try {
      await waitForImportHistoryMutationQueue();
      const { json, count, skipped } = await importHistoryStore.exportRemoteHistory(recordId);
      clipboard.writeText(json);
      return { ok: true, data: { count, skipped } };
    } catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  });
  handle("lyrics-card:remote-history-preview", async (_event, json) => {
    try {
      await waitForImportHistoryMutationQueue();
      return { ok: true, data: await importHistoryStore.previewRemoteHistory(json, await readImportHistoryLimit()) };
    } catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  });
  handle("lyrics-card:remote-history-import", (_event, json, expectedVersion) => trackImportHistoryMutation(async () => {
    try { return { ok: true, data: await importHistoryStore.importRemoteHistory(json, expectedVersion, await readImportHistoryLimit()) }; }
    catch (error) { return { ok: false, code: importHistoryErrorCode(error) }; }
  }));

  handle("lyrics-card:import-history-record", (event, input) => trackImportHistoryMutation(async () => {
    try {
      let candidate = input;
      if (input?.kind === "local-audio" || input?.kind === "manual-cover") {
        // Consuming the capability once prevents replaying a previously approved native path.
        const file = importFileCapabilities.takeFile(event.sender.id, input?.fileToken, input.kind);
        if (!file) return { ok: false, code: "file_reference_expired" };
        candidate = { ...input, file };
      }
      const limit = await readImportHistoryLimit();
      const record = await importHistoryStore.upsert(candidate, limit);
      return { ok: true, record };
    } catch (error) {
      console.error("[import-history] unable to save record", error instanceof Error ? error.message : "unknown error");
      return { ok: false, code: importHistoryErrorCode(error) };
    }
  }));

  const manualSaveHandlers = createManualSaveIpcHandlers({
    trackMutation: trackImportHistoryMutation,
    readLimit: readImportHistoryLimit,
    store: importHistoryStore,
    errorCode: importHistoryErrorCode
  });
  handle("lyrics-card:manual-save-create", manualSaveHandlers.create);
  handle("lyrics-card:manual-save-update", manualSaveHandlers.update);

  handle("lyrics-card:import-history-remove", (_event, recordId) => trackImportHistoryMutation(
    () => importHistoryStore.remove(recordId)
  ));

  handle("lyrics-card:import-history-clear", () => trackImportHistoryMutation(
    () => importHistoryStore.clear()
  ));

  handle("lyrics-card:import-history-replay", async (event, recordId) => {
    const record = await importHistoryStore.get(recordId);
    if (!record) return { ok: false, code: "not_found" };
    return createImportHistoryReplayPayload(record, undefined, event.sender.id);
  });

  handle("lyrics-card:import-history-file-read", (event, streamToken) => (
    getImportHistoryFileStreams().read(event.sender.id, streamToken)
  ));

  handle("lyrics-card:import-history-file-release", (event, streamToken) => (
    getImportHistoryFileStreams().release(event.sender.id, streamToken)
  ));

  handle("lyrics-card:import-history-relocate", async (event, recordId) => {
    const record = await importHistoryStore.get(recordId);
    if (!record || (record.kind !== "local-audio" && record.kind !== "manual-cover")) {
      return { ok: false, code: "not_found" };
    }
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ["openFile"],
      filters: record.kind === "local-audio"
        ? [{ name: "Audio", extensions: ["mp3", "flac", "m4a"] }]
        : [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }]
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, code: "cancelled" };
    const filePath = result.filePaths[0];
    const prepared = record.kind === "local-audio"
      ? { path: filePath }
      : await readValidatedImportFile(record.kind, filePath);
    if (prepared.ok === false) return { ...prepared, canRelocate: true };

    const replay = await createImportHistoryReplayPayload(record, prepared, event.sender.id);
    if (!replay.ok) return replay;

    // Keep relocation provisional until the renderer successfully parses and commits the document.
    const relocationToken = importFileCapabilities.registerRelocation({
      senderId: event.sender.id,
      recordId: record.id,
      file: {
        path: path.resolve(filePath),
        fileName: path.basename(filePath),
        size: replay.file.size,
        mtimeMs: replay.file.mtimeMs
      }
    });
    if (!relocationToken) return { ok: false, code: "file_reference_expired" };
    return { ...replay, relocationToken };
  });

  handle("lyrics-card:import-history-replay-commit", (event, recordId, relocationToken) => trackImportHistoryMutation(async () => {
    try {
      // Only this post-renderer-commit step may persist a replacement path and refresh recency.
      const file = relocationToken === undefined
        ? undefined
        : importFileCapabilities.takeRelocation(event.sender.id, recordId, relocationToken);
      if (relocationToken !== undefined && !file) {
        return { ok: false, code: "file_reference_expired" };
      }
      const committed = await importHistoryStore.commitReplay(recordId, {
          limit: await readImportHistoryLimit(),
          file
        });
      return committed ? { ok: true } : { ok: false, code: "not_found" };
    } catch (error) {
      console.error("[import-history] unable to commit replay", error instanceof Error ? error.message : "unknown error");
      return { ok: false, code: importHistoryErrorCode(error) };
    }
  }));
}

module.exports = { registerImportHistoryIpc };
