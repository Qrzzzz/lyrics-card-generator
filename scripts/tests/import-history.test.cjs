const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ImportHistoryStore } = require("../../dist-electron/electron/import-history");
const test = require("node:test");

test("unreadable history is recovered without losing the original bytes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lyrics-history-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "import-history.json");
  const damaged = '{"schemaVersion":2,"records":[';
  await fs.writeFile(filePath, damaged);
  const store = new ImportHistoryStore({ filePath });
  const { records, notice } = await store.list({ limit: 10 });
  assert.equal(records.length, 0);
  assert.equal(await fs.readFile(path.join(root, notice.backupFileName), "utf8"), damaged);
});
