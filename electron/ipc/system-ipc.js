function registerSystemIpc({
  handle,
  shell,
  parseAllowedExternalUrl,
  createClipboardImageWriter,
  nativeImage,
  clipboard,
  getImageDownloadMonitor,
  createSupportAddressCopier
}) {
  handle("lyrics-card:open-external", async (_event, targetUrl) => {
    const parsed = parseAllowedExternalUrl(targetUrl);
    if (!parsed) return false;
    await shell.openExternal(parsed.toString());
    return true;
  });

  handle("lyrics-card:clipboard-write-image", createClipboardImageWriter(nativeImage, clipboard));
  handle("lyrics-card:image-download-prepare", (_event, id, fileName, url) => getImageDownloadMonitor()?.prepare(id, fileName, url) ?? false);
  handle("lyrics-card:copy-support-address", createSupportAddressCopier(clipboard));
}

module.exports = { registerSystemIpc };
