export interface LyricDocumentContractV2 {
  schemaVersion: 2;
  id: string;
  revision: number;
  blocks: Array<{
    id: string;
    units: Array<{ id: string; source: string[]; translation?: string[] }>;
    formatting?: {
      sourcePresent: boolean;
      translationPresent: boolean;
      sourceSeparatorAfter: string;
      translationSeparatorAfter: string;
    };
  }>;
  formatting?: { sourcePrefix: string; translationPrefix: string };
}
export type LyricDocumentTrack = "source" | "translation";
export function isLyricDocumentV2(value: unknown): value is LyricDocumentContractV2;
export function isCanonicalLyricDocumentV2(value: unknown): value is LyricDocumentContractV2;
export function serializeLyricDocumentTrack(document: LyricDocumentContractV2, track: LyricDocumentTrack): string;
