import test from "node:test";
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import __path from "node:path";
import path from "node:path";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assertBrowserRuntimePolicy, assertBrowserRuntimeUser, probeBrowserRuntime } from "../check-ci-browser-runtime.mjs";
import { assertDesktopArtifact, checkDesktopArtifact } from "../check-desktop-artifact.mjs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import vm from "node:vm";
import { installClipboardToastAudit } from "../desktop-notification-audit.mjs";
import { desktopGroups, assertGroupResults } from "../desktop-regression-groups.mjs";
import { assertDesktopGate, latestGroupResults } from "../check-desktop-regression-gate.mjs";
import { packBundle, unpackBundle, validateBundleManifest, fileDigest } from "../desktop-test-bundle.mjs";
import { gunzipSync, gzipSync } from "node:zlib";

test("release-workflow", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require('node:assert/strict');
  const { readdirSync } = require('node:fs');
  const { readWorkflow, commandStep, before, checkActions } = require('../workflow-test-helpers.cjs');

  function validate(workflow) {
    assert.deepEqual(workflow.permissions, {}, 'jobs opt into their own permissions');
    assert.equal(workflow.concurrency['cancel-in-progress'], false);
    assert.ok(workflow.on.push.tags.includes('v*.*.*'));
    const { authorize, build, publish } = workflow.jobs;
    assert.equal(publish['runs-on'], 'ubuntu-latest', 'publish runs on ubuntu-latest');
    assert.equal(authorize.permissions.contents, 'read');
    assert.equal(build.permissions.contents, 'read');
    assert.deepEqual(publish.permissions, { contents: 'write' }, 'publication only needs contents: write');
    assert.ok(Object.values(authorize.permissions).every(permission => permission === 'read'),
      'source authorization has read-only permissions');
    for (const [permission, access] of Object.entries(build.permissions)) {
      assert.ok(access !== 'write' || ['attestations', 'id-token'].includes(permission),
        'artifact construction can write provenance, not repository state');
    }
    assert.equal(build.needs, 'authorize');
    assert.deepEqual(new Set(publish.needs), new Set(['authorize', 'build']));
    for (const job of [authorize, build, publish]) {
      assert.ok(!job['continue-on-error']);
      const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
      assert.equal(checkout.with['persist-credentials'], false);
      assert.equal(checkout.with.ref, 'refs/tags/${{ env.RELEASE_TAG }}');
    }
    before(authorize, 'node ./scripts/verify-release-source.mjs', 'node ./scripts/resolve-github-release.mjs');
    assert.equal(build.env.EXPECTED_RELEASE_SHA, '${{ needs.authorize.outputs.release_sha }}');
    commandStep(build, 'npm run dependency-audit:check');
    commandStep(build, 'npm run desktop-runtime-lock-audit:check');
    commandStep(build, 'npm run desktop:build');
    commandStep(build, 'npm run desktop:build-from-main');
    before(build, 'npm run desktop:packaged-assets-test', 'npm run desktop:final-artifact-smoke');
    before(build, 'npm run desktop:final-artifact-smoke', 'npm run desktop:updater-install-test');
    before(build, 'npm run desktop-runtime-audit:prepare', 'npm run desktop-runtime-audit:check');
    before(build, 'npm run desktop-runtime-audit:check', 'npm run sbom:prepare');
    before(build, 'npm run sbom:finalize', 'npm run sbom:inspect');
    const provenance = build.steps.find(step => step.uses?.startsWith('actions/attest-build-provenance@'));
    assert.ok(provenance && build.steps.indexOf(provenance) > build.steps.indexOf(commandStep(build, 'npm run sbom:inspect')));
    const upload = build.steps.find(step => step.uses?.startsWith('actions/upload-artifact@') && step.with.name.includes('-tested'));
    const download = publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
    assert.ok(upload && download);
    assert.equal(upload.with.name, download.with.name, 'publication consumes the tested bundle');
    assert.ok(upload.with.name.includes('needs.authorize.outputs.release_sha'));
    const checksumWrite = build.steps.find(step => step.run?.includes('SHA256SUMS') && step.run?.includes('Get-FileHash'));
    assert.ok(checksumWrite && !checksumWrite.run.includes('WriteAllLines'), 'SHA256SUMS uses LF line endings for ubuntu sha256sum -c');
    const checksumCheck = commandStep(publish, 'sha256sum -c SHA256SUMS');
    const draft = publish.steps.find(step => step.run?.includes('& gh release create '));
    const publication = commandStep(publish, '$published = gh api --method PATCH');
    assert.ok(draft && checksumCheck);
    const index = step => publish.steps.indexOf(step);
    assert.ok(index(download) < index(checksumCheck) && index(checksumCheck) < index(draft) && index(draft) < index(publication));
    assert.match(draft.run, /--draft\b/);
    assert.match(draft.run, /--verify-tag\b/);
    for (const job of [authorize, build, publish]) {
      for (const step of job.steps) assert.ok(!step['continue-on-error'], 'release failures remain blocking');
    }
    checkActions(workflow);
  }
  const workflow = readWorkflow('.github/workflows/release.yml');
  validate(workflow);
  const renamed = structuredClone(workflow);
  for (const job of Object.values(renamed.jobs)) for (const step of job.steps || []) step.name = 'Display name may change';
  validate(renamed);
  for (const mutation of [
    w => { w.jobs.build.permissions.contents = 'write'; },
    w => { w.jobs.authorize.permissions.actions = 'write'; },
    w => { w.jobs.publish.needs = ['authorize']; },
    w => { commandStep(w.jobs.build, 'npm run desktop:final-artifact-smoke').run = '# npm run desktop:final-artifact-smoke\necho skipped'; },
    w => { commandStep(w.jobs.publish, 'sha256sum -c SHA256SUMS')['continue-on-error'] = true; },
    w => { const steps = w.jobs.publish.steps; const step = commandStep(w.jobs.publish, 'sha256sum -c SHA256SUMS'); steps.splice(steps.indexOf(step), 1); steps.push(step); }
  ]) {
    const invalid = structuredClone(workflow); mutation(invalid);
    assert.throws(() => validate(invalid), 'unsafe publication contract must fail');
  }
  assert.deepEqual(readdirSync('.github/workflows').filter(name => /^release-\d+\.\d+\.\d+\.yml$/.test(name)), []);
  console.log('Executable release workflow contracts passed');
});

