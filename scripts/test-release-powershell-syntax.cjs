const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");

const PARSER_COMMAND = `
$source = [Console]::In.ReadToEnd()
$tokens = $null
$errors = $null
[System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors) | Out-Null
if ($errors.Count -gt 0) {
  $errors | ForEach-Object { [Console]::Error.WriteLine($_.Message) }
  exit 1
}
`;

function extractPowerShellBlocks(workflow) {
  const lines = workflow.split(/\r?\n/);
  const blocks = [];

  for (let index = 0; index < lines.length; index += 1) {
    const shellMatch = lines[index].match(/^(\s*)shell:\s*pwsh\s*$/);
    if (!shellMatch) continue;
    const propertyIndent = shellMatch[1].length;
    let runLine = -1;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (line.trim() && line.match(/^\s*/)[0].length < propertyIndent) break;
      if (line.match(/^\s*/)[0].length === propertyIndent && /^\s*run:\s*\|\s*$/.test(line)) {
        runLine = cursor;
        break;
      }
    }
    assert.ok(runLine >= 0, `pwsh declaration on line ${index + 1} has a literal run block`);

    const bodyIndent = propertyIndent + 2;
    const body = [];
    let cursor = runLine + 1;
    for (; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      const indentation = line.match(/^\s*/)[0].length;
      if (line.trim() && indentation <= propertyIndent) break;
      body.push(line.length >= bodyIndent ? line.slice(bodyIndent) : "");
    }
    blocks.push({ line: runLine + 1, source: body.join("\n") });
    index = cursor - 1;
  }

  assert.ok(blocks.length >= 10, "all release PowerShell boundaries were discovered");
  return blocks;
}

function isCiEnvironment(env = process.env) {
  return env.CI === "true" || env.CI === "1" || env.GITHUB_ACTIONS === "true";
}

function runPwsh(spawnFn, args, options, contextLabel) {
  const result = spawnFn("pwsh", args, { encoding: "utf8", ...options });
  if (result.error) {
    const error = new Error(
      `${contextLabel}: failed to execute pwsh (${result.error.code || "ERROR"}): ${result.error.message}`
    );
    error.code = result.error.code;
    error.cause = result.error;
    throw error;
  }
  return result;
}

