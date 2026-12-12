const assert = require("node:assert/strict");
const { normalizeStoredPreferences } = require("../../dist-electron/electron/user-preferences");

const test = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { AISettingsStore } = require("../../dist-electron/electron/ai-settings-store");

const valid = normalizeStoredPreferences({ locale: "zh-TW", userSettings: { defaultExportFormat: "webp" } });

test("preference writes survive stale revisions and disk failures", async () => {
  const { createAppPreferencesWriter } = require("../../dist-electron/electron/app-preferences-writer");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lyrics-preferences-writer-"));
  const target = path.join(directory, "app-preferences.json");
  let failWrite = false;
  const writer = createAppPreferencesWriter({
    getTargetPath: () => target,
    fileSystem: {
      ...fs,
      writeFile: (...args) => failWrite ? Promise.reject(new Error("injected disk failure")) : fs.writeFile(...args),
    }
  });
  const preferences = (revision, updatedAt = revision * 100) => ({ ...valid, revision, updatedAt });
  try {
    await writer.write(preferences(2));
    assert.equal((await writer.write(preferences(1))).revision, 2, "stale writes cannot replace a newer revision");
    assert.equal((await writer.write(preferences(2, 50))).updatedAt, 200, "older timestamp at equal revision is rejected");
    await writer.write(preferences(2, 201));
    await Promise.all([writer.write(preferences(3)), writer.write(preferences(4)), writer.write(preferences(3))]);
    await writer.drain();
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 4, "queued writes publish complete documents in order");
    failWrite = true;
    await assert.rejects(writer.write(preferences(5)), /disk failure/);
    await assert.rejects(writer.drain(), /disk failure/);
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 4, "save failure preserves the previous complete document");
    failWrite = false;
    await writer.write(preferences(6));
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 6, "a failed write cannot poison subsequent saves");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("model changes preserve the saved credential until explicitly cleared", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lyrics-ai-settings-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "settings.json");
  const openStore = () => new AISettingsStore({
    filePath,
    defaultSettings: { model: "", encryptedApiKey: "" },
    normalizeStored: value => typeof value?.encryptedApiKey === "string" ? value : null
  });
  const store = openStore();
  await store.save({ model: "first" }, { credentialAction: "set", encryptedApiKey: "encrypted-key" });
  await store.save({ model: "second" });
  assert.equal((await openStore().read()).encryptedApiKey, "encrypted-key");
  await store.save(null, { credentialAction: "clear" });
  assert.equal((await openStore().read()).encryptedApiKey, "");
});
