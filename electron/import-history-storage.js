const crypto = require("node:crypto");

async function renameHistoryFile(fs, source, target) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(source, target); return; }
    catch (error) {
      if (attempt >= 3 || !["EACCES", "EBUSY", "EPERM"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, [10, 40, 100][attempt]));
    }
  }
}

async function writeHistoryRecoveryCopy(fs, target, document, observe = (_event, _detail) => {}) {
  const temporary = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    const serialized = JSON.stringify(document);
    const bytes = Buffer.byteLength(serialized, "utf8");
    observe("backup-serialize", { bytes });
    observe("backup-write", { bytes });
    await fs.writeFile(temporary, serialized, { encoding: "utf8", mode: 0o600 });
    const handle = await fs.open(temporary, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
    await renameHistoryFile(fs, temporary, target);
  } finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
}


module.exports = { renameHistoryFile, writeHistoryRecoveryCopy };
