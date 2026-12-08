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
  if (isLyricDocumentV2(value)) return cloneLyricDocument(value);
  return createLyricDocumentV2(legacy.lyrics ?? "", legacy.translationText ?? "");
}
