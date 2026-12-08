import { spawn } from "node:child_process";
import os from "node:os";

const P0_TESTS = [
  "scripts/tests/security-and-network.test.ts",
  "scripts/tests/ai-and-transactions.test.ts",
  "scripts/tests/export-and-output.test.ts"
];

const CORE_ONLY_TESTS = [
  "scripts/tests/lyrics-and-typography.test.tsx",
  "scripts/tests/visual-and-layout.test.tsx",
  "scripts/tests/editor-and-settings.test.ts",
  "scripts/tests/contracts-and-history.test.ts",
  "scripts/tests/electron-core.test.mjs",
  "scripts/test-release-consistency.ts",
  "scripts/test-static-asset-equivalence.cjs"
];

const STABILITY_TESTS = [
  "scripts/tests/preferences-and-lifecycle.test.ts",
  "scripts/tests/electron-stability.test.mjs",
  "scripts/tests/release-tooling.test.mjs",
  "scripts/tests/ci-and-governance.test.mjs"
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
  const isNodeTest = /\.test\.(?:ts|tsx|mjs|cjs)$/.test(file);
  const isTs = /\.(?:ts|tsx)$/.test(file);
  const args = isNodeTest
    ? [...(isTs ? ["--import", "tsx"] : []), "--test", file]
    : [...(isTs ? ["--import", "tsx"] : []), file];
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("close", (code, signal) => {
      resolve({
        file,
        ok: code === 0,
        code,
        signal,
        elapsedMs: Date.now() - startedAt,
        stdout,
        stderr
      });
    });
    child.on("error", (error) => {
      resolve({
        file,
        ok: false,
        code: 1,
        signal: null,
        elapsedMs: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}\n${error.stack || error.message}`
      });
    });
  });
}

async function main() {
  const { suite, filter, concurrency } = parseArgs(process.argv.slice(2));
  const files = SUITES[suite].filter((file) => !filter || file.includes(filter));
  if (files.length === 0) {
    throw new Error(`No test files matched suite=${suite} filter=${filter}`);
  }

  const startedAt = Date.now();
  const results = new Array(files.length);
  let cursor = 0;

  async function worker() {
    while (cursor < files.length) {
      const index = cursor++;
      results[index] = await runTestFile(files[index]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));

  const failures = results.filter((result) => !result.ok);
  const totalElapsedMs = Date.now() - startedAt;

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`\n[FAIL] ${failure.file} (exit=${failure.code ?? failure.signal}, ${failure.elapsedMs}ms)`);
      if (failure.stdout.trim()) console.error(failure.stdout.trim());
      if (failure.stderr.trim()) console.error(failure.stderr.trim());
    }
    console.error(`\nSuite "${suite}" failed: ${failures.length}/${files.length} files failed in ${totalElapsedMs}ms.`);
    process.exitCode = 1;
    return;
  }

  console.log(`Suite "${suite}" passed: ${files.length}/${files.length} suites in ${totalElapsedMs}ms (concurrency=${concurrency}).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
