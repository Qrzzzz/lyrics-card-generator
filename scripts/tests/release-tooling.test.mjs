import test from "node:test";
import path from "node:path";
import assert from "node:assert/strict";
import { authorizeReleaseSource, ReleaseSourceError, releaseSourcePolicy } from "../verify-release-source.mjs";
import { createReleaseStateClient, ReleaseStateError, resolveGitHubRelease } from "../resolve-github-release.mjs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { selectMainRuntime, assertRuntimeProof, assertAttestedManifest, verifyReusedFiles } from "../release-main-runtime.mjs";
import { desktopContractDigest, packBundle, unpackBundle, runtimeFileManifest, validateBundleManifest } from "../desktop-test-bundle.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import { assertRun, assertAssets, publishRelease } from "../release-cli.mjs";
import { load } from "js-yaml";

test("Release requires the CI checks that produce and validate the runtime", () => {
  const workflow = load(readFileSync(releaseSourcePolicy.ciWorkflowPath, "utf8"));
  assert.equal(workflow.name, releaseSourcePolicy.ciWorkflowName);
  for (const name of ["verify", "desktop-build"]) {
    assert.ok(releaseSourcePolicy.requiredChecks.includes(name));
    assert.ok(Object.entries(workflow.jobs).some(([id, job]) => (job.name ?? id) === name));
  }
});

test("release-source-policy", async () => {
  const fixtureUrl = (name) => new URL(`../fixtures/release-source/${name}`, import.meta.url);
  const readFixture = (name) => JSON.parse(readFileSync(fixtureUrl(name), "utf8"));
  function applyScenario(base, scenario) {
    const fixture = structuredClone(base);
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
    return fixture;
  }

  function createFixtureClient(fixture) {
    const route = async (path) => {
      if (path.includes("/git/ref/tags/")) return fixture.tagRef;
      const annotatedTag = path.match(/\/git\/tags\/([0-9a-f]{40})$/);
      if (annotatedTag) return fixture.annotatedTags[annotatedTag[1]];
      if (path.includes("/branches/main")) return fixture.branch;
      if (path.includes("/compare/")) return fixture.comparison;
      if (/\/commits\/[0-9a-f]{40}\/pulls/.test(path)) return fixture.pullRequests;
      if (path.includes("/actions/workflows/ci.yml/runs?")) return fixture.workflowRuns;
      const jobs = path.match(/\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs/);
      if (jobs) return fixture.jobs[jobs[1]];
      throw new Error(`Unexpected fixture request: ${path}`);
    };
    return {
      get: route,
      async getAll(path, key = undefined) {
        const payload = await route(path);
        return key ? payload[key] : payload;
      }
    };
  }

  async function authorizeFixture(fixture) {
    const client = createFixtureClient(fixture);
    const evidence = await authorizeReleaseSource({
      client,
      repository: "Qrzzzz/lyrics-card-generator",
      tag: "v6.2.2",
      expectedSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      policy: releaseSourcePolicy
    });
    return { evidence };
  }

  const eligible = readFixture("eligible.json");
  const { evidence } = await authorizeFixture(eligible);
  assert.deepEqual(evidence.ci.checks.map(check => check.name), releaseSourcePolicy.requiredChecks);
  assert.equal(evidence.releaseSha, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(evidence.reviewedPullRequest.number, 200);
  assert.notEqual(
    evidence.releaseSha,
    evidence.reviewedPullRequest.headSha,
    "squash/rebase review evidence is associated with, not mistaken for, the final main commit"
  );
  assert.equal(evidence.ci.runId, 9001, "a successful rerun supersedes an earlier failed run for the same SHA");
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
    const fixture = structuredClone(eligible);
    fixture.jobs["9001"].jobs.find((job) => job.name === "desktop-build").conclusion = conclusion;
    await assert.rejects(
      authorizeFixture(fixture),
      (error) => error instanceof ReleaseSourceError && error.code === "required_ci_not_successful",
      `the desktop check cannot authorize a release when ${conclusion}`
    );
  }
  const movedTag = structuredClone(eligible);
  movedTag.annotatedTags["dddddddddddddddddddddddddddddddddddddddd"].object.sha = "ffffffffffffffffffffffffffffffffffffffff";
  await assert.rejects(
    authorizeFixture(movedTag),
    (error) => error instanceof ReleaseSourceError && error.code === "tag_sha_mismatch",
    "a moved annotated tag cannot reuse authorization for old bytes"
  );

  const newestRunFailed = structuredClone(eligible);
  const failedRun = structuredClone(newestRunFailed.workflowRuns.workflow_runs.find((run) => run.id === 9001));
  failedRun.id = 9002;
  failedRun.run_attempt = 1;
  failedRun.created_at = "2026-08-30T13:00:00Z";
  failedRun.conclusion = "failure";
  newestRunFailed.workflowRuns.workflow_runs.push(failedRun);
  newestRunFailed.jobs["9002"] = structuredClone(newestRunFailed.jobs["9001"]);
  for (const job of newestRunFailed.jobs["9002"].jobs) job.run_attempt = 1;
  newestRunFailed.jobs["9002"].jobs.find((job) => job.name === "desktop-build").conclusion = "failure";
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

  function response(payload, { status = 200, link = "" } = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => name.toLowerCase() === "link" ? link : "" },
      async json() {
        return payload;
      },
      async text() {
        return typeof payload === "string" ? payload : JSON.stringify(payload);
      }
    };
  }

  function scenarioFetch(scenario, phaseState = undefined) {
    const fetchImpl = async (url) => {
      const parsed = new URL(url);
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
    return { fetchImpl };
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
    return { evidence };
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
    const { evidence } = await resolveScenario(scenario);
    assert.equal(evidence.state, scenario.expectedState, `${scenario.name} resolves exact state`);
    assert.equal(evidence.remoteTagSha, fixture.expectedSha, `${scenario.name} stays bound to the authorized tag SHA`);
  }
});

