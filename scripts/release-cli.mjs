#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { saveReleaseState } from './release-state-store.mjs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { authorizeReleaseSource, createGitHubClient, releaseSourcePolicy as policy } from './verify-release-source.mjs';
import { resolveGitHubRelease, createReleaseStateClient } from './resolve-github-release.mjs';
import { prepareReleaseCandidate, archiveReleaseCandidate } from './release-candidate.mjs';

export function parseArgs(argv) {
  const result = { mode: 'check', timeout: '90' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.slice(2);
    if (!argv[i]?.startsWith('--') || !['version', 'mode', 'timeout'].includes(key) || !argv[i + 1]) throw Error('Invalid arguments');
    result[key] = argv[i + 1];
  }
  if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(result.version || '')) throw Error('Version must be X.Y.Z or X.Y.Z-rc.N (without v)');
  if (!['check', 'publish', 'resume', 'candidate'].includes(result.mode)) throw Error('Invalid mode');
  if (!/^\d+$/.test(result.timeout) || +result.timeout < 1 || +result.timeout > 240) throw Error('Timeout must be 1..240 minutes');
  return result;
}

export function assertRun(run, sha, workflow, event) {
  if (run.head_sha !== sha || run.path?.split('@')[0] !== `.github/workflows/${workflow}` || (event && run.event !== event)) throw Error('Workflow evidence does not match exact commit/workflow/event');
  if (run.status !== 'completed') return false;
  if (run.conclusion !== 'success') throw Error(`Workflow failed: ${run.html_url}; inspect this run, then explicitly rerun it before Resume`);
  return true;
}

export function assertAssets(release, version) {
  const names = [`Lyrics.Card.Generator.Setup.${version}.exe`, 'SHA256SUMS', `lyrics-card-generator-${version}.spdx.json`, 'latest.yml'];
  if (release.draft || release.assets?.length !== names.length) throw Error('Release is not public or asset count differs');
  for (const name of names) {
    const matches = release.assets.filter(a => a.name === name);
    if (matches.length !== 1 || matches[0].state !== 'uploaded' || matches[0].size <= 0 || !/^sha256:[a-f0-9]{64}$/.test(matches[0].digest || '')) throw Error(`Invalid asset metadata: ${name}`);
  }
}

export function createBoundedFetch(fetchImpl = globalThis.fetch, timeoutMs = 120000, {
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
  report = message => process.stderr.write(`${message}\n`)
} = {}) {
  return async (url, init = {}) => {
    // One deadline covers every attempt and backoff. Only read-only transport
    // failures are retried; callers still validate authentication and JSON.
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    const readOnly = (init.method || 'GET').toUpperCase() === 'GET';
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      let reason;
      try {
        const response = await fetchImpl(url, { ...init, signal });
        if (!readOnly || ![500, 502, 503, 504].includes(response.status) || attempt === 3) return response;
        reason = `HTTP ${response.status}`;
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        const interrupted = error?.message === 'fetch failed' ||
          ['ECONNRESET', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(error?.cause?.code ?? error?.code);
        if (!readOnly || signal.aborted || !interrupted || attempt === 3) throw error;
        reason = 'connection interrupted';
      }
      report(`GitHub read retry ${attempt + 1}/3: ${reason}`);
      await sleep(attempt * 1000, signal);
    }
  };
}

async function allJobs(h, base, run) {
  const jobs = [];
  for (let page = 1; page <= 20; page++) {
    const payload = await h.api(`${base}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`);
    if (!Array.isArray(payload.jobs)) throw Error('Invalid GitHub jobs response');
    jobs.push(...payload.jobs);
    if (payload.jobs.length < 100) return jobs;
  }
  throw Error('GitHub jobs pagination exceeded its bound');
}

