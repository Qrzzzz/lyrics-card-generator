import test from "node:test";
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import __path, { join } from "node:path";
import path from "node:path";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { authorizeReleaseSource, ReleaseSourceError, releaseSourcePolicy, releaseSourcePolicy as policy } from "../verify-release-source.mjs";
import { createReleaseStateClient, ReleaseStateError, resolveGitHubRelease } from "../resolve-github-release.mjs";
import os, { tmpdir } from "node:os";
import { saveReleaseState } from "../release-state-store.mjs";
import { parseArgs, assertRun, assertAssets, publishRelease, probeCi, inspectJobs, createWaiter, createBoundedFetch, synchronizePushedPr, releasePollDelay } from "../release-cli.mjs";
import { validateCandidateTransition, prepareReleaseCandidate, archiveReleaseCandidate } from "../release-candidate.mjs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { selectMainRuntime, assertRuntimeProof, assertAttestedManifest, verifyReusedFiles } from "../release-main-runtime.mjs";
import { runtimeFileManifest } from "../desktop-test-bundle.mjs";
import { spawnSync } from "node:child_process";

test("release-source-policy", async () => {
  const fixtureUrl = (name) => new URL(`../fixtures/release-source/${name}`, import.meta.url);
  const readFixture = (name) => JSON.parse(readFileSync(fixtureUrl(name), "utf8"));
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const FINAL_PR_HEAD = "cccccccccccccccccccccccccccccccccccccccc";

  function review({
    id,
    login,
    state = "APPROVED",
    commitId = FINAL_PR_HEAD,
    submittedAt,
    accountType = "User"
  }) {
    return {
      id,
      state,
      submitted_at: submittedAt,
      commit_id: commitId,
      user: { login, type: accountType }
    };
  }

  function configureReviewer(fixture, login, { permission = "write", accountType = "User" } = {}) {
    fixture.reviewerPermissions[login.toLowerCase()] = {
      permission,
      role_name: permission,
      user: { login, type: accountType }
    };
  }

  function approvalPolicy({ requiredApprovals = 1, trustedReviewers = [{ login: "trusted-reviewer" }] } = {}) {
    return { ...releaseSourcePolicy, requiredApprovals, trustedReviewers };
  }

  function applyScenario(base, scenario) {
    const fixture = clone(base);
    if (scenario.comparison) fixture.comparison = scenario.comparison;
    if (scenario.removeCheck) {
      fixture.jobs["9001"].jobs = fixture.jobs["9001"].jobs.filter((job) => job.name !== scenario.removeCheck);
    }
    if (scenario.overrideCheck) {
      Object.assign(
        fixture.jobs["9001"].jobs.find((job) => job.name === scenario.overrideCheck.name),
        scenario.overrideCheck
      );
    }
    if (scenario.overrideRun) Object.assign(fixture.workflowRuns.workflow_runs.find((run) => run.id === 9001), scenario.overrideRun);
    return fixture;
  }

  function createFixtureClient(fixture) {
    const requests = [];
    const route = async (path) => {
      requests.push(path);
      if (path.includes("/git/ref/tags/")) return fixture.tagRef;
      const annotatedTag = path.match(/\/git\/tags\/([0-9a-f]{40})$/);
      if (annotatedTag) return fixture.annotatedTags[annotatedTag[1]];
      if (path.includes("/branches/main")) return fixture.branch;
      if (path.includes("/compare/")) return fixture.comparison;
      if (/\/commits\/[0-9a-f]{40}\/pulls/.test(path)) return fixture.pullRequests;
      const reviews = path.match(/\/pulls\/(\d+)\/reviews/);
      if (reviews) return fixture.reviews[reviews[1]];
      const reviewerPermission = path.match(/\/collaborators\/([^/]+)\/permission$/);
      if (reviewerPermission) {
        const login = decodeURIComponent(reviewerPermission[1]).toLowerCase();
        if (fixture.reviewerPermissionErrors.includes(login)) throw new Error(`Permission lookup failed for ${login}`);
        const payload = fixture.reviewerPermissions[login];
        if (!payload) throw new Error(`Missing fixture permission for ${login}`);
        return payload;
      }
      if (path.includes("/actions/workflows/ci.yml/runs?")) return fixture.workflowRuns;
      const jobs = path.match(/\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs/);
      if (jobs) return fixture.jobs[jobs[1]];
      throw new Error(`Unexpected fixture request: ${path}`);
    };
    return {
      requests,
      get: route,
      async getAll(path, key = undefined) {
        const payload = await route(path);
        return key ? payload[key] : payload;
      }
    };
  }

  async function authorizeFixture(fixture, policy = releaseSourcePolicy) {
    const client = createFixtureClient(fixture);
    const evidence = await authorizeReleaseSource({
      client,
      repository: "Qrzzzz/lyrics-card-generator",
      tag: "v6.2.2",
      expectedSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      policy
    });
    return { client, evidence };
  }

  const eligible = readFixture("eligible.json");
  const { client, evidence } = await authorizeFixture(eligible);
  assert.equal(evidence.releaseSha, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(evidence.reviewedPullRequest.number, 200);
  assert.notEqual(
    evidence.releaseSha,
    evidence.reviewedPullRequest.headSha,
    "squash/rebase review evidence is associated with, not mistaken for, the final main commit"
  );
  assert.equal(evidence.reviewedPullRequest.approvals.length, 0, "the current zero-approval policy accepts a merged PR with no reviews");
  assert.ok(
    !client.requests.some((request) => request.includes("/reviews") || request.includes("/collaborators/")),
    "zero required approvals do not make review or reviewer-permission requests"
  );
  assert.equal(evidence.ci.runId, 9001, "a successful rerun supersedes an earlier failed run for the same SHA");
  assert.deepEqual(evidence.ci.checks.map((check) => check.name), releaseSourcePolicy.requiredChecks);
  assert.ok(
    client.requests.some((request) => request.includes("branch=main") && request.includes("event=push") && request.includes("head_sha=aaaaaaaa")),
    "CI lookup binds the workflow event, main branch, and exact release SHA"
  );

  for (const scenarioName of ["off-main.json", "missing-check.json", "failed-check.json"]) {
    const scenario = readFixture(scenarioName);
    const fixture = applyScenario(eligible, scenario);
    await assert.rejects(
      authorizeFixture(fixture),
      (error) => error instanceof ReleaseSourceError && error.code === scenario.expectedError,
      `${scenarioName} fails closed with ${scenario.expectedError}`
    );
  }

  for (const conclusion of ["skipped", "neutral", "cancelled"]) {
    const fixture = clone(eligible);
    fixture.jobs["9001"].jobs.find((job) => job.name === "render-boundary-regression").conclusion = conclusion;
    await assert.rejects(
      authorizeFixture(fixture),
      (error) => error instanceof ReleaseSourceError && error.code === "required_ci_not_successful",
      `the renderer check cannot authorize a release when ${conclusion}`
    );
  }
  const movedTag = clone(eligible);
  movedTag.annotatedTags["dddddddddddddddddddddddddddddddddddddddd"].object.sha = "ffffffffffffffffffffffffffffffffffffffff";
  await assert.rejects(
    authorizeFixture(movedTag),
    (error) => error instanceof ReleaseSourceError && error.code === "tag_sha_mismatch",
    "a moved annotated tag cannot reuse authorization for old bytes"
  );

  const authorSelfApproval = clone(eligible);
  configureReviewer(authorSelfApproval, "author");
  authorSelfApproval.reviews["200"] = [review({
    id: 300,
    login: "author",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(authorSelfApproval, approvalPolicy({ trustedReviewers: [{ login: "author" }] })),
    (error) => error instanceof ReleaseSourceError && error.code === "current_approval_missing",
    "the pull request author's approval never counts"
  );

  const missingAuthorIdentity = clone(authorSelfApproval);
  delete missingAuthorIdentity.pullRequests[0].user;
  await assert.rejects(
    authorizeFixture(missingAuthorIdentity, approvalPolicy({ trustedReviewers: [{ login: "author" }] })),
    (error) => error instanceof ReleaseSourceError && error.code === "review_identity_unavailable",
    "missing pull request author identity fails closed"
  );

  const untrustedExternalApproval = clone(eligible);
  configureReviewer(untrustedExternalApproval, "trusted-reviewer");
  untrustedExternalApproval.reviews["200"] = [review({
    id: 301,
    login: "external-reviewer",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(untrustedExternalApproval, approvalPolicy()),
    (error) => error instanceof ReleaseSourceError && error.code === "current_approval_missing",
    "an approval from an account outside the explicit trusted allowlist never counts"
  );

  const staleApproval = clone(eligible);
  configureReviewer(staleApproval, "trusted-reviewer");
  staleApproval.reviews["200"] = [review({
    id: 302,
    login: "trusted-reviewer",
    commitId: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(staleApproval, approvalPolicy()),
    (error) => error instanceof ReleaseSourceError && error.code === "current_approval_missing",
    "a trusted approval must apply to the pull request's final head commit"
  );

  const trustedFinalHeadApproval = clone(eligible);
  configureReviewer(trustedFinalHeadApproval, "trusted-reviewer");
  trustedFinalHeadApproval.reviews["200"] = [review({
    id: 303,
    login: "trusted-reviewer",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  const trustedEvidence = (await authorizeFixture(trustedFinalHeadApproval, approvalPolicy())).evidence;
  assert.deepEqual(trustedEvidence.reviewedPullRequest.approvals, [{
    reviewer: "trusted-reviewer",
    reviewId: 303,
    commitSha: FINAL_PR_HEAD,
    permission: "write",
    accountType: "User"
  }], "an explicitly trusted current writer's final-head approval counts");

  for (const [state, id] of [["CHANGES_REQUESTED", 305], ["DISMISSED", 307]]) {
    const supersededApproval = clone(eligible);
    configureReviewer(supersededApproval, "trusted-reviewer");
    supersededApproval.reviews["200"] = [
      review({ id: id - 1, login: "trusted-reviewer", submittedAt: "2026-08-30T11:00:00Z" }),
      review({ id, login: "trusted-reviewer", state, submittedAt: "2026-08-30T11:05:00Z" })
    ];
    await assert.rejects(
      authorizeFixture(supersededApproval, approvalPolicy()),
      (error) => error instanceof ReleaseSourceError && error.code === "current_approval_missing",
      `a later ${state} decision supersedes the reviewer's approval`
    );
  }

  const duplicateReviewer = clone(eligible);
  configureReviewer(duplicateReviewer, "trusted-reviewer");
  configureReviewer(duplicateReviewer, "second-trusted-reviewer");
  duplicateReviewer.reviews["200"] = [
    review({ id: 308, login: "trusted-reviewer", submittedAt: "2026-08-30T11:00:00Z" }),
    review({ id: 309, login: "TRUSTED-REVIEWER", submittedAt: "2026-08-30T11:05:00Z" })
  ];
  await assert.rejects(
    authorizeFixture(duplicateReviewer, approvalPolicy({
      requiredApprovals: 2,
      trustedReviewers: [{ login: "trusted-reviewer" }, { login: "second-trusted-reviewer" }]
    })),
    (error) => error instanceof ReleaseSourceError
      && error.code === "current_approval_missing"
      && error.details.approvals.length === 1,
    "multiple approvals from the same reviewer count only once, case-insensitively"
  );

  await assert.rejects(
    authorizeFixture(clone(eligible), approvalPolicy({
      requiredApprovals: 2,
      trustedReviewers: [{ login: "trusted-reviewer" }]
    })),
    (error) => error instanceof ReleaseSourceError && error.code === "trusted_reviewer_capacity",
    "required approvals cannot exceed the explicit trusted reviewer population"
  );

  const permissionLookupFailure = clone(eligible);
  permissionLookupFailure.reviewerPermissionErrors.push("trusted-reviewer");
  permissionLookupFailure.reviews["200"] = [review({
    id: 310,
    login: "trusted-reviewer",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(permissionLookupFailure, approvalPolicy()),
    (error) => error instanceof ReleaseSourceError && error.code === "reviewer_permission_unavailable",
    "a reviewer permission query failure blocks authorization"
  );

  const insufficientPermission = clone(eligible);
  configureReviewer(insufficientPermission, "trusted-reviewer", { permission: "read" });
  insufficientPermission.reviews["200"] = [review({
    id: 311,
    login: "trusted-reviewer",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(insufficientPermission, approvalPolicy()),
    (error) => error instanceof ReleaseSourceError && error.code === "trusted_reviewer_capacity",
    "an allowlisted reviewer without current write permission cannot satisfy the policy"
  );

  const botApproval = clone(eligible);
  configureReviewer(botApproval, "release-reviewer[bot]", { accountType: "Bot" });
  botApproval.reviews["200"] = [review({
    id: 312,
    login: "release-reviewer[bot]",
    accountType: "Bot",
    submittedAt: "2026-08-30T11:00:00Z"
  })];
  await assert.rejects(
    authorizeFixture(botApproval, approvalPolicy({ trustedReviewers: [{ login: "release-reviewer[bot]" }] })),
    (error) => error instanceof ReleaseSourceError && error.code === "trusted_reviewer_capacity",
    "an allowlisted bot still requires explicit allowBot authorization"
  );
  const trustedBotEvidence = (await authorizeFixture(botApproval, approvalPolicy({
    trustedReviewers: [{ login: "release-reviewer[bot]", allowBot: true }]
  }))).evidence;
  assert.equal(trustedBotEvidence.reviewedPullRequest.approvals.length, 1, "an explicitly allowed trusted bot can count");

  const newestRunFailed = clone(eligible);
  const failedRun = clone(newestRunFailed.workflowRuns.workflow_runs.find((run) => run.id === 9001));
  failedRun.id = 9002;
  failedRun.run_attempt = 1;
  failedRun.created_at = "2026-08-30T13:00:00Z";
  failedRun.conclusion = "failure";
  newestRunFailed.workflowRuns.workflow_runs.push(failedRun);
  newestRunFailed.jobs["9002"] = clone(newestRunFailed.jobs["9001"]);
  for (const job of newestRunFailed.jobs["9002"].jobs) job.run_attempt = 1;
  newestRunFailed.jobs["9002"].jobs.find((job) => job.name === "desktop-packaged-regression").conclusion = "failure";
  await assert.rejects(
    authorizeFixture(newestRunFailed),
    (error) => error instanceof ReleaseSourceError && error.code === "required_ci_not_successful",
    "a newer failed push run cannot be masked by an older success for the same SHA"
  );

  console.log("Release source authorization fixture tests passed");
});

test("release-state-resolver", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../fixtures/release-state/cases.json", import.meta.url), "utf8"));

  function release(id, tagName, state) {
    return {
      id,
      tag_name: tagName,
      draft: state === "draft",
      prerelease: false,
      target_commitish: fixture.expectedSha,
      html_url: `https://github.test/releases/${id}`
    };
  }

  function filler(page, index) {
    const id = page * 100_000 + index + 1;
    return release(id, `v0.${page}.${index}`, "published");
  }

  function response(payload, { status = 200, link = "", invalidJson = false } = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => name.toLowerCase() === "link" ? link : "" },
      async json() {
        if (invalidJson) throw new SyntaxError("fixture invalid JSON");
        return payload;
      },
      async text() {
        return typeof payload === "string" ? payload : JSON.stringify(payload);
      }
    };
  }

  function scenarioFetch(scenario, phaseState = undefined) {
    const requests = [];
    const fetchImpl = async (url) => {
      const parsed = new URL(url);
      requests.push(`${parsed.pathname}${parsed.search}`);
      if (parsed.pathname.endsWith(`/git/ref/tags/${fixture.tag}`)) {
        return response({
          ref: `refs/tags/${fixture.tag}`,
          object: { type: "tag", sha: fixture.annotatedTagSha }
        });
      }
      if (parsed.pathname.endsWith(`/git/tags/${fixture.annotatedTagSha}`)) {
        return response({ object: { type: "commit", sha: fixture.expectedSha } });
      }
      if (parsed.pathname === `/repos/${fixture.repository}`) {
        return response({ id: fixture.repositoryId, full_name: fixture.repository });
      }
      if (!parsed.pathname.endsWith("/releases")) return response("unexpected fixture route", { status: 404 });

      const page = Number(parsed.searchParams.get("page"));
      if (scenario.errorPage === page) return response("fixture API outage", { status: 503 });
      if (scenario.malformedPage === page) return response({ releases: [] });

      if (scenario.matches) {
        const matches = scenario.matches.map((state, index) => release(700 + index, fixture.tag, state));
        return response(matches);
      }
      if (phaseState) {
        return response(phaseState === "none" ? [] : [release(800, fixture.tag, phaseState)]);
      }
      if (scenario.pagination === "empty-probe") {
        if (page > scenario.fullPages) return response([]);
        return response(Array.from({ length: 100 }, (_, index) => filler(page, index)));
      }

      if (page > scenario.pages) return response([]);
      const isLastPage = page === scenario.pages;
      const items = Array.from({ length: isLastPage ? 1 : 100 }, (_, index) => filler(page, index));
      if (page === scenario.targetPage) items[0] = release(900, fixture.tag, scenario.targetState);
      const linkedReleasesPath = scenario.linkRepositoryId
        ? `/repositories/${scenario.linkRepositoryId}/releases`
        : `/repos/${fixture.repository}/releases`;
      const link = !isLastPage
        ? `<https://api.github.test${linkedReleasesPath}?per_page=100&page=${page + 1}>; rel="next"`
        : "";
      return response(items, { link });
    };
    return { fetchImpl, requests };
  }

  async function resolveScenario(scenario, phaseState = undefined) {
    const mock = scenarioFetch(scenario, phaseState);
    const evidence = await resolveGitHubRelease({
      client: createReleaseStateClient({
        token: "fixture-token",
        apiUrl: "https://api.github.test",
        fetchImpl: mock.fetchImpl
      }),
      repository: fixture.repository,
      tag: fixture.tag,
      expectedSha: fixture.expectedSha
    });
    return { evidence, requests: mock.requests };
  }

  for (const scenario of fixture.scenarios) {
    if (scenario.phases) {
      const actions = [];
      for (const phase of scenario.phases) actions.push((await resolveScenario(scenario, phase)).evidence.action);
      assert.deepEqual(actions, scenario.expectedActions, `${scenario.name} safely re-resolves a duplicate-create race`);
      continue;
    }
    if (scenario.expectedError) {
      await assert.rejects(
        resolveScenario(scenario),
        (error) => error instanceof ReleaseStateError && error.code === scenario.expectedError,
        `${scenario.name} fails closed with ${scenario.expectedError}`
      );
      continue;
    }
    const { evidence, requests } = await resolveScenario(scenario);
    assert.equal(evidence.state, scenario.expectedState, `${scenario.name} resolves exact state`);
    assert.equal(evidence.remoteTagSha, fixture.expectedSha, `${scenario.name} stays bound to the authorized tag SHA`);
    if (scenario.pages) {
      assert.equal(evidence.pagesRead, scenario.pages, `${scenario.name} reads every advertised page`);
      assert.ok(requests.some((request) => request.includes(`page=${scenario.targetPage}`)), `${scenario.name} reaches the target page`);
    }
    if (scenario.pagination === "empty-probe") {
      assert.equal(evidence.pagesRead, scenario.fullPages + 1, `${scenario.name} terminates on the explicit empty page`);
    }
    assert.ok(["push", "workflow_dispatch"].includes(scenario.event), `${scenario.name} represents a supported release trigger`);
  }

  const movedTag = fixture.scenarios[0];
  const moved = scenarioFetch(movedTag);
  const movedClient = createReleaseStateClient({
    token: "fixture-token",
    apiUrl: "https://api.github.test",
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/git/tags/${fixture.annotatedTagSha}`)) {
        return response({ object: { type: "commit", sha: "cccccccccccccccccccccccccccccccccccccccc" } });
      }
      return moved.fetchImpl(url);
    }
  });
  await assert.rejects(
    resolveGitHubRelease({
      client: movedClient,
      repository: fixture.repository,
      tag: fixture.tag,
      expectedSha: fixture.expectedSha
    }),
    (error) => error instanceof ReleaseStateError && error.code === "tag_sha_mismatch",
    "a moved tag cannot reuse a release resolved for the authorized SHA"
  );

  const wrongCanonicalRepository = {
    ...fixture.scenarios.find((scenario) => scenario.linkRepositoryId),
    linkRepositoryId: fixture.repositoryId + 1
  };
  await assert.rejects(
    resolveScenario(wrongCanonicalRepository),
    (error) => error instanceof ReleaseStateError && error.code === "github_api_link",
    "a canonical numeric pagination path for another repository fails closed"
  );

  console.log(`Release state resolver fixture tests passed (${fixture.scenarios.length} scenarios)`);
});

test("release-powershell-syntax", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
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

  if (true) {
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


});

test("release-state-store", async () => {
  const root = mkdtempSync(join(tmpdir(), 'lcg-release-state-'));
  const path = join(root, 'v6.8.3.json');
  const old = { sourceSha: 'a'.repeat(40), releaseSha: 'b'.repeat(40), pr: 249 };
  const next = { ...old, tagPushStarted: true };
  const fail = code => Object.assign(new Error('injected filesystem failure'), { code });
  try {
    saveReleaseState(path, old);
    let writes = 0, renames = 0;
    const delays = [], reports = [];
    saveReleaseState(path, next, {
      platform: 'win32',
      write: (...args) => { writes++; writeFileSync(...args); },
      rename: (...args) => {
        renames++;
        if (renames < 3) {
          assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), old);
          throw fail(renames === 1 ? 'EPERM' : 'EBUSY');
        }
        renameSync(...args);
      }, sleep: ms => delays.push(ms), report: message => reports.push(message)
    });
    assert.equal(writes, 1, 'retries only replace the same complete temporary file');
    assert.equal(renames, 3);
    assert.deepEqual(delays, [25, 50]);
    assert.equal(reports.length, 2);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), next);

    for (const [platform, code, attempts] of [['win32', 'EPERM', 6], ['win32', 'EBUSY', 6], ['win32', 'EACCES', 1], ['win32', 'ENOSPC', 1], ['linux', 'EPERM', 1]]) {
      renames = 0;
      assert.throws(() => saveReleaseState(path, old, {
        platform, rename: () => { renames++; throw fail(code); }, sleep() {}, report() {}
      }), error => error.code === code && error.cause.code === code && error.message.includes('preserved'));
      assert.equal(renames, attempts);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), next, 'failed replacement preserves authoritative state');
      assert.deepEqual(JSON.parse(readFileSync(`${path}.tmp`, 'utf8')), old, 'temporary evidence remains available');
    }
    assert.throws(() => saveReleaseState(path, old, {
      write: () => { throw fail('ENOSPC'); }, rename: () => assert.fail('must not rename after failed write')
    }), { code: 'ENOSPC' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), next);
    // A resumed writer uses the authoritative old state and overwrites stale tmp;
    // it never promotes tmp identity or treats local flags as remote authorization.
    saveReleaseState(path, next);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), next);
    console.log('Release state atomic replacement tests passed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("release-cli", async () => {
  const sha = 'a'.repeat(40);
  const state = () => ({ repository: 'owner/repo', tag: 'v1.2.3', packageVersion: '1.2.3', sourceSha: sha, branch: 'release/1.2.3' });
  const run = workflow => ({ id: workflow === 'ci.yml' ? 10 : 20, head_sha: sha, head_branch: workflow === 'ci.yml' ? 'main' : 'v1.2.3', event: 'push', path: `.github/workflows/${workflow}`, status: 'completed', conclusion: 'success', run_attempt: 1, html_url: 'https://example.test/run' });
  const jobs = () => policy.requiredChecks.map(name => ({ name, head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success' }));
  const release = () => ({ id: 30, tag_name: 'v1.2.3', draft: false, prerelease: false, html_url: 'https://example.test/release', assets: ['Lyrics.Card.Generator.Setup.1.2.3.exe', 'SHA256SUMS', 'lyrics-card-generator-1.2.3.spdx.json', 'latest.yml'].map(name => ({ name, state: 'uploaded', size: 100, digest: `sha256:${sha}${'b'.repeat(24)}` })) });
  function host({ failedCi = false, movedPr = false, conflictingTag = false, pending = false } = {}) {
    const commands = [];
    let merged = false;
    let pushed = false;
    let checks = 0;
    const pr = () => ({ number: 1, state: 'open', head: { sha: movedPr ? 'b'.repeat(40) : sha, ref: state().branch, repo: { full_name: 'owner/repo' } }, base: { ref: 'main' }, merged_at: merged ? 'today' : null, merge_commit_sha: merged ? sha : null });
    return {
      commands, save() {}, report() {},
      command(exe, args) {
        commands.push([exe, ...args]);
        if (args[0] === 'merge' || args[1] === 'merge') merged = true;
        if (args[0] === 'ls-remote') return conflictingTag ? `${'b'.repeat(40)} refs/tags/v1.2.3` : pushed ? `${sha} refs/tags/v1.2.3^{}` : '';
        if (args[0] === 'push' && args[2]?.startsWith('refs/tags/')) pushed = true;
        return '';
      },
      json() { checks++; return policy.requiredChecks.map(name => ({ name, bucket: pending && checks === 1 ? 'pending' : 'pass' })); },
      async api(path) {
        if (path.includes('/pulls?')) return [pr()];
        if (path.endsWith('/pulls/1')) return pr();
        if (path.includes('/ci.yml/')) { checks++; return { workflow_runs: [{ ...run('ci.yml'), event: path.includes('event=pull_request') ? 'pull_request' : 'push', pull_requests: [{ number: 1 }], status: pending && checks === 1 ? 'in_progress' : 'completed', conclusion: failedCi ? 'failure' : 'success' }] }; }
        if (path.includes('/attempts/1/jobs')) return { jobs: jobs() };
        if (path.includes('/release.yml/')) return { workflow_runs: [run('release.yml')] };
        if (path.endsWith('/releases/30')) return release();
        throw Error(`Unexpected API: ${path}`);
      },
      async wait(label, probe) { for (let i = 0; i < 3; i++) { const result = await probe(); if (result) return result; } throw Error(`timeout: ${label}`); },
      async authorize() { return { authorized: true }; },
      async resolve() { return { state: 'published', release: { id: 30 } }; }
    };
  }
  assert.equal(parseArgs(['--version', '1.2.3']).mode, 'check');
  for (const version of ['../bad', 'v1.2.3', '1.2.3;echo', '1.2.3-rc.x']) assert.throws(() => parseArgs(['--version', version]));
  assert.throws(() => assertRun(run('ci.yml'), 'b'.repeat(40), 'ci.yml'));
  assert.throws(() => assertRun({ ...run('ci.yml'), event: 'pull_request' }, sha, 'ci.yml', 'push'));
  assert.throws(() => assertAssets({ ...release(), assets: release().assets.slice(1) }, '1.2.3'));
  assert.throws(() => assertAssets({ ...release(), draft: true }, '1.2.3'));
  const h = host({ pending: true });
  const s = state();
  await publishRelease(h, s);
  assert.equal(s.status, 'complete');
  assert.equal(s.releaseId, 30);
  assert.equal(h.commands.filter(c => c.includes('--squash')).length, 1);
  assert.equal(h.commands.filter(c => c[1] === 'push').length, 1);
  await publishRelease(h, s);
  assert.equal(h.commands.filter(c => c.includes('--squash')).length, 1, 'resume must not merge again');
  assert.equal(h.commands.filter(c => c[1] === 'push').length, 1, 'resume must not push tag again');
  // Reproduce the v6.8.2 interruption: tag push succeeded, next state save failed.
  // Resume starts with the last durable snapshot and must inspect remote facts.
  const interruptedHost = host();
  let durable = state();
  interruptedHost.save = value => {
    if (value.sourceEvidence) throw Object.assign(new Error('injected state replacement failure'), { code: 'EPERM' });
    durable = structuredClone(value);
  };
  await assert.rejects(publishRelease(interruptedHost, state()), { code: 'EPERM' });
  assert.equal(durable.sourceEvidence, undefined);
  const mutationsBeforeResume = interruptedHost.commands.filter(c => c.includes('--squash') || c[1] === 'push').length;
  interruptedHost.save = value => { durable = structuredClone(value); };
  await publishRelease(interruptedHost, durable);
  assert.equal(durable.status, 'complete');
  assert.equal(interruptedHost.commands.filter(c => c.includes('--squash') || c[1] === 'push').length, mutationsBeforeResume, 'state-save recovery must not repeat remote mutations');
  for (const options of [{ failedCi: true }, { movedPr: true }, { conflictingTag: true }]) {
    const failing = host(options);
    const saved = state();
    if (options.movedPr) saved.pr = 1;
    await assert.rejects(publishRelease(failing, saved));
    assert.equal(failing.commands.some(c => c[1] === 'push' && c.some(a => a.startsWith('refs/tags/'))), false);
  }
  const missing = host();
  const originalApi = missing.api;
  missing.api = path => path.includes('/release.yml/') ? { workflow_runs: [] } : originalApi(path);
  await assert.rejects(publishRelease(missing, state()), /timeout/);
  assert.equal(missing.commands.some(c => c.includes('workflow')), false, 'missing run must not trigger duplicate dispatch');
  // New PR creation, followed by interruption immediately after the remote
  // mutation: retry must discover the PR instead of creating another one.
  const interrupted = host();
  const apiBefore = interrupted.api;
  const commandBefore = interrupted.command;
  let created = false;
  let crash = true;
  interrupted.api = path => path.includes('/pulls?') && !created ? [] : apiBefore(path);
  interrupted.command = (exe, argv) => {
    const result = commandBefore(exe, argv);
    if (exe === 'gh' && argv[0] === 'pr' && argv[1] === 'create') {
      created = true;
      if (crash) { crash = false; throw Error('simulated disconnection after PR creation'); }
    }
    return result;
  };
  const recovery = state();
  await assert.rejects(publishRelease(interrupted, recovery), /simulated disconnection/);
  await publishRelease(interrupted, recovery);
  assert.equal(interrupted.commands.filter(c => c[0] === 'gh' && c[2] === 'create').length, 1);
  assert.equal(recovery.status, 'complete');
  const badDigest = release();
  const replacement=host();const replacementApi=replacement.api;let branchUpdated=false;
  const replacementCommand=replacement.command;
  replacement.command=(exe,argv)=>{if(exe==='git' && argv[0]==='push' && argv.some(arg=>arg.startsWith('HEAD:')))branchUpdated=true;return replacementCommand(exe,argv);};
  replacement.api=async path=>{const value=await replacementApi(path);if(path.includes('/pulls?') && !branchUpdated)return value.map(pr=>({...pr,head:{...pr.head,sha:'b'.repeat(40)}}));return value;};
  await publishRelease(replacement,state());
  assert.equal(replacement.commands.some(command=>command.includes('create')),false,'replacement candidate reuses the existing branch PR');

  // Reproduce delayed PR-head propagation after updating the existing release PR.
  function delayedPushHost() {
    const delayed = host();
    const original = delayed.api;
    const command = delayed.command;
    let pushed = false;
    let reads = 0;
    delayed.command = (exe, argv) => {
      if (exe === 'git' && argv[0] === 'push' && argv.some(arg => arg.startsWith('HEAD:'))) pushed = true;
      return command(exe, argv);
    };
    delayed.api = async path => {
      const value = await original(path);
      if (path.includes('/pulls?')) return value.map(pr => ({ ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } }));
      if (path.endsWith('/pulls/1') && pushed && ++reads <= 2) return { ...value, head: { ...value.head, sha: 'b'.repeat(40) } };
      return value;
    };
    return delayed;
  }
  const delayed = delayedPushHost();
  const delayedState = state();
  await publishRelease(delayed, delayedState);
  assert.equal(delayedState.status, 'complete');
  assert.equal(delayedState.prHeadSync, null);
  assert.equal(delayed.commands.filter(c => c.some(arg => arg.startsWith('HEAD:'))).length, 1);
  assert.equal(delayed.commands.filter(c => c.includes('--squash')).length, 1);

  // Persisted pending synchronization survives interruption without another push/create.
  const resumePush = delayedPushHost();
  let pendingSnapshot;
  resumePush.save = value => { pendingSnapshot = structuredClone(value); };
  const normalWait = resumePush.wait;
  resumePush.wait = async (label, probe) => {
    assert.equal(label, 'PR head synchronization');
    assert.equal(await probe(), false);
    throw Error('interrupted during head synchronization');
  };
  await assert.rejects(publishRelease(resumePush, state()), /interrupted during head/);
  assert.equal(pendingSnapshot.prHeadSync.previousHead, 'b'.repeat(40));
  resumePush.wait = normalWait;
  await publishRelease(resumePush, pendingSnapshot);
  assert.equal(pendingSnapshot.status, 'complete');
  assert.equal(resumePush.commands.filter(c => c.some(arg => arg.startsWith('HEAD:'))).length, 1);
  assert.equal(resumePush.commands.filter(c => c.includes('--squash')).length, 1);
  assert.equal(resumePush.commands.some(c => c.includes('create')), false);

  const syncState = { ...state(), pr: 1, prHeadSync: { sourceSha: sha, previousHead: 'b'.repeat(40) } };
  // PrepareCandidate records a pending push but performs no mutation. Authorized
  // publication pushes once and recovers if the state save after push fails.
  function candidateHost() {
    const candidate = host();
    const api = candidate.api;
    const command = candidate.command;
    let pushed = false;
    candidate.command = (exe, args) => {
      if (exe === 'git' && args[0] === 'push' && args.some(arg => arg.startsWith('HEAD:'))) pushed = true;
      return command(exe, args);
    };
    candidate.api = async endpoint => {
      const value = await api(endpoint);
      if (endpoint.endsWith('/pulls/1') && !pushed) return { ...value, head: { ...value.head, sha: 'b'.repeat(40) } };
      return value;
    };
    return candidate;
  }
  const preparedState = { ...state(), pr: 1, candidatePush: { sourceSha: sha, previousHead: 'b'.repeat(40) } };
  const preparedHost = candidateHost();
  let candidateSnapshot = structuredClone(preparedState);
  preparedHost.save = value => {
    if (value.candidatePush === null) throw Error('candidate state-save interruption');
    candidateSnapshot = structuredClone(value);
  };
  await assert.rejects(publishRelease(preparedHost, structuredClone(preparedState)), /candidate state-save interruption/);
  assert.deepEqual(candidateSnapshot, preparedState);
  preparedHost.save = value => { candidateSnapshot = structuredClone(value); };
  await publishRelease(preparedHost, candidateSnapshot);
  assert.equal(candidateSnapshot.status, 'complete');
  assert.equal(preparedHost.commands.filter(command => command.some(arg => arg.startsWith('HEAD:'))).length, 1);
  assert.equal(preparedHost.commands.some(command => command.includes('create')), false);
  for (const patch of [{ head: { sha: 'c'.repeat(40), ref: state().branch, repo: { full_name: 'owner/repo' } } }, { state: 'closed' }, { draft: true }, { merged_at: 'today' }, { number: 2 }]) {
    const changed = candidateHost();
    const originalApi = changed.api;
    changed.api = async endpoint => ({ ...await originalApi(endpoint), ...patch });
    await assert.rejects(publishRelease(changed, structuredClone(preparedState)), /Prepared candidate PR changed/);
    assert.equal(changed.commands.length, 0);
  }
  const pendingPr = { number: 1, state: 'open', draft: false, head: { sha: 'b'.repeat(40), ref: state().branch, repo: { full_name: 'owner/repo' } }, base: { ref: 'main' } };
  for (const patch of [
    { head: { ...pendingPr.head, sha: 'c'.repeat(40) } },
    { head: { ...pendingPr.head, repo: { full_name: 'other/repo' } } },
    { head: { ...pendingPr.head, ref: 'other-branch' } },
    { base: { ref: 'other' } }, { state: 'closed' }, { draft: true }, { merged_at: 'today' }, { number: 2 }
  ]) {
    const changed = host();
    changed.api = async () => ({ ...pendingPr, ...patch });
    await assert.rejects(publishRelease(changed, structuredClone(syncState)), /changed/);
    assert.equal(changed.commands.length, 0, 'concurrent changes cannot trigger push/merge/tag');
  }
  let syncClock = 0;
  const syncProgress = [];
  const timeoutHost = host();
  Object.assign(timeoutHost, { now: () => syncClock, observe: value => syncProgress.push(value), api: async () => pendingPr });
  timeoutHost.wait = async (_label, probe) => {
    assert.equal(await probe(), false);
    syncClock = 119999;
    assert.equal(await probe(), false);
    syncClock = 120000;
    return probe();
  };
  await assert.rejects(synchronizePushedPr(timeoutHost, syncState), /within 2 minutes/);
  assert.ok(syncProgress.every(line => line.includes('pre-push head') && line.includes(sha)));
  for (const message of ['authentication 401', 'permission 403', 'network EOF']) {
    const broken = host(); broken.api = async () => { throw Error(message); };
    await assert.rejects(synchronizePushedPr(broken, syncState), new RegExp(message));
  }
  const malformedSync = host(); malformedSync.api = async () => null;
  await assert.rejects(synchronizePushedPr(malformedSync, syncState), /Invalid GitHub PR response/);
  for (const pending of [null, {sourceSha:'c'.repeat(40),previousHead:'b'.repeat(40)}, {sourceSha:sha,previousHead:sha}, {sourceSha:sha,previousHead:'invalid'}]) {
    await assert.rejects(synchronizePushedPr(host(), {...syncState,prHeadSync:pending}), /Invalid pending/);
  }
  console.log('Release CLI: delayed pushed head, bounded synchronization, concurrent changes, interruption/resume and API-error propagation passed.');
  badDigest.assets[0].digest = null;
  assert.throws(() => assertAssets(badDigest, '1.2.3'));
  console.log('Release CLI: success, pending, resume, exact SHA, failed CI, changed PR, conflicting tag and missing-run checks passed.');

  const identity = run('ci.yml');
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'neutral']) {
    const invalid = jobs(); invalid[0].conclusion = conclusion;
    assert.throws(() => inspectJobs(invalid, identity, sha, policy.requiredChecks));
  }
  for (const patch of [{head_sha:'b'.repeat(40)}, {run_attempt:2}]) {
    const invalid=jobs(); Object.assign(invalid[0],patch);
    assert.throws(() => inspectJobs(invalid,identity,sha,policy.requiredChecks), /SHA\/attempt/);
  }
  assert.throws(() => inspectJobs(jobs().slice(1),identity,sha,policy.requiredChecks), /Missing/);
  assert.throws(() => inspectJobs([...jobs(),jobs()[0]],identity,sha,policy.requiredChecks), /Ambiguous/);
  assert.throws(() => inspectJobs([{name:'desktop',status:'completed',conclusion:'failure',steps:[{name:'Native clipboard',conclusion:'failure'}]}],identity,sha), /Native clipboard/);
  let fakeTime=0;
  const registrationHost=host();
  registrationHost.now=()=>fakeTime;
  const registrationApi=registrationHost.api;
  let registrationCalls=0;
  registrationHost.api=path=>path.includes('/ci.yml/') && registrationCalls++ === 0 ? {workflow_runs:[]} : registrationApi(path);
  const registeredState={...state(),pr:1};
  assert.equal(await probeCi(registrationHost,registeredState,'pull_request',{started:0}),false);
  assert.equal((await probeCi(registrationHost,registeredState,'pull_request',{started:0})).id,10);
  registrationHost.api=path=>path.includes('/ci.yml/') ? {workflow_runs:[]} : registrationApi(path);
  fakeTime=600000;
  await assert.rejects(probeCi(registrationHost,registeredState,'pull_request',{started:0}),/not registered/);
  for (const message of ['authentication 401','permission 403','network timeout','Invalid GitHub workflow runs response']) {
    registrationHost.api=async path=>{ if(path.includes('/ci.yml/')) throw Error(message); return registrationApi(path); };
    await assert.rejects(probeCi(registrationHost,registeredState,'pull_request',{started:fakeTime}),new RegExp(message));
  }
  registrationHost.api=path=>path.includes('/ci.yml/') ? {} : registrationApi(path);
  await assert.rejects(probeCi(registrationHost,registeredState,'pull_request',{started:fakeTime}),/Invalid GitHub/);
  registrationHost.api=path=>path.includes('/ci.yml/') ? {workflow_runs:[{}]} : registrationApi(path);
  await assert.rejects(probeCi(registrationHost,registeredState,'pull_request',{started:fakeTime}),/Invalid GitHub workflow run record/);
  const oldHead=host(); const oldHeadApi=oldHead.api;
  oldHead.api=async path=>path.includes('/ci.yml/') ? {workflow_runs:[{...identity,head_sha:'b'.repeat(40),event:'pull_request',pull_requests:[{number:1}]}]} : oldHeadApi(path);
  assert.equal(await probeCi(oldHead,registeredState,'pull_request',{started:Date.now()}),false,'old head never authorizes');
  const latestFailure=host(); const latestApi=latestFailure.api;
  latestFailure.api=async path=>path.includes('/ci.yml/') ? {workflow_runs:[{...identity,id:11,event:'pull_request',pull_requests:[{number:1}],conclusion:'failure'}, {...identity,event:'pull_request',pull_requests:[{number:1}]}]} : latestApi(path);
  await assert.rejects(probeCi(latestFailure,registeredState,'pull_request',{started:Date.now()}),/Workflow failed/,'older success never masks the newest failure');
  registrationHost.api=async path=>path.includes('/attempts/') ? {jobs:[]} : path.includes('/ci.yml/') ? {workflow_runs:[{...identity,status:'in_progress',event:'pull_request',pull_requests:[{number:1}]}]} : registrationApi(path);
  await assert.rejects(probeCi(registrationHost,registeredState,'pull_request',{started:0}),/not registered/);
  // Docs-only PR CI may skip heavy Playwright/Windows checks via scope, while main push CI must still run all required checks.
  const docsOnlyPrJobs = [
    { name: 'scope', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success' },
    { name: 'verify', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success' },
    { name: 'render-boundary-regression', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'skipped' },
    { name: 'desktop-build', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'skipped' },
    { name: 'desktop-packaged-regression', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'skipped' }
  ];
  const docsOnlyHost = host();
  docsOnlyHost.api = async path => path.includes('/attempts/') ? { jobs: docsOnlyPrJobs } : path.includes('/ci.yml/') ? { workflow_runs: [{ ...identity, event: 'pull_request', pull_requests: [{ number: 1 }] }] } : registrationApi(path);
  assert.equal((await probeCi(docsOnlyHost, registeredState, 'pull_request', { started: 0 })).id, 10);
  const docsOnlyPushHost = host();
  docsOnlyPushHost.api = async path => path.includes('/attempts/') ? { jobs: docsOnlyPrJobs } : path.includes('/ci.yml/') ? { workflow_runs: [{ ...identity, event: 'push' }] } : registrationApi(path);
  await assert.rejects(probeCi(docsOnlyPushHost, { ...state(), releaseSha: sha }, 'push', { started: 0 }), /Workflow failed/);
  const partialSkipHost = host();
  partialSkipHost.api = async path => path.includes('/attempts/') ? { jobs: docsOnlyPrJobs.filter(job => job.name !== 'scope') } : path.includes('/ci.yml/') ? { workflow_runs: [{ ...identity, event: 'pull_request', pull_requests: [{ number: 1 }] }] } : registrationApi(path);
  await assert.rejects(probeCi(partialSkipHost, registeredState, 'pull_request', { started: 0 }), /Workflow failed/);
  const oldState={schema:1}; const progress=[];
  fakeTime=0; let attempts=0;
  const waiter=createWaiter({state:oldState,save(){},report:value=>progress.push(value),now:()=>fakeTime,sleep:async ms=>{fakeTime+=ms;},timeoutMinutes:2});
  await waiter.wait('registered',async()=>++attempts===2);
  assert.equal(oldState.phaseHistory[0].elapsedMs,2000);
  assert.equal(oldState.phaseHistory[0].outcome,'success');
  await assert.rejects(waiter.wait('missing',async()=>false),/Timed out/);
  assert.equal(oldState.phaseHistory[1].outcome,'failed');
  assert.ok(progress.some(line=>line.includes('total=120s')));
  assert.deepEqual([0,14999,15000,59999,60000,179999,180000].map(releasePollDelay),[2000,2000,5000,5000,15000,15000,30000]);
  const keepAlive=setTimeout(()=>{},100);
  try {
    await assert.rejects(createBoundedFetch((_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})),5)('https://example.test'),/timeout/i);
  } finally {clearTimeout(keepAlive);}
  console.log('Release CLI: delayed registration/deadline, API errors, malformed evidence, missing/skipped/failed checks, exact attempts and additive timing state passed.');

  // A transient read failure must not restart an otherwise healthy release.
  const noWait = { sleep: async () => {}, report: () => {} };
  for (const transient of [500, 502, 503, 504, 'network']) {
    let calls = 0;
    const fetchRead = createBoundedFetch(async () => {
      if (++calls === 1) {
        if (transient === 'network') throw new TypeError('fetch failed');
        return new Response('temporary gateway failure', { status: transient });
      }
      return new Response('{"ok":true}');
    }, 1000, noWait);
    assert.equal((await fetchRead('https://example.test')).status, 200);
    assert.equal(calls, 2);
  }
  for (const status of [401, 403, 404, 429, 501]) {
    let calls = 0;
    const fetchRead = createBoundedFetch(async () => { calls++; return new Response('', { status }); }, 1000, noWait);
    assert.equal((await fetchRead('https://example.test')).status, status);
    assert.equal(calls, 1, 'non-transient responses reach the caller immediately');
  }
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    let calls = 0;
    const fetchWrite = createBoundedFetch(async () => { calls++; return new Response('', { status: 503 }); }, 1000, noWait);
    assert.equal((await fetchWrite('https://example.test', { method })).status, 503);
    assert.equal(calls, 1, 'mutations are never retried');
  }
  let exhausted = 0;
  const unavailable = createBoundedFetch(async () => { exhausted++; return new Response('', { status: 503 }); }, 1000, noWait);
  assert.equal((await unavailable('https://example.test')).status, 503);
  assert.equal(exhausted, 3, 'transient reads have a finite attempt limit');
  let failedConnections = 0;
  await assert.rejects(createBoundedFetch(async () => { failedConnections++; throw new TypeError('fetch failed'); }, 1000, noWait)('https://example.test'), /fetch failed/);
  assert.equal(failedConnections, 3);
  const cancelled = new AbortController();
  let cancellationCalls = 0;
  await assert.rejects(createBoundedFetch(async () => { cancellationCalls++; return new Response('', { status: 503 }); }, 1000, {
    ...noWait, sleep: async () => cancelled.abort(new Error('cancelled during backoff'))
  })('https://example.test', { signal: cancelled.signal }), /cancelled during backoff/);
  assert.equal(cancellationCalls, 1);
  const malformed = createBoundedFetch(async () => new Response('invalid JSON'), 1000, noWait);
  await assert.rejects((await malformed('https://example.test')).json(), SyntaxError, 'malformed payloads are not retried as transport failures');
  console.log('Release reads: bounded gateway/connection recovery, cancellation, terminal errors and no mutation retries passed.');
});

test("release-candidate", async () => {
  const previous = { schema: 1, repository: 'owner/repo', branch: 'codex/fix', tag: 'v1.2.3', packageVersion: '1.2.3', sourceSha: 'a'.repeat(40), pr: 4, progress: { outcome: 'failed' }, phaseHistory: [{ stage: 'PR checks', outcome: 'failed' }] };
  const next = { schema: 1, repository: previous.repository, branch: previous.branch, tag: previous.tag, packageVersion: previous.packageVersion, sourceSha: 'b'.repeat(40) };
  const input = { previous, next, remoteTag: '', localTag: '', releases: [], pr: { number: 4, state: 'open', merged_at: null, base: { ref: 'main' }, head: { sha: previous.sourceSha, ref: previous.branch, repo: { full_name: previous.repository } } } };
  const result = validateCandidateTransition(input);
  assert.equal(result.pr, 4);assert.equal(result.supersedes, previous.sourceSha);assert.equal(result.sourceSha, next.sourceSha);
  assert.deepEqual(result.candidateHistory[0].phaseHistory, previous.phaseHistory);
  assert.equal(result.ciRunId, undefined, 'no old evidence can authorize the new candidate');
  for (const patch of [{ status: 'complete' }, { releaseSha: previous.sourceSha }, { tagPushStarted: true }, { releaseRunId: 4 }, { releaseId: 9 }, { sourceEvidence: {} }]) assert.throws(() => validateCandidateTransition({ ...input, previous: { ...previous, ...patch } }));
  for (const patch of [{ remoteTag: 'existing' }, { localTag: 'v1.2.3' }, { releases: [{ tag_name: previous.tag, draft: true }] }, { pr: { ...input.pr, merged_at: 'today' } }, { pr: { ...input.pr, head: { ...input.pr.head, sha: 'c'.repeat(40) } } }, { next: { ...next, sourceSha: previous.sourceSha } }, { next: { ...next, branch: 'other' } }]) assert.throws(() => validateCandidateTransition({ ...input, ...patch }));
  const calls=[];const host={ api: async p=>{calls.push(p);return p.includes('/pulls/')?input.pr:[];},command:(exe,args)=>{assert.equal(exe,'git');assert.ok(['ls-remote','tag'].includes(args[0]));return'';} };
  assert.equal((await prepareReleaseCandidate(host,previous,next)).sourceSha,next.sourceSha);
  await assert.rejects(prepareReleaseCandidate({...host,api:async()=>{throw Error('network');}},previous,next),/network/);
  const archived=[];archiveReleaseCandidate('/temporary/v1.2.3.json',previous,(file,text,options)=>archived.push({file,text,options}));assert.equal(archived[0].options.flag,'wx');assert.deepEqual(JSON.parse(archived[0].text),previous);
  assert.throws(()=>archiveReleaseCandidate('/temporary/v1.2.3.json',previous,()=>{throw Error('archive failure');}),/archive failure/);
  console.log('New candidate: explicit SHA transition, unchanged open PR, immutable old evidence, tag/draft/merge guards and read-only remote operations passed.');
});

test("release-main-runtime", async () => {
  const expected={repository:'owner/repo',sha:'a'.repeat(40),runId:12,attempt:2};
  const run={id:12,head_sha:expected.sha,repository:{full_name:expected.repository},head_branch:'main',event:'push',path:'.github/workflows/ci.yml',run_attempt:2,status:'completed',conclusion:'success'};
  const jobs=[...releaseSourcePolicy.requiredChecks,'desktop-build'].map(name=>({name,head_sha:expected.sha,run_attempt:2,status:'completed',conclusion:'success'}));
  const artifact={id:17,name:'desktop-runtime-12-1',workflow_run:{id:12,head_sha:expected.sha},expired:false,expires_at:'2099-01-01T00:00:00Z',size_in_bytes:10,digest:'sha256:'+'b'.repeat(64)};
  const input={run,jobs,expected,artifacts:[artifact]};
  assert.equal(selectMainRuntime(input).artifactId,17);
  for (const field of ['runId','attempt']) for (const value of [0,-1,NaN,1.5]) assert.throws(()=>selectMainRuntime({...input,expected:{...expected,[field]:value}}), /identity/);
  assert.equal(selectMainRuntime({...input,artifacts:[]}).available,false);
  assert.equal(selectMainRuntime({...input,artifacts:[{...artifact,expired:true}]}).reason,'authorized-main-runtime-expired');
  assert.equal(selectMainRuntime({...input,artifacts:[artifact,{...artifact,id:18,name:'desktop-runtime-12-2',expired:true}]}).available,false,'never select an old producer after the latest bundle expires');
  for(const patch of [{run:{...run,event:'pull_request'}},{run:{...run,run_attempt:3}},{run:{...run,head_sha:'c'.repeat(40)}},{run:{...run,conclusion:'failure'}},{jobs:jobs.slice(1)},{jobs:jobs.map(j=>j.name==='desktop-build'?{...j,conclusion:'failure'}:j)},{artifacts:[{...artifact,workflow_run:{...artifact.workflow_run,head_sha:'c'.repeat(40)}}]},{artifacts:[artifact,artifact]}])assert.throws(()=>selectMainRuntime({...input,...patch}));
  const identity={sha:expected.sha,runId:'12',buildAttempt:2,sourceTree:'c'.repeat(40),lockDigest:'d'.repeat(64),contractDigest:'e'.repeat(64),nodeVersion:'22.23.4',electronVersion:'42.11.16',builderVersion:'26.15.3'};
  const proof={...identity,buildAttempt:1,buildDigest:'f'.repeat(64),manifestDigest:'1'.repeat(64)};
  assertRuntimeProof(proof,identity,1);
  assertAttestedManifest(proof,proof,identity,proof.manifestDigest);
  assert.throws(()=>assertAttestedManifest({...proof,buildAttempt:2},proof,identity,proof.manifestDigest),/identity/);
  assert.throws(()=>assertAttestedManifest(proof,proof,identity,'0'.repeat(64)),/digest/);
  for(const field of ['sha','sourceTree','lockDigest','contractDigest','nodeVersion','electronVersion','builderVersion'])assert.throws(()=>assertRuntimeProof({...proof,[field]:'wrong'},identity,1));
  assert.throws(()=>assertRuntimeProof({...proof,buildAttempt:2},identity,1));
  const localBypass=spawnSync(process.execPath,['scripts/build-installer-from-runtime.mjs','--local-validation'],{env:{...process.env,CI:'true'},encoding:'utf8',windowsHide:true});
  assert.notEqual(localBypass.status,0);assert.match(localBypass.stderr,/Local fixture mode is not a Release authorization/);
  const temporary=await mkdtemp(path.join(os.tmpdir(),'lyrics-reuse-test-'));
  try{
   await mkdir(path.join(temporary,'release/win-unpacked/resources'),{recursive:true});
   const file=path.join(temporary,'release/win-unpacked/resources/app.asar');await writeFile(file,'tested application');
   const original={files:await runtimeFileManifest(path.join(temporary,'release'))};
   await verifyReusedFiles(original,temporary);
   await writeFile(file,'tampered application');await assert.rejects(verifyReusedFiles(original,temporary),/changed/);await writeFile(file,'tested application');
   await writeFile(path.join(temporary,'release/win-unpacked/unexpected'),'extra');await assert.rejects(verifyReusedFiles(original,temporary),/addition/);await rm(path.join(temporary,'release/win-unpacked/unexpected'));
   for(const name of ['app-update.yml','elevate.exe'])await writeFile(path.join(temporary,'release/win-unpacked/resources',name),'installer resource');
   await assert.rejects(verifyReusedFiles(original,temporary),/addition/);await verifyReusedFiles(original,temporary,true);
   await rm(file);await assert.rejects(verifyReusedFiles(original,temporary,true),/missing/);
  }finally{if(path.dirname(path.resolve(temporary))!==path.resolve(os.tmpdir())||!path.basename(temporary).startsWith('lyrics-reuse-test-'))throw Error('Unexpected fixture path');await rm(temporary,{recursive:true,force:true});}
  console.log('Main reuse: exact successful main/attempt/checks, immutable producer selection, content/toolchain identity and pre/post-NSIS resource integrity passed.');
});
