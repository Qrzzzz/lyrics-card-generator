import { spawn } from "node:child_process";
import os from "node:os";

const P0_TESTS = [
  "scripts/test-image-url-policy.ts",
  "scripts/test-safe-fetch.ts",
  "scripts/test-ai-provider-redirects.ts",
  "scripts/test-image-proxy-cancellation.ts",
  "scripts/test-app-api-request-boundary.ts",
  "scripts/test-resource-budgets.ts",
  "scripts/test-distribution-budgets.mjs",
  "scripts/test-document-transactions.ts",
  "scripts/test-ai-translation-transactions.ts",
  "scripts/test-ai-desktop-cancellation.ts",
  "scripts/test-ai-desktop-errors.ts",
  "scripts/test-export-transactions.ts",
  "scripts/test-image-output-controller.ts",
  "scripts/test-image-download-monitor.cjs",
  "scripts/test-export-card-readiness.ts"
];

const CORE_ONLY_TESTS = [
  "scripts/test-lyrics-document-v2.ts",
  "scripts/test-lyric-separator.tsx",
  "scripts/test-lyric-typography.tsx",
  "scripts/test-palette-extraction.ts",
  "scripts/test-palette-image-cache.ts",
  "scripts/test-solid-background.tsx",
  "scripts/test-spatial-color-field.ts",
  "scripts/test-background-composition.ts",
  "scripts/test-card-content-depth.ts",
  "scripts/test-electron-startup-orchestration.cjs",
  "scripts/test-static-cache-policy.mjs",
  "scripts/test-static-asset-equivalence.cjs",
  "scripts/test-editor-autosave.ts",
  "scripts/test-draft-lifecycle.ts",
  "scripts/test-v2-core.ts",
  "scripts/test-v32-settings.ts",
  "scripts/test-electron-system-appearance.cjs",
  "scripts/test-v321-theme-tokens.ts",
  "scripts/test-light-acrylic-contrast.ts",
  "scripts/test-project-signature.tsx",
  "scripts/test-v34-layout-grid.ts",
  "scripts/test-artwork-geometry.ts",
  "scripts/test-auto-width.ts",
  "scripts/test-landscape-plan.ts",
  "scripts/test-stepper-layout.ts",
  "scripts/test-window-geometry.cjs",
  "scripts/test-editor-productivity.ts",
  "scripts/test-lyrics-workspace-layout.ts",
  "scripts/test-lyrics-workbench.ts",
  "scripts/test-lyrics-document.ts",
  "scripts/test-lyrics-viewport.ts",
  "scripts/test-examples.ts",
  "scripts/test-settings-wing.ts",
  "scripts/test-support-addresses.ts",
  "scripts/test-ai-settings-save-controller.ts",
  "scripts/test-release-consistency.ts",
  "scripts/test-click-spark-animation.ts",
  "scripts/test-toast-queue.ts",
  "scripts/test-motion-system.ts",
  "scripts/test-ai-provider-response.ts",
  "scripts/test-netease-search-normalize.ts",
  "scripts/test-electron-ai-prompt-settings.cjs",
  "scripts/test-electron-ai-settings-store.cjs",
  "scripts/test-electron-font-options.cjs",
  "scripts/test-electron-font-directory-service.cjs",
  "scripts/test-shared-contracts.ts",
  "scripts/test-domain-services.cjs",
  "scripts/test-history-scale.ts"
];

const STABILITY_TESTS = [
  "scripts/test-app-preferences-reconciliation.ts",
  "scripts/test-app-preferences-behavior.ts",
  "scripts/test-app-preference-save-coordinator.ts",
  "scripts/test-shutdown-coordinator.ts",
  "scripts/test-ai-error-localization.ts",
  "scripts/test-locale-completeness.ts",
  "scripts/test-electron-static-analysis.cjs",
  "scripts/test-electron-single-instance.cjs",
  "scripts/test-installer-theme.mjs",
  "scripts/test-release-source-policy.mjs",
  "scripts/test-release-state-resolver.mjs",
  "scripts/test-release-powershell-syntax.cjs",
  "scripts/test-release-state-store.mjs",
  "scripts/test-release-cli.mjs",
  "scripts/test-release-candidate.mjs",
  "scripts/test-release-main-runtime.mjs",
  "scripts/test-release-workflow.cjs",
  "scripts/test-ci-workflow.cjs",
  "scripts/test-app-updater.cjs",
  "scripts/test-ci-browser-runtime.mjs",
  "scripts/test-desktop-artifact.mjs",
  "scripts/test-desktop-regression-governance.mjs"
];

const SUITES = {
  p0: P0_TESTS,
  core: [...P0_TESTS, ...CORE_ONLY_TESTS],
  stability: STABILITY_TESTS
};

function parseArgs(argv) {
  const suiteArg = argv.find((arg) => arg.startsWith("--suite="))?.slice("--suite=".length);
  const filterArg = argv.find((arg) => arg.startsWith("--filter="))?.slice("--filter=".length)?.trim() || "";
  const concurrencyArg = argv.find((arg) => arg.startsWith("--concurrency="))?.slice("--concurrency=".length);
  if (!suiteArg || !Object.hasOwn(SUITES, suiteArg)) {
    throw new Error(`Select --suite=${Object.keys(SUITES).join("|")}`);
  }
  const defaultConcurrency = Math.max(1, Math.min(6, os.availableParallelism?.() ?? 4));
  const concurrency = concurrencyArg ? Number.parseInt(concurrencyArg, 10) : defaultConcurrency;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error(`Invalid --concurrency value: ${concurrencyArg}`);
  }
  return { suite: suiteArg, filter: filterArg, concurrency };
}

function runTestFile(file) {
  const args = /\.(?:ts|tsx)$/.test(file) ? ["--import", "tsx", file] : [file];
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => {
      resolve({ file, exitCode: 1, elapsedMs: Date.now() - startedAt, stdout, stderr: `${stderr}\n${error.message}`.trim() });
    });
    child.once("exit", (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 0);
      resolve({ file, exitCode, elapsedMs: Date.now() - startedAt, stdout, stderr });
    });
  });
}

async function main() {
  const { suite, filter, concurrency } = parseArgs(process.argv.slice(2));
  const files = filter ? SUITES[suite].filter((file) => file.includes(filter)) : SUITES[suite];
  if (files.length === 0) {
    throw new Error(`No tests matched suite=${suite} filter=${filter}`);
  }

  const startedAt = Date.now();
  const results = new Array(files.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < files.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await runTestFile(files[current]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));

  const failed = results.filter((result) => result.exitCode !== 0);
  if (failed.length > 0) {
    for (const item of failed) {
      process.stderr.write(`\n[FAIL] ${item.file} (exit ${item.exitCode}, ${item.elapsedMs}ms)\n`);
      if (item.stdout.trim()) process.stderr.write(`${item.stdout.trim()}\n`);
      if (item.stderr.trim()) process.stderr.write(`${item.stderr.trim()}\n`);
    }
    process.stderr.write(`\nSuite "${suite}" failed: ${failed.length}/${results.length} test(s) failed in ${Date.now() - startedAt}ms.\n`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `Suite "${suite}" passed: ${results.length}/${results.length} tests in ${Date.now() - startedAt}ms (concurrency=${Math.min(concurrency, files.length)}).`
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