export function inspectJobs(jobs, run, sha, required = []) {
  if (!Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw Error('Invalid GitHub run identity/attempt');
  const failures = [];
  const missing = [];
  let pending = false;
  for (const name of required) {
    const matches = jobs.filter(job => job.name === name);
    if (!matches.length) { missing.push(name); continue; }
    if (matches.length !== 1) throw Error(`Ambiguous required check: ${name}`);
    const job = matches[0];
    if (!['queued', 'in_progress', 'completed', 'waiting', 'pending', 'requested'].includes(job.status)) throw Error(`Invalid GitHub job status: ${name}`);
    if (job.head_sha !== sha || job.run_attempt !== run.run_attempt) throw Error(`Check SHA/attempt mismatch: ${name}`);
    if (job.status !== 'completed') pending = true;
    else if (job.conclusion !== 'success') failures.push(name);
  }
  for (const job of jobs.filter(job => job.status === 'completed' && ['failure', 'cancelled', 'timed_out', 'action_required'].includes(job.conclusion))) {
    const steps = (job.steps || []).filter(step => ['failure', 'cancelled', 'timed_out'].includes(step.conclusion)).map(step => step.name);
    failures.push(`${job.name}${steps.length ? ' / ' + steps.join(', ') : ''}`);
  }
  if (failures.length) throw Error(`Workflow failed: ${run.html_url}; job/step: ${[...new Set(failures)].join('; ')}. Inspect before an explicit rerun and Resume.`);
  if (run.status === 'completed' && missing.length) throw Error(`Missing required checks: ${missing.join(', ')}; ${run.html_url}`);
  return { ready: !pending && !missing.length && run.status === 'completed' && run.conclusion === 'success', missing };
}

export async function probeCi(h, state, event, registration) {
  const base = `repos/${state.repository}`;
  const sha = event === 'pull_request' ? state.sourceSha : state.releaseSha;
  if (event === 'pull_request') {
    const pr = await h.api(`${base}/pulls/${state.pr}`);
    if (pr.head.sha !== sha || pr.base.ref !== policy.baseBranch || pr.head.repo?.full_name !== state.repository || pr.state !== 'open' || pr.merged_at) throw Error('PR source/state changed while waiting; refusing merge');
  }
  const payload = await h.api(`${base}/actions/workflows/${policy.ciWorkflow}/runs?head_sha=${sha}&event=${event}&per_page=100${event === 'push' ? `&branch=${policy.baseBranch}` : ''}`);
  if (!Array.isArray(payload.workflow_runs)) throw Error('Invalid GitHub workflow runs response');
  if (payload.workflow_runs.some(run => !run || !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1
    || typeof run.path !== 'string' || !/^[a-f0-9]{40}$/.test(run.head_sha || '') || typeof run.event !== 'string'
    || (event === 'pull_request' && !Array.isArray(run.pull_requests)))) throw Error('Invalid GitHub workflow run record');
  const candidates = payload.workflow_runs.filter(run => run.head_sha === sha && run.event === event && run.path?.split('@')[0] === `.github/workflows/${policy.ciWorkflow}`
    && (event !== 'pull_request' || run.pull_requests?.some(pr => pr.number === state.pr))
    && (event !== 'push' || run.head_branch === policy.baseBranch)).sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt);
  const run = candidates[0];
  if (!run) {
    if ((h.now?.() ?? Date.now()) - registration.started >= 10 * 60000) throw Error(`CI checks not registered for exact SHA ${sha} within 10 minutes; inspect Actions before Resume`);
    h.observe?.(`Checks not registered yet; SHA ${sha}`);
    return false;
  }
  const jobs = await allJobs(h, base, run);
  if (!jobs.some(job => policy.requiredChecks.includes(job.name)) && run.status !== 'completed' && (h.now?.() ?? Date.now()) - registration.started >= 10 * 60000) throw Error(`CI checks not registered within 10 minutes: ${run.html_url}`);
  const isDocsOnlyPrRun = event === 'pull_request'
    && jobs.some(job => job.name === 'scope' && job.head_sha === sha && job.run_attempt === run.run_attempt && job.status === 'completed' && job.conclusion === 'success')
    && ['render-boundary-regression', 'desktop-build', 'desktop-packaged-regression'].every(name =>
      jobs.some(job => job.name === name && job.head_sha === sha && job.run_attempt === run.run_attempt && job.status === 'completed' && job.conclusion === 'skipped')
    );
  const required = isDocsOnlyPrRun ? policy.requiredChecks.filter(name => name === 'verify') : policy.requiredChecks;
  const inspection = inspectJobs(jobs, run, sha, required);
  const active = jobs.filter(job => job.status === 'in_progress').map(job => {
    const step = (job.steps || []).find(step => step.status === 'in_progress');
    return `${job.name}${step ? '/' + step.name : ''}`;
  });
  h.observe?.(`${run.html_url} attempt=${run.run_attempt} ${run.status}/${run.conclusion || 'pending'}; completed=${jobs.filter(job => job.status === 'completed').length}; active=${active.join(',') || 'none'}; missing=${inspection.missing.join(',') || 'none'}`);
  if (run.status === 'completed' && run.conclusion !== 'success') throw Error(`Workflow failed: ${run.html_url}; conclusion=${run.conclusion}`);
  return inspection.ready ? run : false;
}