test("ci-workflow", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require('node:assert/strict');
  const { readFileSync } = require('node:fs');
  const { readWorkflow, commandStep, before, checkActions } = require('../workflow-test-helpers.cjs');
  const policy = JSON.parse(readFileSync('security/release-source-policy.json', 'utf8'));

  function validate(workflow) {
    assert.ok(workflow.on.push.branches.includes('main'));
    assert.ok(workflow.on.pull_request.branches.includes('main'));
    for (const check of policy.requiredChecks) {
      const jobs = Object.values(workflow.jobs).filter(job => job.name === check);
      assert.equal(jobs.length, 1, `${check} has one required result`);
      assert.ok(!jobs[0]['continue-on-error'], `${check} remains blocking`);
    }
    const jobs = workflow.jobs;
    assert.ok(jobs.scope, 'scope job detects docs-only PRs');
    assert.equal(jobs['desktop-legacy'], undefined, 'legacy desktop fallback job is removed');
    for (const script of ['dependency-audit:gate', 'sbom:test', 'font-license:test',
      'distribution-budgets:check', 'typecheck', 'lint', 'stability:test', 'coverage',
      'preferences-writer:coverage', 'electron-runtime:coverage', 'core:test']) {
      const step = commandStep(jobs.verify, `npm run ${script}`);
      assert.equal(step.if, undefined, `${script} is unconditional in verify`);
    }
    commandStep(jobs['render-boundary-regression'], 'npm run render-boundaries:test');
    before(jobs['desktop-build'], 'npm run desktop:pack', 'npm run desktop:packaged-assets-test');
    commandStep(jobs['desktop-groups'], 'npm run desktop:group:${{ matrix.group }}');
    assert.deepEqual(new Set(jobs['desktop-groups'].strategy.matrix.group), new Set(['ui', 'system']));
    const gate = jobs['desktop-packaged-regression'];
    assert.deepEqual(new Set(gate.needs), new Set(['scope', 'desktop-build', 'desktop-groups']));
    commandStep(gate, 'node scripts/check-desktop-regression-gate.mjs');
    assert.match(gate.if, /always\(\)/, 'the gate resolves failures and skipped dependencies');
    assert.match(gate.if, /github\.event_name\s*!=\s*'pull_request'/, 'non-PR events always evaluate the desktop gate');
    const head = '${{ github.event.pull_request.head.sha || github.sha }}';
    assert.equal(workflow.env.DESKTOP_SOURCE_SHA, head);
    for (const job of Object.values(jobs)) {
      for (const step of job.steps || []) {
        if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with.ref, head);
      }
    }
    const attestation = jobs['desktop-build'].steps.find(step => step.uses?.startsWith('actions/attest-build-provenance@'));
    assert.equal(attestation.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'");
    checkActions(workflow);
  }

  const workflow = readWorkflow('.github/workflows/ci.yml');
  validate(workflow);
  // Harmless presentation and scheduling changes must not break the contract.
  const renamed = structuredClone(workflow);
  for (const job of Object.values(renamed.jobs)) {
    job['timeout-minutes'] = 30;
    for (const step of job.steps || []) step.name = 'Display name may change';
  }
  validate(renamed);
  for (const mutation of [
    w => { commandStep(w.jobs.verify, 'npm run core:test').run = '# npm run core:test\necho skipped'; },
    w => { commandStep(w.jobs.verify, 'npm run core:test').run = 'echo "npm run core:test"'; },
    w => { commandStep(w.jobs.verify, 'npm run core:test')['continue-on-error'] = true; },
    w => { commandStep(w.jobs.verify, 'npm run core:test').if = false; },
    w => { w.jobs['desktop-groups'].strategy.matrix.group.pop(); },
    w => { w.jobs['desktop-packaged-regression'].needs.pop(); }
  ]) {
    const invalid = structuredClone(workflow);
    mutation(invalid);
    assert.throws(() => validate(invalid), 'weakened executable gates must fail');
  }
  console.log('Executable desktop CI workflow contracts passed');
});

