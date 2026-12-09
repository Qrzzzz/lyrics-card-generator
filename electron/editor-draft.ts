const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const { z } = require("zod");

const MAX_DRAFT_BYTES = 4 * 1024 * 1024;
const MAX_COVER_BYTES = 20 * 1024 * 1024;
const ASSET_ID = /^[a-f0-9]{64}\.(png|jpg|webp|gif)$/;
const ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000;
const { CARD_RATIO_VALUES, normalizeDraftStyle } = require("../shared/card-style-contract");

const BoundedDimensionSchema = z.number().finite().min(0).max(100_000);
const EditorDraftSizeSchema = z.object({
  ratio: z.enum(CARD_RATIO_VALUES),
  width: BoundedDimensionSchema,
  height: BoundedDimensionSchema,
  autoWidth: z.boolean().optional(),
  autoHeight: z.boolean().optional()
});
const AssetIdSchema = z.string().regex(ASSET_ID);
const EditorDraftSchema = z.object({
  version: z.literal(1),
  content: z.unknown(),
  style: z.unknown(),
  view: z.object({
    step: z.number().int().min(0).max(5),
    exportFormat: z.enum(["png", "jpg", "webp"]),
    exportQuality: z.enum(["low", "medium", "high"]),
    songInfoDraft: z.unknown().optional()
  }),
  lastPortraitSize: EditorDraftSizeSchema.optional(),
  lastPortraitCustomSize: EditorDraftSizeSchema.optional(),
  lastLandscapeSize: EditorDraftSizeSchema.optional(),
  coverAsset: AssetIdSchema.optional(),
  formCoverAsset: AssetIdSchema.optional()
});

function normalizeEditorDraft(input, normalizeContent) {
  const parsed = EditorDraftSchema.safeParse(input);
  if (!parsed.success) return null;
  const data = parsed.data;
  const content = normalizeContent(data.content);
  const style = normalizeDraftStyle(data.style);
  if (!content?.lyricDocument || !style) return null;
  const view: Record<string, any> = {
    step: data.view.step,
    exportFormat: data.view.exportFormat,
    exportQuality: data.view.exportQuality
  };
  if (data.view.songInfoDraft !== undefined) {
    const form = normalizeContent({ ...content, ...(data.view.songInfoDraft as Record<string, unknown>) });
    if (!form) return null;
    view.songInfoDraft = {
      title: form.title, artist: form.artist, album: form.album, source: form.source,
      explicit: form.explicit, coverUrl: form.coverUrl, originalCoverUrl: form.originalCoverUrl,
      originalUrl: form.originalUrl, finalUrl: form.finalUrl, parseMethod: form.parseMethod
    };
  }
  const result: Record<string, any> = { version: 1, content, style, view };
  for (const key of ["lastPortraitSize", "lastPortraitCustomSize", "lastLandscapeSize", "coverAsset", "formCoverAsset"] as const) {
    if (data[key] !== undefined) result[key] = data[key];
  }
  return result;
}

/** Immutable content-addressed images; IPC never accepts a filesystem path. */
class EditorDraftAssets {
  directory: string;
  constructor(directory: string) { this.directory = directory; }
  async save(dataUrl) {
    if (typeof dataUrl !== "string" || dataUrl.length > Math.ceil(MAX_COVER_BYTES / 3) * 4 + 64) throw new Error("draft_cover_too_large");
    const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
    if (!match) throw new Error("invalid_draft_cover");
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length || bytes.length > MAX_COVER_BYTES || bytes.toString("base64") !== match[2]) throw new Error("invalid_draft_cover");
    const valid = match[1] === "png" ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : match[1] === "jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : match[1] === "gif" ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))
          : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (!valid) throw new Error("invalid_draft_cover");
    const id = crypto.createHash("sha256").update(bytes).digest("hex") + "." + (match[1] === "jpeg" ? "jpg" : match[1]);
    await fs.mkdir(this.directory, { recursive: true });
    const target = path.join(this.directory, id);
    try {
      const existing = await fs.readFile(target);
      if (existing.equals(bytes)) {
        // Renew the grace period before handing an asset to an in-flight draft write.
        const now = new Date();
        await fs.utimes(target, now, now);
        return id;
      }
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const temporary = `${target}.tmp-${crypto.randomUUID()}`;
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temporary, target);
    }
    finally { await fs.rm(temporary, { force: true }); }
    return id;
  }
  async read(id) {
    if (typeof id !== "string" || !ASSET_ID.test(id)) throw new Error("invalid_draft_cover");
    const target = path.join(this.directory, id);
    const handle = await fs.open(target, "r");
    try {
      if ((await handle.stat()).size > MAX_COVER_BYTES) throw new Error("draft_cover_too_large");
      const bytes = await handle.readFile();
      if (crypto.createHash("sha256").update(bytes).digest("hex") !== id.split(".")[0]) throw new Error("draft_cover_corrupt");
      return `data:image/${id.endsWith(".jpg") ? "jpeg" : id.split(".")[1]};base64,${bytes.toString("base64")}`;
    } finally { await handle.close(); }
  }
  async collect(references, now = Date.now()) {
    let removed = 0;
    let directory;
    try { directory = await fs.opendir(this.directory); }
    catch (error) { if (error.code === "ENOENT") return removed; throw error; }
    // Stream the directory; only files owned by this store can be removed.
    for await (const entry of directory) {
      if (!entry.isFile() || references.has(entry.name) ||
        !(ASSET_ID.test(entry.name) || /^[a-f0-9]{64}\.(png|jpg|webp|gif)\.tmp-[a-f0-9-]{36}$/.test(entry.name))) continue;
      const target = path.join(this.directory, entry.name);
      try {
        if (now - (await fs.stat(target)).mtimeMs < ORPHAN_RETENTION_MS) continue;
        await fs.unlink(target);
        removed++;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return removed;
  }
  async hydrate(recordId, snapshot) {
    return { recordId, snapshot,
      ...(snapshot.coverAsset ? { coverDataUrl: await this.read(snapshot.coverAsset) } : {}),
      ...(snapshot.formCoverAsset ? { formCoverDataUrl: await this.read(snapshot.formCoverAsset) } : {}) };
  }
}

module.exports = { MAX_DRAFT_BYTES, ORPHAN_RETENTION_MS, normalizeEditorDraft, EditorDraftAssets };
