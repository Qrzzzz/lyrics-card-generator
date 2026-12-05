import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const reportDirectory = path.join(root, "playwright-report", "desktop");
export const exportOverflowTolerance = 4;
export const activeCompleteExportButtonSelector =
  '[data-testid="export-settings-panel"][data-active="true"] [data-testid="complete-export-button"]';

export const builtInAutoWidthCases = [
  { id: "opalite", lyricLines: 4, translationLines: 4, min: 1360, max: 1400 },
  { id: "opposite", lyricLines: 4, translationLines: 4, min: 820, max: 860 },
  { id: "yuusha", lyricLines: 3, translationLines: 3, min: 1080, max: 1120 },
  { id: "glorious-years", lyricLines: 6, translationLines: 0, min: 780, max: 820 },
  { id: "honeybee", lyricLines: 4, translationLines: 4, min: 860, max: 900 },
  { id: "lies", lyricLines: 3, translationLines: 3, min: 900, max: 940 }
];

export const rendererDialogs = [];
export const searchRequests = [];
export const resolveRequests = [];
export const titlebarVisualMetrics = [];

export const ctx = {
  electronApp: null,
  page: null,
  heldSongResolve: null,
  titlebarPerformanceComparison: null,
  runVisualDiagnostics: false,
  executablePath: "",
  userDataDirectory: ""
};
