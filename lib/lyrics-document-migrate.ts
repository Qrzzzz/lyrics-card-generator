import {
  cloneLyricDocument,
  createLyricDocumentV2,
  isLyricDocumentV2,
  type LyricDocumentV2
} from "@/lib/lyrics-document";

export { isLyricDocumentV2 };

export function migrateLyricDocumentV2(
  value: unknown,
  legacy: { lyrics?: string; translationText?: string } = {}
): LyricDocumentV2 {
  if (isLyricDocumentV2(value)) {
    const document = cloneLyricDocument(value);
    // Pre-6.11.1 separators were standalone units, sometimes on only one track.
    // Keep the ID and pairing of every authored unit on either side.
    for (const block of document.blocks) {
      block.units = block.units.filter((unit) => {
        const lines = [...unit.source, ...(unit.translation ?? [])];
        return !lines.length || lines.some((line) => line.trim() !== "<separator />");
      });
    }
    document.blocks = document.blocks.filter((block) => block.units.length > 0);
    return document;
  }
  return createLyricDocumentV2(legacy.lyrics ?? "", legacy.translationText ?? "");
}
