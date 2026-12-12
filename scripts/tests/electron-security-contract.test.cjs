const test = require("node:test");
const assert = require("node:assert/strict");
const { assertTrustedIpcEvent, isTrustedIpcEvent } = require("../../dist-electron/electron/ipc-security");
const { resolveLocalAppUrl } = require("../../dist-electron/electron/local-app-url");
const { createImportFileCapabilityRegistry } = require("../../dist-electron/electron/import-file-capabilities");
const { isAllowedLocalNavigation, parseAllowedExternalUrl } = require("../../dist-electron/electron/url-policy");

const localUrl = "http://127.0.0.1:43123";
assert.equal(isAllowedLocalNavigation(`${localUrl}/settings`, localUrl), true);
assert.equal(isAllowedLocalNavigation("http://127.0.0.1:43124/settings", localUrl), false);
assert.equal(isAllowedLocalNavigation("file:///C:/secret", localUrl), false);

assert.equal(parseAllowedExternalUrl("https://github.com/Qrzzzz/lyrics-card-generator")?.hostname, "github.com");
for (const rejected of [
  "http://github.com/Qrzzzz/lyrics-card-generator",
  "https://github.com.evil.example/phish",
  "https://user:pass@github.com/private",
  "file:///C:/Windows/System32/calc.exe",
  "javascript:alert(1)",
  "data:text/html,boom",
  "custom://github.com/path",
  "https://127.0.0.1/local",
  "https://localhost/local"
]) {
  assert.equal(parseAllowedExternalUrl(rejected), null, rejected);
}

function trustedFixture(frameUrl = `${localUrl}/`, frameIsMain = true) {
  const mainFrame = { url: frameUrl };
  const senderFrame = frameIsMain ? mainFrame : { url: frameUrl };
  const sender = { mainFrame, isDestroyed: () => false };
  const mainWindow = { isDestroyed: () => false, webContents: sender };
  return { event: { sender, senderFrame }, mainWindow };
}

{
  const { event, mainWindow } = trustedFixture();
  assert.equal(isTrustedIpcEvent(event, mainWindow, localUrl), true);
  assert.doesNotThrow(() => assertTrustedIpcEvent(event, mainWindow, localUrl));
}
{
  const { event, mainWindow } = trustedFixture(`${localUrl}/iframe`, false);
  assert.equal(isTrustedIpcEvent(event, mainWindow, localUrl), false, "subframes are rejected");
}
{
  const { event, mainWindow } = trustedFixture("https://evil.example/");
  assert.equal(isTrustedIpcEvent(event, mainWindow, localUrl), false, "wrong origins are rejected");
}
{
  const { event, mainWindow } = trustedFixture();
  event.sender = { ...event.sender };
  assert.equal(isTrustedIpcEvent(event, mainWindow, localUrl), false, "another webContents is rejected");
}
{
  const { event, mainWindow } = trustedFixture();
  mainWindow.isDestroyed = () => true;
  assert.equal(isTrustedIpcEvent(event, mainWindow, localUrl), false, "destroyed windows are rejected");
  assert.throws(
    () => assertTrustedIpcEvent(event, mainWindow, localUrl),
    "the throwing guard fails closed before privileged IPC work"
  );
}
assert.equal(isTrustedIpcEvent({}, null, localUrl), false, "missing window ownership is rejected");
assert.equal(isTrustedIpcEvent({}, trustedFixture().mainWindow, "not a URL"), false, "invalid owned origins are rejected");

test("packaged app ignores a development server override", async () => {
  const packaged = await resolveLocalAppUrl({
    isPackaged: true,
    devServerUrl: "http://attacker.example:3000",
    startLocalServer: async () => localUrl
  });
  assert.equal(packaged.url, localUrl);
});

test("file permissions are scoped, single-use and expire", () => {
  let now = 0;
  let tokenNumber = 0;
  const registry = createImportFileCapabilityRegistry({
    ttlMs: 100,
    now: () => now,
    createToken: () => `capability-${++tokenNumber}`
  });
  const file = { path: "C:/audio.mp3", fileName: "audio.mp3", size: 128, mtimeMs: 10 };
  const registration = registry.registerFile({ senderId: 7, kind: "local-audio", file });
  assert.ok(registration?.token);
  assert.equal(registry.takeFile(8, registration.token, "local-audio"), null, "file capabilities are sender-bound");
  assert.equal(registry.takeFile(7, registration.token, "manual-cover"), null, "file capabilities are kind-bound");
  assert.deepEqual(registry.takeFile(7, registration.token, "local-audio"), file);
  assert.equal(registry.takeFile(7, registration.token, "local-audio"), null, "file capabilities are single-use");

  const relocation = registry.registerRelocation({ senderId: 7, recordId: "record-1", file });
  assert.ok(relocation);
  assert.equal(registry.takeRelocation(7, "record-2", relocation), null, "relocations are record-bound");
  assert.deepEqual(registry.takeRelocation(7, "record-1", relocation), file);
  assert.equal(registry.takeRelocation(7, "record-1", relocation), null, "relocation capabilities are single-use");

  const expiring = registry.registerFile({ senderId: 7, kind: "local-audio", file });
  now = 101;
  assert.equal(registry.takeFile(7, expiring.token, "local-audio"), null, "expired capabilities are rejected");
});