test("ci-browser-runtime", async () => {
  const policy = JSON.parse(fs.readFileSync('security/ci-browser-runtime.json','utf8'));
  const lock = JSON.parse(fs.readFileSync('package-lock.json','utf8'));
  assert.equal(assertBrowserRuntimePolicy(policy, lock), true);
  for (const patch of [{ schema: 2 }, { userId: 0 }, { image: 'mcr.microsoft.com/playwright:latest' }, { image: policy.image.replace(`:v${policy.playwrightVersion}`,':v0.0.0') }, { browsers: {} }]) {
    assert.throws(() => assertBrowserRuntimePolicy({ ...policy, ...patch }, lock));
  }
  assert.deepEqual(assertBrowserRuntimeUser({ expectedUserId: 1001, userId: 1001, homeOwnerId: 1001 }), { userId: 1001, homeOwnerId: 1001 });
  for (const [userId, homeOwnerId] of [[0, 1001], [1001, 0], [0, 0]]) {
    assert.throws(() => assertBrowserRuntimeUser({ expectedUserId: 1001, userId, homeOwnerId }), /user\/HOME mismatch/);
  }
  for (const name of ['@playwright/test','playwright','playwright-core']) {
    const changed = structuredClone(lock); changed.packages[`node_modules/${name}`].version = '0.0.0';
    assert.throws(() => assertBrowserRuntimePolicy(policy, changed), /mismatch/);
  }
  let closes = 0, launches = 0;
  const browserType = { executablePath: () => '/fixture/browser', launch: async () => { launches++; return { version: () => '1.2.3', close: async () => { closes++; } }; } };
  const probe = (expectedVersion, access = file => assert.equal(file,'/fixture/browser')) => probeBrowserRuntime({ name:'fixture', expectedVersion, browserType, access });
  assert.equal((await probe('1.2.3')).launched, true);
  await assert.rejects(probe('4.5.6'), /version mismatch/);
  assert.equal(closes, 2, 'a version mismatch still closes the actual browser');
  await assert.rejects(probe('1.2.3', () => { throw Error('missing executable'); }), /missing executable/);
  assert.equal(launches, 2, 'missing binaries fail before launch or any download');
  await assert.rejects(probeBrowserRuntime({ name:'fixture', expectedVersion:'1.2.3', browserType:{ ...browserType,launch:async()=>{throw Error('missing system dependency');}},access:()=>{} }), /missing system dependency/);
  console.log('CI browser runtime: locked image/version, desktop Chromium, executable failures, startup failure and mismatch cleanup passed.');
});

