const primitives = require("./import-history-primitives");
const fileStream = require("./import-history-file-stream");
const manualSave = require("./import-history-manual-save");
const normalization = require("./import-history-normalization");
const policy = require("./import-history-policy");
const { ImportHistoryStore } = require("./import-history-store");

module.exports = {
  AUDIO_EXTENSIONS: primitives.AUDIO_EXTENSIONS,
  DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES: primitives.DEFAULT_IMPORT_FILE_STREAM_CHUNK_BYTES,
  DEFAULT_IMPORT_HISTORY_LIMIT: primitives.DEFAULT_IMPORT_HISTORY_LIMIT,
  IMAGE_EXTENSIONS: primitives.IMAGE_EXTENSIONS,
  IMPORT_HISTORY_SCHEMA_VERSION: primitives.IMPORT_HISTORY_SCHEMA_VERSION,
  ImportHistoryFileStreamRegistry: fileStream.ImportHistoryFileStreamRegistry,
  ImportHistoryStore,
  MAX_AUDIO_BYTES: primitives.MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES: primitives.MAX_IMAGE_BYTES,
  cleanupImportHistoryTemporaryFiles: fileStream.cleanupImportHistoryTemporaryFiles,
  importHistoryDedupeKey: policy.importHistoryDedupeKey,
  importHistoryDocumentVersion: policy.importHistoryDocumentVersion,
  isCanonicalManualSaveEnvelope: manualSave.isCanonicalManualSaveEnvelope,
  normalizeHttpUrl: primitives.normalizeHttpUrl,
  normalizeImportHistoryDocument: normalization.normalizeImportHistoryDocument,
  normalizeImportHistoryLimit: policy.normalizeImportHistoryLimit,
  normalizeImportHistoryRecord: normalization.normalizeImportHistoryRecord,
  platformSongKey: policy.platformSongKey,
  preserveCorruptHistoryFile: fileStream.preserveCorruptHistoryFile,
  readValidatedImportFile: fileStream.readValidatedImportFile,
  toPublicImportHistoryRecord: policy.toPublicImportHistoryRecord,
  validateImportFileDescriptor: fileStream.validateImportFileDescriptor,
  withHistoryLimit: policy.withHistoryLimit
};
