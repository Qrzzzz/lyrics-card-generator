const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { assertTrustedIpcEvent, isTrustedIpcEvent } = require("../electron/ipc-security");
const { normalizeLoopbackHttpUrl, resolveLocalAppUrl } = require("../electron/local-app-url");
const { createManualSaveIpcHandlers } = require("../electron/manual-save-ipc");
const { isAllowedLocalNavigation, parseAllowedExternalUrl } = require("../electron/url-policy");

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
    /IPC sender rejected/,
    "the throwing guard fails closed before privileged IPC work"
  );
}
assert.equal(isTrustedIpcEvent({}, null, localUrl), false, "missing window ownership is rejected");
assert.equal(isTrustedIpcEvent({}, trustedFixture().mainWindow, "not a URL"), false, "invalid owned origins are rejected");

// High-level Electron security boundary invariants that behavioral unit tests
// cannot observe directly without booting the packaged main process.
const mainSource = readFileSync("electron/main.js", "utf8");
assert.equal((mainSource.match(/ipcMain\.handle\(/g) || []).length, 1, "every privileged IPC handler uses the trusted wrapper");
assert.match(mainSource, /setPermissionRequestHandler[\s\S]*?callback\(false\)/);
assert.match(mainSource, /setPermissionCheckHandler\(\(\) => false\)/);

const nextConfig = readFileSync("next.config.mjs", "utf8");
for (const directive of ["default-src 'self'", "script-src", "style-src", "img-src", "font-src", "connect-src", "object-src 'none'", "frame-ancestors 'none'"]) {
  assert.ok(nextConfig.includes(directive), directive);
}
assert.match(nextConfig, /Permissions-Policy/);

async function testManualSaveIpcEarlyRejection() {
  // Rejected events must fail before queued persistence, file reads, or store writes.
  const calls = { queue: 0, preferences: 0, create: 0, update: 0, historyFilesystem: 0, logs: 0 };
  const handlers = createManualSaveIpcHandlers({
    trackMutation: async (operation) => {
      calls.queue += 1;
      return operation();
    },
    readLimit: async () => {
      calls.preferences += 1;
      return 10;
    },
    store: {
      createManualSave: async (envelope, limit) => {
        calls.create += 1;
        calls.historyFilesystem += 1;
        return { id: "created", envelope, limit };
      },
      updateManualSave: async (recordId, envelope, limit) => {
        calls.update += 1;
        calls.historyFilesystem += 1;
        return { id: recordId, envelope, limit };
      }
    },
    errorCode: () => "history_write_failed",
    logger: { error: () => { calls.logs += 1; } }
  });

  const rejected = [
    ["plain object", {}],
    ["array", []],
    ["String object", new String("canonical")],
    ["ArrayBuffer", new ArrayBuffer(16)]
  ];
  for (const [label, value] of rejected) {
    assert.deepEqual(
      await handlers.create(null, value),
      { ok: false, code: "invalid_snapshot" },
      `${label} is rejected by the real create handler`
    );
    assert.deepEqual(
      await handlers.update(null, "record-id", value),
      { ok: false, code: "invalid_snapshot" },
      `${label} is rejected by the real update handler`
    );
  }
  assert.deepEqual(
    calls,
    { queue: 0, preferences: 0, create: 0, update: 0, historyFilesystem: 0, logs: 0 },
    "non-primitive envelopes perform zero queue, preference I/O, Store, and logging work"
  );

  const snapshot = {
    source: "unknown",
    title: "Canonical handler contract",
    artist: "Security regression",
    album: "",
    explicit: false,
    originalCoverUrl: "",
    coverUrl: "",
    originalUrl: "",
    finalUrl: "",
    parseMethod: "manual-save-security-test",
    lyrics: "Safe lyrics",
    translationText: "",
    translationEnabled: false
  };
  const canonicalEnvelope = JSON.stringify({ version: 1, snapshot });
  const snapshotWithoutArtist = { ...snapshot };
  delete snapshotWithoutArtist.artist;
  const reversedSnapshot = Object.fromEntries(Object.entries(snapshot).reverse());
  const swappedSnapshotEntries = Object.entries(snapshot);
  [swappedSnapshotEntries[1], swappedSnapshotEntries[2]] = [
    swappedSnapshotEntries[2],
    swappedSnapshotEntries[1]
  ];
  const swappedSnapshot = Object.fromEntries(swappedSnapshotEntries);
  const deepValue = `${'{"next":'.repeat(25_000)}null${"}".repeat(25_000)}`;
  const envelopeWithUrls = (originalUrl, finalUrl = originalUrl) => JSON.stringify({
    version: 1,
    snapshot: { ...snapshot, originalUrl, finalUrl }
  });
  const invalidPrimitiveStrings = [
    ["malformed JSON", '{"version":1,"snapshot":'],
    ["non-canonical whitespace", ` ${canonicalEnvelope}`],
    ["unknown envelope field", JSON.stringify({ version: 1, snapshot, extra: true })],
    ["reordered envelope fields", JSON.stringify({ snapshot, version: 1 })],
    ["missing required artist", JSON.stringify({ version: 1, snapshot: snapshotWithoutArtist })],
    ["unsupported source", JSON.stringify({ version: 1, snapshot: { ...snapshot, source: "attacker-source" } })],
    ["reversed snapshot fields", JSON.stringify({ version: 1, snapshot: reversedSnapshot })],
    ["one swapped snapshot field pair", JSON.stringify({ version: 1, snapshot: swappedSnapshot })],
    ["oversized legal field", JSON.stringify({ version: 1, snapshot: { ...snapshot, lyrics: "x".repeat(600_000) } })],
    ["25,000-level input", `{"version":1,"snapshot":${deepValue}}`],
    [
      "ambiguous original identity with canonical final identity",
      envelopeWithUrls(
        "https://music.163.com/song?id=70001&ID=70002",
        "https://music.163.com/song?id=70002"
      )
    ],
    [
      "canonical original identity with ambiguous final identity",
      envelopeWithUrls(
        "https://music.163.com/song?id=70001",
        "https://music.163.com/song?id=70001&%69d=70002"
      )
    ],
    [
      "QQ path/query identity conflict",
      envelopeWithUrls("https://y.qq.com/n/ryqq/songDetail/003OUlho2HcRHC?songmid=OTHERID")
    ],
    [
      "Apple path/query identity conflict",
      envelopeWithUrls("https://music.apple.com/us/song/example/654322?i=654323")
    ]
  ];
  for (const [label, envelope] of invalidPrimitiveStrings) {
    assert.deepEqual(
      await handlers.create(null, envelope),
      { ok: false, code: "invalid_snapshot" },
      `${label} is rejected before the create mutation queue`
    );
    assert.deepEqual(
      await handlers.update(null, "record-id", envelope),
      { ok: false, code: "invalid_snapshot" },
      `${label} is rejected before the update mutation queue`
    );
  }
  assert.deepEqual(
    calls,
    { queue: 0, preferences: 0, create: 0, update: 0, historyFilesystem: 0, logs: 0 },
    "invalid primitive strings perform zero queue, preference, Store, history filesystem, and logging work"
  );

  assert.deepEqual(
    await handlers.create(null, canonicalEnvelope),
    { ok: true, record: { id: "created", envelope: canonicalEnvelope, limit: 10 } }
  );
  assert.deepEqual(
    await handlers.update(null, "record-id", canonicalEnvelope),
    { ok: true, record: { id: "record-id", envelope: canonicalEnvelope, limit: 10 } }
  );
  assert.deepEqual(
    calls,
    { queue: 2, preferences: 2, create: 1, update: 1, historyFilesystem: 2, logs: 0 },
    "only a complete canonical string enters the real queue, preference, Store, and filesystem path exactly once"
  );
}

async function testLocalAppUrlSelection() {
  assert.equal(normalizeLoopbackHttpUrl("http://localhost:3000"), "http://localhost:3000/");
  assert.equal(normalizeLoopbackHttpUrl("http://127.0.0.42:3000/app"), "http://127.0.0.42:3000/app");
  assert.equal(normalizeLoopbackHttpUrl("http://[::1]:3000"), "http://[::1]:3000/");

  for (const rejected of [
    "https://localhost:3000",
    "http://localhost.evil.example:3000",
    "http://example.com:3000",
    "http://user:password@localhost:3000",
    "file:///C:/app/index.html",
    "not a URL"
  ]) {
    assert.throws(() => normalizeLoopbackHttpUrl(rejected), /ELECTRON_DEV_SERVER_URL/, rejected);
  }

  let localServerStarts = 0;
  const startLocalServer = async () => {
    localServerStarts += 1;
    return "http://127.0.0.1:43123";
  };

  const packaged = await resolveLocalAppUrl({
    isPackaged: true,
    devServerUrl: "http://attacker.example:3000",
    startLocalServer
  });
  assert.deepEqual(packaged, { url: "http://127.0.0.1:43123", waitForReady: false });
  assert.equal(localServerStarts, 1, "packaged builds ignore the configured development server");

  const development = await resolveLocalAppUrl({
    isPackaged: false,
    devServerUrl: "http://localhost:3000",
    startLocalServer
  });
  assert.deepEqual(development, { url: "http://localhost:3000/", waitForReady: true });
  assert.equal(localServerStarts, 1, "valid development URLs do not start the embedded server");

  await assert.rejects(
    resolveLocalAppUrl({
      isPackaged: false,
      devServerUrl: "http://attacker.example:3000",
      startLocalServer
    }),
    /loopback HTTP URL/
  );
  assert.equal(localServerStarts, 1, "invalid development URLs fail closed");

  const developmentFallback = await resolveLocalAppUrl({
    isPackaged: false,
    devServerUrl: undefined,
    startLocalServer
  });
  assert.deepEqual(developmentFallback, { url: "http://127.0.0.1:43123", waitForReady: false });
  assert.equal(localServerStarts, 2, "development without an override starts the embedded server");
}

Promise.all([testManualSaveIpcEarlyRejection(), testLocalAppUrlSelection()])
  .then(() => console.log("Electron security contract tests passed"))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