test("desktop-artifact", async () => {
  const now = Date.parse('2026-10-23T12:00:00Z');
  const expected = { repository: 'owner/repo', sha: 'a'.repeat(40), runId: '123', artifactId: '456', attempt: 2 };
  const artifact = { id: 456, name: 'desktop-runtime-123-1', expired: false, expires_at: '2026-10-30T12:00:00Z', digest: `sha256:${'b'.repeat(64)}`, size_in_bytes: 100, workflow_run: { id: 123, head_sha: expected.sha } };
  assert.equal(assertDesktopArtifact(artifact, expected, now).buildAttempt, 1, 'successful build from an earlier attempt remains reusable');
  assert.equal(assertDesktopArtifact({ ...artifact, name: 'desktop-runtime-123-2' }, expected, now).buildAttempt, 2);
  for (const patch of [{ expired: true }, { expires_at: '2026-10-23T12:00:00Z' }, { expires_at: '2026-10-22T12:00:00Z' }]) {
    assert.throws(() => assertDesktopArtifact({ ...artifact, ...patch }, expected, now), /expired.*rebuild desktop-build and rerun ALL/);
  }
  for (const patch of [
    { id: 789 }, { name: 'desktop-runtime-123-3' }, { name: 'desktop-runtime-999-1' }, { name: 'other' },
    { workflow_run: { id: 999, head_sha: expected.sha } }, { workflow_run: { id: 123, head_sha: 'c'.repeat(40) } },
    { expired: undefined }, { expires_at: 'invalid' }, { digest: null }, { size_in_bytes: 0 }
  ]) assert.throws(() => assertDesktopArtifact({ ...artifact, ...patch }, expected, now));
  for (const patch of [{ repository: '../repo' }, { sha: 'invalid' }, { runId: '0' }, { artifactId: 'NaN' }, { artifactId: '9007199254740992' }, { attempt: 0 }]) {
    assert.throws(() => assertDesktopArtifact(artifact, { ...expected, ...patch }, now), /Explicit/);
  }
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/owner/repo/actions/artifacts/456');
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    assert.equal(init.method, undefined, 'preflight only reads; it cannot delete or rebuild artifacts');
    return new Response(JSON.stringify(artifact));
  };
  await checkDesktopArtifact({ expected, token: 'fixture-token', fetchImpl, now });
  assert.equal(calls, 1);
  for (const status of [404, 410, 401, 403, 429, 500]) {
    let failedCalls = 0;
    await assert.rejects(checkDesktopArtifact({ expected, token: 'fixture-token', now, fetchImpl: async () => {
      failedCalls++; return new Response('body-must-not-be-logged', { status });
    } }), error => {
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      assert.equal(error.message.includes('body-must-not-be-logged'), false);
      assert.equal(error.message.includes('fixture-token'), false);
      if ([404, 410].includes(status)) assert.match(error.message, /rerun ALL consumer groups/);
      return true;
    });
    assert.equal(failedCalls, 1, 'failure is diagnosed without automatic retries');
  }
  await assert.rejects(checkDesktopArtifact({ expected, token: 'fixture-token', fetchImpl: async () => { throw Error('network EOF'); }, now }), /network EOF/);
  await assert.rejects(checkDesktopArtifact({ expected, token: 'fixture-token', fetchImpl: async () => new Response('invalid-json'), now }), SyntaxError);
  await assert.rejects(checkDesktopArtifact({ expected, token: '', fetchImpl, now }), /TOKEN required/);
  assert.equal(calls, 1, 'missing credentials stop before the request');
  console.log('Desktop artifact preflight: reuse identity, expiry, missing/inaccessible artifacts, API failures and no automatic mutations/retries passed.');
});