// Optional progress fields are additive: schema-1 state files remain resumable.
export function releasePollDelay(elapsedMs) {
  if (elapsedMs < 15000) return 2000;
  if (elapsedMs < 60000) return 5000;
  if (elapsedMs < 180000) return 15000;
  return 30000;
}

export function createWaiter({ state, save, report, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), timeoutMinutes }) {
  const invocationStarted = now();
  const deadline = invocationStarted + timeoutMinutes * 60000;
  let observation;
  let previousObservation;
  return {
    observe(value) { observation = value; },
    async wait(label, probe) {
      const started = now();
      state.progress = { ...(state.progress || {}), stage: label, startedAt: new Date(started).toISOString(), invocationStartedAt: new Date(invocationStarted).toISOString() };
      save(state);
      report(`${state.progress.startedAt} | ${label} started | invocation elapsed=${Math.round((started - invocationStarted) / 1000)}s`);
      let outcome = 'failed';
      try {
        while (now() < deadline) {
          const result = await probe();
          if (observation !== previousObservation) {
            report(`${label} | stage=${Math.round((now() - started) / 1000)}s total=${Math.round((now() - invocationStarted) / 1000)}s | ${observation || 'waiting'}`);
            previousObservation = observation;
          }
          if (result) { outcome = 'success'; return result; }
          await sleep(Math.min(releasePollDelay(now() - started), Math.max(0, deadline - now())));
        }
        throw Error(`Timed out at ${label}; use -Resume from the original checkout. Inspect Actions before explicitly dispatching any missing Release run; do not recreate tags.`);
      } finally {
        const elapsedMs = now() - started;
        state.progress = { ...state.progress, outcome, elapsedMs, finishedAt: new Date(now()).toISOString() };
        state.phaseHistory = [...(state.phaseHistory || []), { stage: label, startedAt: new Date(started).toISOString(), elapsedMs, outcome }].slice(-100);
        save(state);
        report(`${label} ${outcome} | stage=${Math.round(elapsedMs / 1000)}s total=${Math.round((now() - invocationStarted) / 1000)}s`);
      }
    }
  };
}

// Only the old head observed immediately before our own push may be stale.
// A different head is a concurrent source change, never a reason to relax SHA authorization.
export async function synchronizePushedPr(h, state) {
  const pending = state.prHeadSync;
  if (!pending || pending.sourceSha !== state.sourceSha || !/^[a-f0-9]{40}$/.test(pending.previousHead || '') || pending.previousHead === state.sourceSha) throw Error('Invalid pending PR head synchronization');
  const started = h.now?.() ?? Date.now();
  return h.wait('PR head synchronization', async () => {
    const pr = await h.api(`repos/${state.repository}/pulls/${state.pr}`);
    if (!pr || typeof pr !== 'object') throw Error('Invalid GitHub PR response while synchronizing');
    if (pr.number !== state.pr || pr.base?.ref !== policy.baseBranch || pr.head?.repo?.full_name !== state.repository || pr.head?.ref !== state.branch || pr.state !== 'open' || pr.merged_at || pr.draft) throw Error('PR source/state changed while synchronizing; refusing merge');
    if (pr.head.sha === state.sourceSha) return pr;
    if (pr.head.sha !== pending.previousHead) throw Error(`PR source changed while synchronizing; expected ${state.sourceSha} or pre-push ${pending.previousHead}, observed ${pr.head.sha}; refusing merge`);
    if ((h.now?.() ?? Date.now()) - started >= 120000) throw Error(`PR head did not synchronize within 2 minutes; expected ${state.sourceSha}, still observed ${pending.previousHead}. Inspect PR and branch before Resume.`);
    h.observe?.(`PR #${state.pr} still shows the pre-push head ${pending.previousHead}; waiting for exact SHA ${state.sourceSha}`);
    return false;
  });
}

