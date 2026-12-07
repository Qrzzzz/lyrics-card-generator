function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isPlainObject(value) {
  return isRecord(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function isLyricLine(value) {
  return typeof value === "string" && !/[\r\n]/u.test(value);
}
function isBlankFormattingText(value) {
  return typeof value === "string" && !/\S/u.test(value) && !value.includes("\r");
}
function isDocumentFormatting(value) {
  return isRecord(value) &&
    isBlankFormattingText(value.sourcePrefix) &&
    isBlankFormattingText(value.translationPrefix);
}
function isBlockFormatting(value) {
  return isRecord(value) &&
    typeof value.sourcePresent === "boolean" &&
    typeof value.translationPresent === "boolean" &&
    isBlankFormattingText(value.sourceSeparatorAfter) &&
    isBlankFormattingText(value.translationSeparatorAfter);
}
function isLyricUnit(value) {
  return isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    Array.isArray(value.source) &&
    value.source.every(isLyricLine) &&
    (value.translation === undefined || (
      Array.isArray(value.translation) && value.translation.every(isLyricLine)
    ));
}
function isLyricBlock(value) {
  return isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    Array.isArray(value.units) &&
    value.units.length > 0 &&
    value.units.every(isLyricUnit) &&
    (value.formatting === undefined || isBlockFormatting(value.formatting));
}
/** Shared renderer/main-process Lyrics Document V2 contract. */
function isLyricDocumentV2(value) {
  if (!isRecord(value)) return false;
  if (
    value.schemaVersion !== 2 ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !Array.isArray(value.blocks) ||
    !value.blocks.every(isLyricBlock) ||
    (value.formatting !== undefined && !isDocumentFormatting(value.formatting))
  ) return false;
  const ids = new Set([value.id]);
  for (const block of value.blocks) {
    if (ids.has(block.id)) return false;
    ids.add(block.id);
    for (const unit of block.units) {
      if (ids.has(unit.id)) return false;
      ids.add(unit.id);
    }
  }
  return true;
}
function exactKeys(value, expected) {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}
function boundedId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}
function lyricLineArrayFits(value) {
  return Array.isArray(value) && value.length <= 20_000 && value.every((line) => (
    typeof line === "string" && line.length <= 120_000 && !line.includes("\n") && !line.includes("\r")
  ));
}
function blankFormattingTextFits(value) {
  return typeof value === "string" && value.length <= 120_000 && !/\S/u.test(value) && !value.includes("\r");
}
function isCanonicalLyricDocumentV2(input) {
  if (!isPlainObject(input) || !isLyricDocumentV2(input)) return false;
  const documentKeys = Reflect.ownKeys(input);
  const hasFormatting = documentKeys.includes("formatting");
  const validDocumentKeys = hasFormatting
    ? [
        ["schemaVersion", "id", "revision", "formatting", "blocks"],
        ["schemaVersion", "id", "revision", "blocks", "formatting"]
      ].some((expected) => documentKeys.length === expected.length && documentKeys.every((key, index) => key === expected[index]))
    : documentKeys.length === 4 && documentKeys.every((key, index) => key === ["schemaVersion", "id", "revision", "blocks"][index]);
  if (!validDocumentKeys || !boundedId(input.id) || input.blocks.length > 20_000) return false;
  if (hasFormatting && (
    !exactKeys(input.formatting, ["sourcePrefix", "translationPrefix"]) ||
    !blankFormattingTextFits(input.formatting.sourcePrefix) ||
    !blankFormattingTextFits(input.formatting.translationPrefix)
  )) return false;
  const ids = new Set([input.id]);
  for (const block of input.blocks) {
    if (!isPlainObject(block)) return false;
    const keys = Reflect.ownKeys(block);
    const hasBlockFormatting = keys.includes("formatting");
    const expectedBlockKeys = hasBlockFormatting ? ["id", "formatting", "units"] : ["id", "units"];
    if (
      keys.length !== expectedBlockKeys.length ||
      keys.some((key, index) => key !== expectedBlockKeys[index]) ||
      !boundedId(block.id) ||
      ids.has(block.id) ||
      (hasBlockFormatting && (
        !exactKeys(block.formatting, ["sourcePresent", "translationPresent", "sourceSeparatorAfter", "translationSeparatorAfter"]) ||
        typeof block.formatting.sourcePresent !== "boolean" ||
        typeof block.formatting.translationPresent !== "boolean" ||
        !blankFormattingTextFits(block.formatting.sourceSeparatorAfter) ||
        !blankFormattingTextFits(block.formatting.translationSeparatorAfter)
      )) ||
      !Array.isArray(block.units) ||
      block.units.length === 0 ||
      block.units.length > 20_000
    ) return false;
    ids.add(block.id);
    for (const unit of block.units) {
      if (!isPlainObject(unit)) return false;
      const unitKeys = Reflect.ownKeys(unit);
      const hasTranslation = unitKeys.includes("translation");
      const expectedUnitKeys = hasTranslation ? ["id", "source", "translation"] : ["id", "source"];
      if (
        unitKeys.length !== expectedUnitKeys.length ||
        unitKeys.some((key, index) => key !== expectedUnitKeys[index]) ||
        !boundedId(unit.id) ||
        ids.has(unit.id) ||
        !lyricLineArrayFits(unit.source) ||
        (hasTranslation && !lyricLineArrayFits(unit.translation))
      ) return false;
      ids.add(unit.id);
    }
  }
  return true;
}
function serializeLyricDocumentTrack(document, track) {
  let value = track === "source"
    ? document.formatting?.sourcePrefix ?? ""
    : document.formatting?.translationPrefix ?? "";
  for (const block of document.blocks) {
    const formatting = block.formatting ?? {
      sourcePresent: block.units.some((unit) => unit.source.length > 0),
      translationPresent: block.units.some((unit) => (unit.translation?.length ?? 0) > 0),
      sourceSeparatorAfter: "",
      translationSeparatorAfter: ""
    };
    const present = track === "source" ? formatting.sourcePresent : formatting.translationPresent;
    if (!present) continue;
    const lines = track === "source"
      ? block.units.flatMap((unit) => unit.source)
      : block.units.flatMap((unit) => unit.translation ?? []);
    value += lines.join("\n");
    value += track === "source" ? formatting.sourceSeparatorAfter : formatting.translationSeparatorAfter;
  }
  return value;
}
module.exports = { isCanonicalLyricDocumentV2, isLyricDocumentV2, serializeLyricDocumentTrack };