test("desktop-regression-governance", async () => {
  const packageJson=JSON.parse(await readFile('package.json','utf8'));
  let observerCallback;
  const renderer={window:{},performance:{now:()=>1},document:{body:{nodeType:1,matches:()=>false,querySelectorAll:()=>[]},visibilityState:'hidden',hasFocus:()=>false},MutationObserver:class {constructor(callback){observerCallback=callback;}observe(){}}};
  vm.runInNewContext(`(${installClipboardToastAudit.toString()})()`,renderer);
  const removedToast={nodeType:1,matches:()=>true,querySelectorAll:()=>[],textContent:'图片已复制到剪贴板',isConnected:false};
  observerCallback([{target:renderer.document.body,addedNodes:[removedToast],removedNodes:[removedToast]}]);
  assert.equal(renderer.window.__clipboardToastHistory[0],'图片已复制到剪贴板','added-and-removed toast is retained even when final DOM is empty');
  assert.equal(renderer.window.__clipboardToastEvents[0].attached,false);
  const flatten=Object.values(desktopGroups).flat();
  const scenarios=flatten.filter(entry=>entry.script==='scripts/test-desktop-isolated-scenarios.mjs');
  assert.deepEqual(scenarios.map(entry=>entry.args[0].slice(11)),['search','song-import','examples','fonts','titlebar','lyrics-input']);
  for (const entry of flatten) {
    assert.ok(entry.script && await readFile(entry.script, 'utf8'), `${entry.id} points to a real script`);
  }
  assert.equal(desktopGroups.ui.length, 8, 'ui group owns 6 isolated scenarios + 2 continuous settings workflows');
  assert.equal(desktopGroups.system.length, 12, 'system group owns all 12 system desktop regressions');
  assert.equal(new Set(flatten.map(entry=>entry.id)).size,flatten.length);
  const expected={sha:'a'.repeat(40),runId:'123',attempt:2,buildDigest:'b'.repeat(64),contractDigest:'c'.repeat(64)};
  const results=Object.entries(desktopGroups).map(([group,entries])=>({...expected,attempt:1,group,outcome:'success',entries:entries.map(entry=>({id:entry.id,exitCode:0}))}));
  assert.equal(assertGroupResults(results,expected),true);
  assert.equal(assertDesktopGate({build:'success',groups:'success',results,expected}),true);
  for(const state of ['failure','cancelled','skipped','missing']) {
    assert.throws(()=>assertDesktopGate({build:state,groups:'success',results,expected}));
    assert.throws(()=>assertDesktopGate({build:'success',groups:state,results,expected}));
  }
  for(const field of ['sha','runId','buildDigest','contractDigest']) {
    const invalid=structuredClone(results); invalid[0][field]='wrong'; assert.throws(()=>assertGroupResults(invalid,expected));
  }
  for(const outcome of ['failure','cancelled','skipped']) {const invalid=structuredClone(results);invalid[0].outcome=outcome;assert.throws(()=>assertGroupResults(invalid,expected));}
  assert.throws(()=>assertGroupResults(results.slice(1),expected));
  const missingEntry=structuredClone(results);missingEntry[0].entries.pop();assert.throws(()=>assertGroupResults(missingEntry,expected));
  const failedAgain={...results[0],attempt:2,outcome:'failure'};
  assert.throws(()=>assertGroupResults(latestGroupResults([...results,failedAgain],2),expected),'old successes cannot mask a failed retry');
  assert.throws(()=>latestGroupResults([...results,results[0]],2));

  const temporary=await mkdtemp(path.join(tmpdir(),'lyrics-bundle-contract-'));
  try {
    await mkdir(path.join(temporary,'source/win-unpacked/resources'),{recursive:true});
    await writeFile(path.join(temporary,'source/win-unpacked/Lyrics Card Generator.exe'),'fixture executable');
    await writeFile(path.join(temporary,'source/win-unpacked/resources/app.asar'),'fixture asar');
    const identity={schema:1,repository:'test/repo',sha:expected.sha,runId:'123',buildAttempt:1,platform:process.platform,arch:process.arch,lockDigest:expected.buildDigest,contractDigest:expected.contractDigest,configuration:'fixture',sourceTree:'d'.repeat(40),nodeVersion:'22.23.4',electronVersion:'42.11.16',builderVersion:'26.15.3'};
    const file=path.join(temporary,'runtime.gz');
    const bundle=await packBundle({root:path.join(temporary,'source'),file,identity});
    await unpackBundle({file,destination:path.join(temporary,'restored'),identity:{...identity,buildAttempt:2},expectedDigest:bundle.buildDigest});
    assert.equal(await readFile(path.join(temporary,'restored/win-unpacked/resources/app.asar'),'utf8'),'fixture asar');
    // A rebuilt bundle has a new identity even when runtime bytes are unchanged.
    // All old consumers must be invalidated, including previously successful groups.
    const rebuiltIdentity = { ...identity, buildAttempt: 2 };
    const rebuilt = await packBundle({ root: path.join(temporary,'source'), file: path.join(temporary,'rebuilt.gz'), identity: rebuiltIdentity });
    assert.notEqual(rebuilt.buildDigest, bundle.buildDigest);
    const oldConsumers = results.map(result => ({ ...result, buildDigest: bundle.buildDigest }));
    const rebuiltExpected = { ...expected, buildDigest: rebuilt.buildDigest };
    const recoveredData = { ...oldConsumers[1], attempt: 2, buildDigest: rebuilt.buildDigest };
    assert.throws(() => assertGroupResults(latestGroupResults([...oldConsumers, recoveredData], 2), rebuiltExpected), /mismatched buildDigest/, 'one recovered group cannot authorize a rebuilt bundle with old successful consumers');
    const recoveredAll = oldConsumers.map(result => ({ ...result, attempt: 2, buildDigest: rebuilt.buildDigest }));
    assert.equal(assertGroupResults(latestGroupResults([...oldConsumers, ...recoveredAll], 2), rebuiltExpected), true);
    await assert.rejects(unpackBundle({file,destination:path.join(temporary,'wrong'),identity:{...identity,sha:'d'.repeat(40)},expectedDigest:bundle.buildDigest}),/identity mismatch/);
    await assert.rejects(unpackBundle({file,destination:path.join(temporary,'bad'),identity,expectedDigest:'0'.repeat(64)}),/digest mismatch/);
    const inflated=gunzipSync(await readFile(file));
    const headerLength=inflated.readUInt32BE(4);
    const manifest=JSON.parse(inflated.subarray(8,8+headerLength).toString());
    manifest.files[0].sha256='0'.repeat(64);
    const badHeader=Buffer.from(JSON.stringify(manifest));
    const badLength=Buffer.alloc(4);badLength.writeUInt32BE(badHeader.length);
    const tampered=path.join(temporary,'bad-resource.gz');
    await writeFile(tampered,gzipSync(Buffer.concat([Buffer.from('LCG1'),badLength,badHeader,inflated.subarray(8+headerLength)])));
    await assert.rejects(unpackBundle({file:tampered,destination:path.join(temporary,'bad-resource'),identity,expectedDigest:await fileDigest(tampered)}),/resource digest mismatch/);
    for(const field of ['sha','repository','runId','arch','platform','lockDigest','contractDigest','configuration','sourceTree','nodeVersion','electronVersion','builderVersion']) {
      assert.throws(()=>validateBundleManifest({...identity,files:[]},{...identity,[field]:'wrong'}),/identity mismatch/);
    }
    for(const unsafe of ['win-unpacked/../escape','win-unpacked/C:/escape','win-unpacked/CON.txt','win-unpacked/folder./file','win-unpacked/bad'+String.fromCharCode(0)+'file']) {
      assert.throws(()=>validateBundleManifest({...identity,files:[{path:unsafe,size:0,sha256:'a'.repeat(64),mode:0o644}]},identity),/Unsafe/);
    }
    const bytes=await readFile(file);bytes[bytes.length-1]^=1;await writeFile(file,bytes);
    await assert.rejects(unpackBundle({file,destination:path.join(temporary,'corrupt'),identity,expectedDigest:bundle.buildDigest}),/digest mismatch/);
  } finally { await rm(temporary,{recursive:true,force:true}); }
  console.log('Desktop governance: complete group mapping, fail-closed aggregate, retry identity, streaming bundle roundtrip/corruption/path guards passed.');
});