// All remote mutations go through this orchestration function. Tests inject a
// fake host; the production host below never invokes a shell with interpolated text.
export async function publishRelease(h, state) {
  const { repository, tag, sourceSha, branch } = state;
  const base = `repos/${repository}`;
  const save = patch => { Object.assign(state, patch); h.save(state); };
  if (!state.releaseSha) {
    if (branch === policy.baseBranch) {
      const prs = await h.api(`${base}/commits/${sourceSha}/pulls`);
      const merged = prs.filter(p => p.merged_at && p.base.ref === policy.baseBranch && p.merge_commit_sha === sourceSha);
      if (merged.length !== 1) throw Error('main HEAD must belong to exactly one merged PR; prepare changes on a release branch');
      save({ pr: merged[0].number, releaseSha: sourceSha });
    } else {
      let pr;
      if (state.pr) {
        pr = await h.api(`${base}/pulls/${state.pr}`);
        if (state.candidatePush) {
          const pending = state.candidatePush;
          if (pending.sourceSha !== sourceSha || !/^[a-f0-9]{40}$/.test(pending.previousHead || '')
            || pr.number !== state.pr || pr.state !== 'open' || pr.merged_at || pr.draft
            || pr.base?.ref !== policy.baseBranch || pr.head?.repo?.full_name !== repository || pr.head?.ref !== branch
            || ![pending.previousHead, sourceSha].includes(pr.head?.sha)) throw Error('Prepared candidate PR changed; refusing push');
          if (pr.head.sha !== sourceSha) h.command('git', ['push', 'origin', `HEAD:refs/heads/${branch}`]);
          // Retain the explicit old/new identity through API propagation and an
          // interrupted state save. Resume rediscovers an already-pushed head.
          save({ candidatePush: null, prHeadSync: { sourceSha, previousHead: pending.previousHead } });
        }
      }
      else {
        const prs = await h.api(`${base}/pulls?state=all&head=${encodeURIComponent(repository.split('/')[0] + ':' + branch)}&base=${policy.baseBranch}&per_page=100`);
        const matching = prs.filter(p => p.head.sha === sourceSha && (p.state === 'open' || p.merged_at));
        if (matching.length > 1) throw Error('Ambiguous release PR');
        pr = matching[0];
        if (!pr) {
          const open = prs.filter(p => p.state === 'open' && !p.merged_at && p.base.ref === policy.baseBranch && p.head.repo?.full_name === repository);
          if (open.length > 1) throw Error('Ambiguous open release PR');
          if (open.length === 1) {
            const previousHead = open[0].head.sha;
            if (!/^[a-f0-9]{40}$/.test(previousHead || '')) throw Error('Invalid pre-push PR head');
            h.command('git', ['push', 'origin', `HEAD:refs/heads/${branch}`]);
            save({ pr: open[0].number, prHeadSync: { sourceSha, previousHead } });
            pr = open[0];
          }
        }
        if (!pr) {
          h.command('git', ['push', 'origin', `HEAD:refs/heads/${branch}`]);
          h.command('gh', ['pr', 'create', '--repo', repository, '--base', policy.baseBranch, '--head', branch, '--title', `Release ${tag}`, '--body-file', `docs/releases/v${state.packageVersion}.zh-CN.md`]);
          const created = await h.api(`${base}/pulls?state=open&head=${encodeURIComponent(repository.split('/')[0] + ':' + branch)}&base=${policy.baseBranch}`);
          if (created.length !== 1) throw Error('Cannot resolve created PR; Resume will rediscover it');
          pr = created[0];
        }
        save({ pr: pr.number });
      }
      if (state.prHeadSync) {
        pr = await synchronizePushedPr(h, state);
        save({ prHeadSync: null });
      }
      if (pr.head.sha !== sourceSha || pr.base.ref !== policy.baseBranch || pr.head.repo?.full_name !== repository) throw Error('PR source changed; refusing merge');
      if (!pr.merged_at) {
        if (pr.state !== 'open' || pr.draft) throw Error('PR must be open and ready for review');
        const registration = { started: h.now?.() ?? Date.now() };
        await h.wait('PR checks', () => probeCi(h, state, 'pull_request', registration));
        h.command('gh', ['pr', 'merge', String(state.pr), '--repo', repository, '--squash', '--match-head-commit', sourceSha]);
        pr = await h.api(`${base}/pulls/${state.pr}`);
      }
      if (!pr.merged_at || !pr.merge_commit_sha) throw Error('PR merge is not confirmed; Resume after merge completes');
      save({ releaseSha: pr.merge_commit_sha });
    }
  }
  const sha = state.releaseSha;
  const registration = { started: h.now?.() ?? Date.now() };
  const ci = await h.wait('main CI', () => probeCi(h, state, 'push', registration));
  save({ ciRunId: ci.id, ciRunAttempt: ci.run_attempt });
  // Fetch only after main CI; never move an existing local or remote tag.
  h.command('git', ['fetch', 'origin', policy.baseBranch]);
  const remote = h.command('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  if (remote.trim()) {
    const rows = remote.trim().split(/\r?\n/).map(line => line.split(/\s+/));
    const peeled = rows.find(row => row[1].endsWith('^{}')) || rows[0];
    if (peeled[0] !== sha) throw Error('Existing remote tag points to a different commit');
  } else {
    const local = h.command('git', ['tag', '--list', tag]).trim();
    if (local && h.command('git', ['rev-parse', `${tag}^{commit}`]).trim() !== sha) throw Error('Existing local tag points to a different commit');
    if (!local) h.command('git', ['tag', '-a', tag, sha, '-m', `Release ${tag}`]);
    // Persist the intent before push: a crash cannot cause a duplicate dispatch.
    save({ tagPushStarted: true });
    h.command('git', ['push', 'origin', `refs/tags/${tag}`]);
  }
  const source = await h.authorize(state);
  save({ sourceEvidence: source });
  const run = await h.wait('Release workflow', async () => {
    const runs = (await h.api(`${base}/actions/workflows/release.yml/runs?head_sha=${sha}&per_page=100`)).workflow_runs;
    const exact = runs.filter(r => r.head_branch === tag && ['push', 'workflow_dispatch'].includes(r.event));
    const current = exact.sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt)[0];
    // Missing runs are not an excuse for blindly dispatching a second build.
    if (!current) return false;
    save({ releaseRunId: current.id, releaseRunAttempt: current.run_attempt });
    h.observe?.(`${current.html_url} attempt=${current.run_attempt} ${current.status}/${current.conclusion || 'pending'}`);
    if (current.status === 'completed' && current.conclusion !== 'success') inspectJobs(await allJobs(h, base, current), current, sha);
    return assertRun(current, sha, 'release.yml') ? current : false;
  });
  const resolved = await h.resolve(state);
  if (resolved.state !== 'published') throw Error('Successful workflow did not produce a public Release');
  const release = await h.api(`${base}/releases/${resolved.release.id}`);
  if (release.tag_name !== tag || release.prerelease !== /-rc\.\d+$/.test(tag)) throw Error('Release tag/type mismatch');
  assertAssets(release, state.packageVersion);
  save({ status: 'complete', releaseId: release.id, url: release.html_url, releaseRunId: run.id, assets: release.assets.map(({ name, size, digest }) => ({ name, size, digest })) });
  h.report(`Published and verified: ${release.html_url}`);
  return state;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  process.chdir(root);
  const command = (exe, argv, options = {}) => {
    try { return execFileSync(exe, argv, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120000, windowsHide: true, ...options }).trim(); }
    catch (error) {
      throw Error(`${exe} ${argv.slice(0, 3).join(' ')} failed (exit ${error.status ?? 'unknown'}):\n${String(error.stderr || error.stdout || error.message).slice(-4000)}`);
    }
  };
  const json = (exe, argv) => JSON.parse(command(exe, argv));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  if (args.version.split('-rc.')[0] !== pkg.version || lock.version !== pkg.version || lock.packages[''].version !== pkg.version) throw Error('Package/lock/requested version mismatch');
  for (const lang of ['zh-CN', 'zh-TW', 'en', 'fr', 'ja', 'es']) {
    if (!existsSync(`docs/releases/v${pkg.version}.${lang}.md`)) throw Error(`Missing release notes: ${lang}`);
  }
  // Cheap source contracts only. Full application/build gates belong to CI.
  command(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/test-release-consistency.ts'], { env: { ...process.env, REQUIRE_PUBLISHED_RELEASE_NOTES: '1' } });
  const sourceSha = command('git', ['rev-parse', 'HEAD']);
  const branch = command('git', ['branch', '--show-current']);
  if (!branch) throw Error('Detached HEAD is unsupported');
  const repository = json('gh', ['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
  const origin = command('git', ['remote', 'get-url', '--push', 'origin']);
  if (![ `https://github.com/${repository}.git`, `https://github.com/${repository}`, `git@github.com:${repository}.git` ].includes(origin)) throw Error('origin push URL must match the GitHub repository');
  const dirty = command('git', ['status', '--porcelain', '--untracked-files=normal']);
  if (args.mode === 'check') {
    console.log(JSON.stringify({ mode: 'check', repository, version: args.version, branch, sourceSha, ready: !dirty, blockers: dirty ? ['Commit or move working-tree changes, including untracked files, before Publish'] : [], next: 'Publish pushes the prepared branch, merges its PR after CI, tags and waits for Release. No remote mutations were performed.' }, null, 2));
    if (dirty) process.exitCode = 1;
    return;
  }
  if (dirty) throw Error('Working tree must be clean, including untracked files; no automatic staging or committing');
  const folder = resolve(command('git', ['rev-parse', '--git-path', 'release-state']));
  mkdirSync(folder, { recursive: true });
  const statePath = resolve(folder, `v${args.version}.json`);
  const lockPath = `${statePath}.lock`;
  let fd;
  try { fd = openSync(lockPath, 'wx'); } catch { throw Error(`Another release process may be running. Check it before removing stale lock: ${lockPath}`); }
  try {
    let state;
    if (args.mode === 'candidate') {
      if (!existsSync(statePath)) throw Error('No original candidate state exists');
      const previous = JSON.parse(readFileSync(statePath, 'utf8'));
      const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || command('gh', ['auth', 'token']);
      const client = createGitHubClient({ token, fetchImpl: createBoundedFetch() });
      state = await prepareReleaseCandidate({ api: p => client.get(`/${p}`), command }, previous,
        { schema: 1, repository, tag: `v${args.version}`, packageVersion: pkg.version, sourceSha, branch });
      state.previousStateArchive = archiveReleaseCandidate(statePath, previous);
      saveReleaseState(statePath, state);
      console.log(JSON.stringify({ mode: 'candidate', sourceSha, previousSourceSha: previous.sourceSha, archive: state.previousStateArchive, next: 'Run CheckOnly, then Resume only with explicit release authorization. No remote mutations were performed.' }, null, 2));
      return;
    }
    if (existsSync(statePath)) {
      state = JSON.parse(readFileSync(statePath, 'utf8'));
      if (args.mode !== 'resume') throw Error('State already exists; use -Resume');
      if (state.repository !== repository || state.sourceSha !== sourceSha || state.branch !== branch || state.tag !== `v${args.version}` || state.packageVersion !== pkg.version) throw Error('Resume checkout does not match original repository/branch/commit/version');
    } else {
      if (args.mode === 'resume') throw Error('No saved state exists; use -Publish first');
      state = { schema: 1, repository, tag: `v${args.version}`, packageVersion: pkg.version, sourceSha, branch };
    }
    const save = value => saveReleaseState(statePath, value);
    save(state);
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || command('gh', ['auth', 'token']);
    const fetchImpl = createBoundedFetch();
    const client = createGitHubClient({ token, fetchImpl });
    const stateClient = createReleaseStateClient({ token, fetchImpl });
    const waiter = createWaiter({ state, save, report: console.log, timeoutMinutes: Number(args.timeout) });
    await publishRelease({
      command, json, save, report: console.log,
      api: path => client.get(`/${path}`),
      authorize: s => authorizeReleaseSource({ client, repository, tag: s.tag, expectedSha: s.releaseSha }),
      resolve: s => resolveGitHubRelease({ client: stateClient, repository, tag: s.tag, expectedSha: s.releaseSha }),
      wait: waiter.wait, observe: waiter.observe
    }, state);
  } finally { closeSync(fd); unlinkSync(lockPath); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
