function registerWindowIpc({
  handle,
  desktopUpdater,
  applyWindowMaterial,
  getMainWindow,
  getWindowMaximized,
  setWindowMaximized,
  getNormalWindowBounds,
  setNormalWindowBounds,
  setWindowRestoring,
  screen,
  windowMinimumSize,
  fitWindowBounds,
  emitWindowState,
  getWindowState,
  requestRendererClose,
  getAppPreferencesService,
  aiService,
  flushImportHistoryOperations,
  setAllowWindowClose,
  dialog,
  normalizeNativeDialogInput
}) {
  handle("lyrics-card:update-state", () => desktopUpdater.getState());
  handle("lyrics-card:update-check", () => desktopUpdater.check());
  handle("lyrics-card:update-download", () => desktopUpdater.download());
  handle("lyrics-card:update-cancel", () => desktopUpdater.cancel());
  handle("lyrics-card:update-install", () => desktopUpdater.requestInstall());
  handle("lyrics-card:window-close-failed", () => desktopUpdater.closeFailed());
  handle("lyrics-card:set-window-material", (_event, theme) => applyWindowMaterial(theme));
  handle("lyrics-card:window-minimize", () => {
    if (!getMainWindow() || getMainWindow().isDestroyed()) return false;
    getMainWindow().minimize();
    return true;
  });
  handle("lyrics-card:window-toggle-maximize", () => {
    if (!getMainWindow() || getMainWindow().isDestroyed()) return { maximized: false };
    const isCurrentlyMaximized = getWindowMaximized() || getMainWindow().isMaximized();

    if (isCurrentlyMaximized) {
      const restoreBounds = getNormalWindowBounds();
      setWindowRestoring(true);
      setWindowMaximized(false);
      getMainWindow().restore();
      getMainWindow().unmaximize();
      if (restoreBounds) {
        const workArea = screen.getDisplayMatching(restoreBounds).workArea;
        const minimum = windowMinimumSize(workArea);
        getMainWindow().setMinimumSize(minimum.minWidth, minimum.minHeight);
        getMainWindow().setBounds(fitWindowBounds(restoreBounds, workArea), true);
      }
      getMainWindow().focus();
      setTimeout(() => {
        setWindowRestoring(false);
        if (!getMainWindow() || getMainWindow().isDestroyed()) return;
        if (!getMainWindow().isMaximized() && !getMainWindow().isMinimized() && !getMainWindow().isFullScreen()) {
          setNormalWindowBounds(getMainWindow().getBounds());
        }
        emitWindowState();
      }, 0);
      emitWindowState();
      return getWindowState();
    } else {
      setNormalWindowBounds(getMainWindow().getBounds());
      setWindowMaximized(true);
      getMainWindow().maximize();
      emitWindowState();
      return getWindowState();
    }
  });
  handle("lyrics-card:window-close", () => {
    if (!getMainWindow() || getMainWindow().isDestroyed()) return false;
    requestRendererClose();
    return true;
  });
  handle("lyrics-card:window-close-confirm", async () => {
    if (!getMainWindow() || getMainWindow().isDestroyed()) return false;
    // Drain all main-process persistence before allowing the native close event through.
    await getAppPreferencesService().flush();
    await aiService.flush();
    await flushImportHistoryOperations();
    setAllowWindowClose(true);
    try {
      if (desktopUpdater.installAfterFlush()) return true;
    } catch {
      setAllowWindowClose(false);
      return false;
    }
    getMainWindow().close();
    return true;
  });
  handle("lyrics-card:window-state", () => {
    return getWindowState();
  });

  handle("lyrics-card:native-confirm", async (
    _event,
    type,
    title,
    message,
    detail,
    confirmLabel,
    cancelLabel
  ) => {
    const input = normalizeNativeDialogInput({
      type,
      title,
      message,
      detail,
      primaryLabel: confirmLabel,
      cancelLabel
    });
    if (!input || !getMainWindow() || getMainWindow().isDestroyed()) return false;
    const result = await dialog.showMessageBox(getMainWindow(), {
      type: input.type,
      title: input.title,
      message: input.message,
      detail: input.detail,
      buttons: [input.primaryLabel, input.cancelLabel],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    });
    return result.response === 0;
  });
  handle("lyrics-card:native-alert", async (_event, type, title, message, detail, closeLabel) => {
    const input = normalizeNativeDialogInput({
      type,
      title,
      message,
      detail,
      primaryLabel: closeLabel
    });
    if (!input || !getMainWindow() || getMainWindow().isDestroyed()) return false;
    await dialog.showMessageBox(getMainWindow(), {
      type: input.type,
      title: input.title,
      message: input.message,
      detail: input.detail,
      buttons: [input.primaryLabel],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    return true;
  });
}

module.exports = { registerWindowIpc };