test("release-cli", async () => {
  const sha = 'a'.repeat(40);
  const state = () => ({ repository: 'owner/repo', tag: 'v1.2.3', packageVersion: '1.2.3', sourceSha: sha, branch: 'release/1.2.3' });
  const run = workflow => ({ id: workflow === 'ci.yml' ? 10 : 20, head_sha: sha, head_branch: workflow === 'ci.yml' ? 'main' : 'v1.2.3', event: 'push', path: `.github/workflows/${workflow}`, status: 'completed', conclusion: 'success', run_attempt: 1, html_url: 'https://example.test/run' });
  const jobs = () => releaseSourcePolicy.requiredChecks.map(name => ({ name, head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success' }));
  const release = () => ({ id: 30, tag_name: 'v1.2.3', draft: false, prerelease: false, html_url: 'https://example.test/release', assets: ['Lyrics.Card.Generator.Setup.1.2.3.exe', 'SHA256SUMS', 'lyrics-card-generator-1.2.3.spdx.json', 'latest.yml'].map(name => ({ name, state: 'uploaded', size: 100, digest: `sha256:${sha}${'b'.repeat(24)}` })) });
  function host({ failedCi = false, movedPr = false, conflictingTag = false, pending = false, skippedDesktop = false } = {}) {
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
      async api(path) {
        if (path.includes('/pulls?')) return [pr()];
        if (path.endsWith('/pulls/1')) return pr();
        if (path.includes('/ci.yml/')) { checks++; return { workflow_runs: [{ ...run('ci.yml'), event: path.includes('event=pull_request') ? 'pull_request' : 'push', pull_requests: [{ number: 1 }], status: pending && checks === 1 ? 'in_progress' : 'completed', conclusion: failedCi ? 'failure' : 'success' }] }; }
        if (path.includes('/attempts/1/jobs')) {
          const checks = jobs();
          if (skippedDesktop) checks.find(job => job.name === 'desktop-build').conclusion = 'skipped';
          return { jobs: checks };
        }
        if (path.includes('/release.yml/')) return { workflow_runs: [run('release.yml')] };
        if (path.endsWith('/releases/30')) return release();
        throw Error(`Unexpected API: ${path}`);
      },
      async wait(label, probe) { for (let i = 0; i < 3; i++) { const result = await probe(); if (result) return result; } throw Error(`timeout: ${label}`); },
      async authorize() { return { authorized: true }; },
      async resolve() { return { state: 'published', release: { id: 30 } }; }
    };
  }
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
  for (const options of [{ failedCi: true }, { skippedDesktop: true }, { movedPr: true }, { conflictingTag: true }]) {
    const failing = host(options);
    const saved = state();
    if (options.movedPr) saved.pr = 1;
    await assert.rejects(publishRelease(failing, saved));
    if (options.skippedDesktop) assert.ok(!failing.commands.some(c => c.includes("--squash")));
    assert.equal(failing.commands.some(c => c[1] === 'push' && c.some(a => a.startsWith('refs/tags/'))), false);
  }
  const missing = host();
  const originalApi = missing.api;
  missing.api = path => path.includes('/release.yml/') ? { workflow_runs: [] } : originalApi(path);
  await assert.rejects(publishRelease(missing, state()), /timeout/);
  assert.equal(missing.commands.some(c => c.includes('workflow')), false, 'missing run must not trigger duplicate dispatch');
});

test("release-main-runtime", async () => {
  const expected={repository:'owner/repo',sha:'a'.repeat(40),runId:12,attempt:2};
  const run={id:12,head_sha:expected.sha,repository:{full_name:expected.repository},head_branch:'main',event:'push',path:'.github/workflows/ci.yml',run_attempt:2,status:'completed',conclusion:'success'};
  const jobs=releaseSourcePolicy.requiredChecks.map(name=>({name,head_sha:expected.sha,run_attempt:2,status:'completed',conclusion:'success'}));
  const artifact={id:17,name:'desktop-runtime-12-1',workflow_run:{id:12,head_sha:expected.sha},expired:false,expires_at:'2099-01-01T00:00:00Z',size_in_bytes:10,digest:'sha256:'+'b'.repeat(64)};
  const input={run,jobs,expected,artifacts:[artifact]};
  assert.equal(selectMainRuntime(input).artifactId,17);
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

test("Release restores the tested desktop bytes and rejects wrong sources or unsafe paths", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "lyrics-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const executable = "win-unpacked/Lyrics Card Generator.exe";
  const resource = "win-unpacked/resources/app.asar";
  await mkdir(path.dirname(path.join(source, resource)), { recursive: true });
  await writeFile(path.join(source, executable), "fixture executable");
  await writeFile(path.join(source, resource), "fixture app");
  const identity = {
    schema: 1, repository: "owner/repo", sha: "a".repeat(40), sourceTree: "b".repeat(40),
    runId: "12", buildAttempt: 1, platform: "win32", arch: "x64",
    lockDigest: "c".repeat(64), contractDigest: await desktopContractDigest(),
    nodeVersion: process.versions.node, electronVersion: "42.0.0", builderVersion: "26.0.0",
    configuration: "fixture"
  };
  const file = path.join(root, "runtime.lcg.gz");
  const proof = await packBundle({ root: source, file, identity });
  const destination = path.join(root, "restored");
  const input = { file, destination, identity, expectedDigest: proof.buildDigest };
  await assert.rejects(unpackBundle({ ...input, expectedDigest: "0".repeat(64) }), /digest mismatch/);
  await assert.rejects(unpackBundle({ ...input, identity: { ...identity, sha: "d".repeat(40) } }), /identity mismatch/);
  const restored = await unpackBundle(input);
  assert.equal(restored.manifestDigest, proof.manifestDigest);
  assert.equal(await readFile(path.join(destination, resource), "utf8"), "fixture app");

  const files = await runtimeFileManifest(source);
  files.push({ ...files[0], path: "win-unpacked/../escape" });
  assert.throws(() => validateBundleManifest({ ...identity, files }, identity), /Unsafe/);
});
