// Isolated scenarios own feature details; settings groups cover state handoff.
export const desktopGroups = Object.freeze({
  ui: [
    ...['search', 'song-import', 'examples', 'fonts', 'titlebar', 'lyrics-input'].map(scenario => ({
      id: `scenario-${scenario}`,
      script: 'scripts/test-desktop-isolated-scenarios.mjs',
      args: [`--scenario=${scenario}`]
    })),
    { id: 'settings-preferences', script: 'scripts/test-desktop-settings-interactions.mjs', args: ['--settings-part=preferences'] },
    { id: 'settings-workspace', script: 'scripts/test-desktop-settings-interactions.mjs', args: ['--settings-part=workspace'] }
  ],
  system: [
    { id: 'support', script: 'scripts/test-desktop-support-interactions.mjs' },
    { id: 'import-history', script: 'scripts/test-desktop-import-history-interactions.mjs' },
    { id: 'autosave', script: 'scripts/test-desktop-editor-autosave-interactions.mjs' },
    { id: 'history-transfer', script: 'scripts/test-desktop-remote-history-interactions.mjs' },
    { id: 'history-budget', script: 'scripts/test-desktop-history-budget.mjs' },
    { id: 'single-instance', script: 'scripts/test-desktop-single-instance-interactions.mjs' },
    { id: 'startup-origin', script: 'scripts/test-desktop-startup-origin-interactions.mjs' },
    { id: 'language', script: 'scripts/test-desktop-language-startup.mjs', tsx: true },
    { id: 'clipboard', script: 'scripts/test-desktop-clipboard-interactions.mjs' },
    { id: 'ai-errors', script: 'scripts/test-desktop-ai-errors.mjs' },
    { id: 'updater', script: 'scripts/test-desktop-updater.mjs' },
    { id: 'image-output', script: 'scripts/test-desktop-image-output.mjs' }
  ]
});

export function assertGroupResults(results, expected) {
  const names = Object.keys(desktopGroups);
  if (results.length !== names.length) throw Error('Missing/extra desktop group evidence');
  for (const group of names) {
    const matches = results.filter(result => result.group === group);
    if (matches.length !== 1) throw Error(`Missing/duplicate group: ${group}`);
    const result = matches[0];
    for (const field of ['sha', 'runId', 'buildDigest', 'contractDigest']) {
      if (!expected[field] || result[field] !== expected[field]) throw Error(`${group}: mismatched ${field}`);
    }
    if (!Number.isSafeInteger(result.attempt) || result.attempt < 1 || result.attempt > expected.attempt) throw Error(`${group}: invalid attempt`);
    if (result.outcome !== 'success' || result.entries.length !== desktopGroups[group].length || result.entries.some((entry, index) => entry.id !== desktopGroups[group][index].id || entry.exitCode !== 0)) throw Error(`${group}: incomplete or unsuccessful coverage`);
  }
  return true;
}
