const { registerWindowIpc } = require("./window-ipc");
const { registerPreferencesIpc } = require("./preferences-ipc");
const { registerSystemIpc } = require("./system-ipc");
const { registerImportHistoryIpc } = require("./import-history-ipc");

function registerDesktopIpc(dependencies) {
  const { ipcMain, assertTrustedIpcEvent, getMainWindow, getLocalAppUrl, aiService } = dependencies;
  const registerHandle = (channel, assertEvent, handler) => ipcMain.handle(channel, (event, ...args) => {
    assertEvent(event);
    return handler(event, ...args);
  });
  // All desktop channels share the same current-window, top-frame, same-origin boundary.
  const handle = (channel, handler) => registerHandle(
    channel,
    (event) => assertTrustedIpcEvent(event, getMainWindow(), getLocalAppUrl()),
    handler
  );

  registerWindowIpc({ ...dependencies, handle });
  registerPreferencesIpc({ ...dependencies, handle });
  registerSystemIpc({ ...dependencies, handle });
  registerImportHistoryIpc({ ...dependencies, handle });
  aiService.register(handle);
}

module.exports = { registerDesktopIpc };