function probePwsh(spawnFn) {
  const result = spawnFn(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"],
    { encoding: "utf8" }
  );
  if (result.error) {
    if (result.error.code === "ENOENT") {
      return { available: false, reason: "pwsh executable not found in PATH (ENOENT)" };
    }
    throw new Error(`Failed to probe pwsh (${result.error.code || "ERROR"}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `pwsh availability probe exited with status ${result.status}: ${(result.stderr || result.stdout || "").trim()}`
    );
  }
  return { available: true, version: (result.stdout || "").trim() };
}

function runReleasePowerShellSyntaxChecks({
  workflow,
  spawnFn = spawnSync,
  env = process.env,
  requirePwsh = false
}) {
  const blocks = extractPowerShellBlocks(workflow);
  const probe = probePwsh(spawnFn);

  if (!probe.available) {
    if (requirePwsh || isCiEnvironment(env)) {
      throw new Error(
        `PowerShell (pwsh) is required in CI to validate .github/workflows/release.yml syntax and failure propagation, but ${probe.reason}.`
      );
    }
    return { status: "skipped", reason: probe.reason, blocksCount: blocks.length };
  }

  for (const block of blocks) {
    const result = runPwsh(
      spawnFn,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PARSER_COMMAND],
      { input: block.source },
      `PowerShell syntax check after workflow line ${block.line}`
    );
    const details = (result.stderr || result.stdout || "").trim() || `exit status ${result.status}`;
    assert.equal(
      result.status,
      0,
      `PowerShell run block after workflow line ${block.line} parses cleanly: ${details}`
    );
  }

  // Exercise the actual policy block without running npm or touching release
  // state: an earlier native-command failure must stop before the next check.
  const releasePolicyBlock = blocks.find((block) => block.source.includes("npx tsx scripts/test-release-consistency.ts"));
  assert.ok(releasePolicyBlock, "release-only policy block was discovered");
  const failureProbe = releasePolicyBlock.source
    .replace("npx tsx scripts/test-release-consistency.ts", '& node -e "process.exit(17)"')
    .concat("\nWrite-Output 'POLICY_COMPLETED'");
  const failureResult = runPwsh(
    spawnFn,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", failureProbe],
    {},
    "release policy native failure probe"
  );
  assert.notEqual(failureResult.status, 0, "a failed first native policy command must fail the step");
  assert.match(failureResult.stderr, /17/, "the failure comes from the injected native exit code");
  assert.doesNotMatch(failureResult.stdout, /POLICY_COMPLETED/, "a later successful command cannot mask the failure");

  const successResult = runPwsh(
    spawnFn,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", failureProbe.replace("process.exit(17)", "process.exit(0)")],
    {},
    "release policy native success probe"
  );
  assert.equal(successResult.status, 0, "successful release policy continues normally");
  assert.match(successResult.stdout, /POLICY_COMPLETED/, "the policy step completes on success");

  const runtimeAuditBlock = blocks.find((block) => block.source.includes("npm run desktop-runtime-audit:prepare"));
  assert.ok(runtimeAuditBlock, "packaged runtime audit block was discovered");
  const runtimeFailureProbe = runtimeAuditBlock.source
    .replace("npm run desktop-runtime-audit:prepare", '& node -e "process.exit(17)"')
    .replace("npm run desktop-runtime-audit:check", "Write-Output 'RUNTIME_AUDIT_REACHED_CHECK'");
  const runtimeFailure = runPwsh(
    spawnFn,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", runtimeFailureProbe],
    {},
    "runtime audit native failure probe"
  );
  assert.notEqual(runtimeFailure.status, 0, "failed runtime audit preparation fails the step");
  assert.match(runtimeFailure.stderr, /17/, "runtime failure comes from the injected native exit code");
  assert.doesNotMatch(runtimeFailure.stdout, /RUNTIME_AUDIT_REACHED_CHECK/, "stale audit input cannot be checked after preparation fails");

  const runtimeSuccess = runPwsh(
    spawnFn,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", runtimeFailureProbe.replace("process.exit(17)", "process.exit(0)")],
    {},
    "runtime audit native success probe"
  );
  assert.equal(runtimeSuccess.status, 0, "successful runtime preparation continues normally");
  assert.match(runtimeSuccess.stdout, /RUNTIME_AUDIT_REACHED_CHECK/, "a fresh runtime input proceeds to the audit check");

  return { status: "passed", blocksCount: blocks.length };
}

function runSelfTests(workflow) {
  const enoent = Object.assign(new Error("spawnSync pwsh ENOENT"), { code: "ENOENT" });
  const missingPwshSpawn = () => ({ status: null, stdout: "", stderr: "", error: enoent });

  // 1. Local non-CI environment without pwsh skips cleanly with an explicit reason.
  const skipped = runReleasePowerShellSyntaxChecks({
    workflow,
    spawnFn: missingPwshSpawn,
    env: {},
    requirePwsh: false
  });
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.reason, /ENOENT/);
  assert.ok(skipped.blocksCount >= 10);

  // 2. CI environment or explicit --require-pwsh without pwsh fails clearly.
  assert.throws(
    () => runReleasePowerShellSyntaxChecks({ workflow, spawnFn: missingPwshSpawn, env: { CI: "true" } }),
    /PowerShell \(pwsh\) is required in CI/
  );
  assert.throws(
    () => runReleasePowerShellSyntaxChecks({ workflow, spawnFn: missingPwshSpawn, env: {}, requirePwsh: true }),
    /PowerShell \(pwsh\) is required in CI/
  );

  // 3. Syntax parse failure surfaces the parser error rather than undefined.
  let parseCallCount = 0;
  const parseFailureSpawn = (_cmd, args) => {
    if (args.includes("$PSVersionTable.PSVersion.ToString()")) {
      return { status: 0, stdout: "7.4.6\n", stderr: "" };
    }
    parseCallCount += 1;
    if (parseCallCount === 1) {
      return { status: 1, stdout: "", stderr: "Unexpected token '}' in expression or statement.\n" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => runReleasePowerShellSyntaxChecks({ workflow, spawnFn: parseFailureSpawn, env: { CI: "true" } }),
    /Unexpected token '\}'/
  );

  // 4. Normal execution path succeeds end-to-end when pwsh validates syntax and propagation.
  const happySpawn = (_cmd, args) => {
    const command = args[args.length - 1] || "";
    if (command === "$PSVersionTable.PSVersion.ToString()") {
      return { status: 0, stdout: "7.4.6\n", stderr: "" };
    }
    if (command === PARSER_COMMAND) {
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command.includes("process.exit(17)")) {
      return { status: 1, stdout: "", stderr: "Native command exited with code 17\n" };
    }
    if (command.includes("POLICY_COMPLETED")) {
      return { status: 0, stdout: "POLICY_COMPLETED\n", stderr: "" };
    }
    if (command.includes("RUNTIME_AUDIT_REACHED_CHECK")) {
      return { status: 0, stdout: "RUNTIME_AUDIT_REACHED_CHECK\n", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "Unexpected command" };
  };
  const passed = runReleasePowerShellSyntaxChecks({
    workflow,
    spawnFn: happySpawn,
    env: { CI: "true" }
  });
  assert.equal(passed.status, "passed");
  assert.ok(passed.blocksCount >= 10);
}

if (require.main === module) {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  runSelfTests(workflow);

  const outcome = runReleasePowerShellSyntaxChecks({
    workflow,
    spawnFn: spawnSync,
    env: process.env,
    requirePwsh: process.argv.includes("--require-pwsh")
  });

  if (outcome.status === "skipped") {
    console.log(
      `Release workflow PowerShell syntax self-tests passed; live pwsh execution skipped in local non-CI environment (${outcome.reason}) for ${outcome.blocksCount} run blocks`
    );
  } else {
    console.log(
      `Release workflow PowerShell syntax tests passed for ${outcome.blocksCount} run blocks; native failure propagation passed`
    );
  }
}

module.exports = {
  extractPowerShellBlocks,
  isCiEnvironment,
  probePwsh,
  runReleasePowerShellSyntaxChecks,
  runSelfTests
};
