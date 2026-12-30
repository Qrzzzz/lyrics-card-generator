import { z } from "zod";

const boundedNumber = () => z.number().finite().min(0).max(100_000);
const boundedInteger = () => boundedNumber().int();
const boundedString = (maxLength = 2048) => z.string().max(maxLength);
const hexColorString = () =>
  z.string().max(2048).regex(/^#[a-f0-9]{6}$/i).transform((value) => value.toUpperCase());

export const CARD_RATIO_VALUES = ["1:1", "4:5", "9:16", "16:9", "21:9", "3:2", "custom"] as const;

export const FontSchemeInputsSchema = z.object({
  mode: z.enum(["preset", "custom"]),
  presetId: z.enum(["source-han-sans", "source-han-serif", "mona-sans"]).optional(),
  cjkFontFamily: boundedString(512),
  latinFontFamily: boundedString(512)
});

export const LandscapeLayoutInputsSchema = z.object({
  autoLyricsWidth: z.boolean(),
  lyricsWidth: boundedNumber(),
  autoHeight: z.boolean(),
  requestedHeight: boundedNumber()
});

export const CardStyleInputsSchema = z.object({
  backgroundMode: z.enum(["palette", "gradient", "solid"]),
  solidColor: hexColorString().optional(),
  gradientLayoutSeed: boundedInteger().optional(),
  solidColorSource: z.enum(["auto", "user"]).optional(),
  layoutMode: z.enum(["portrait", "landscape"]),
  ratio: z.enum(CARD_RATIO_VALUES),
  width: boundedNumber(),
  height: boundedNumber(),
  autoWidth: z.boolean(),
  autoHeight: z.boolean(),
  font: z.enum(["sans-heavy", "serif-heavy", "system-sans", "system-serif"]),
  fontScheme: FontSchemeInputsSchema.optional(),
  customFontEnabled: z.boolean().optional(),
  customFontFamily: boundedString().optional(),
  customFontLabel: boundedString().optional(),
  customFontWeight: boundedNumber().optional(),
  customFontStyle: z.enum(["normal", "italic"]).optional(),
  lyricFontSize: boundedNumber(),
  lineHeight: boundedNumber(),
  align: z.enum(["left", "center"]),
  lyricMaterial: z.enum(["solid", "light"]).optional(),
  textColorMode: z.enum(["auto", "preset", "custom"]),
  textColorPreset: z.enum(["white", "black", "warmWhite", "cream", "charcoal", "softBlue", "softGold"]),
  customTextColor: boundedString(),
  resolvedTextColor: boundedString(),
  translationScale: boundedNumber(),
  allowMultiLineTitle: z.boolean(),
  instrumentalMultiLineTitle: z.boolean().optional(),
  contentMode: z.enum(["lyrics", "instrumental"]),
  instrumentalText: boundedString(),
  showCover: z.boolean(),
  showSongInfo: z.boolean(),
  showAlbumName: z.boolean(),
  showGeneratedWatermark: z.boolean(),
  showSharedBy: z.boolean(),
  sharedByText: boundedString(),
  showWatermark: z.boolean(),
  showFineGrid: z.boolean(),
  fineGridDensity: z.enum(["sparse", "medium", "dense"]),
  coverCropScale: boundedNumber(),
  watermark: boundedString(),
  landscapeLayout: LandscapeLayoutInputsSchema.optional()
});

export type FontSchemeInputs = z.infer<typeof FontSchemeInputsSchema>;
export type LandscapeLayoutInputs = z.infer<typeof LandscapeLayoutInputsSchema>;
export type CardStyleInputs = z.infer<typeof CardStyleInputsSchema>;

/**
 * Schema 1 accepts missing legacy style fields, then the renderer supplies its
 * defaults. Unknown/derived fields are stripped; authored values are validated.
 */
const DraftCardStyleSchema = CardStyleInputsSchema.partial().required({
  contentMode: true,
  layoutMode: true,
  ratio: true,
  font: true
});

export function normalizeDraftStyle(input: unknown): Partial<CardStyleInputs> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const parsed = DraftCardStyleSchema.safeParse(input);
  if (!parsed.success) return null;
  const cleaned: Partial<CardStyleInputs> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) {
      (cleaned as Record<string, unknown>)[key] = value;
    }
  }
  return cleaned;
}
