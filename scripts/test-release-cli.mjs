import assert from 'node:assert/strict';
import { parseArgs, assertRun, assertAssets, publishRelease, probeCi, inspectJobs, createWaiter, createBoundedFetch, synchronizePushedPr, releasePollDelay } from './release-cli.mjs';
import { releaseSourcePolicy as policy } from './verify-release-source.mjs';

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
