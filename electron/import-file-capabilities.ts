const crypto = require("node:crypto");

function createImportFileCapabilityRegistry({
  ttlMs = 30 * 60 * 1000,
  now = () => Date.now(),
  createToken = () => crypto.randomUUID()
} = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || typeof now !== "function" || typeof createToken !== "function") {
    throw new TypeError("Invalid import-file capability registry configuration.");
  }
  const entries = new Map();

  function prune() {
    const current = now();
    let removed = 0;
    for (const [token, entry] of entries) {
      if (entry.expiresAt <= current) {
        entries.delete(token);
        removed += 1;
      }
    }
    return removed;
  }

  function issue(type, senderId, fields) {
    if (!Number.isSafeInteger(senderId) || senderId <= 0) return "";
    prune();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const token = createToken();
      if (typeof token !== "string" || !token || entries.has(token)) continue;
      entries.set(token, { type, senderId, expiresAt: now() + ttlMs, ...fields });
      return token;
    }
    return "";
  }

  function consume(type: string, senderId: any, token: any, expectedKind?: any, expectedRecordId?: any) {
    prune();
    if (typeof token !== "string") return null;
    const entry = entries.get(token);
    if (!entry || entry.type !== type || entry.senderId !== senderId) return null;
    if (expectedKind !== undefined && entry.kind !== expectedKind) return null;
    if (expectedRecordId !== undefined && entry.recordId !== expectedRecordId) return null;
    entries.delete(token);
    return entry.file ? { ...entry.file } : null;
  }

  return {
    registerFile({ senderId, kind, file }) {
      if ((kind !== "local-audio" && kind !== "manual-cover") || !file || typeof file !== "object") return null;
      const token = issue("file", senderId, { kind, file: { ...file } });
      return token ? { token } : null;
    },
    takeFile(senderId, token, kind) {
      return consume("file", senderId, token, kind);
    },
    registerRelocation({ senderId, recordId, file }) {
      if (typeof recordId !== "string" || !recordId || !file || typeof file !== "object") return "";
      return issue("relocation", senderId, { recordId, file: { ...file } });
    },
    takeRelocation(senderId, recordId, token) {
      return consume("relocation", senderId, token, undefined, recordId);
    },
    prune,
    clear() {
      entries.clear();
    },
    get activeCount() {
      return entries.size;
    }
  };
}

module.exports = { createImportFileCapabilityRegistry };
