// `cah clock on|off|status` — the cah-status statusLine and the cah-stamp hooks
// in settings.json.

import { dirname } from 'node:path';
import { createHookCommand } from './cli-hook-command.js';
import { readClockState, updateClock } from './clock.js';

function update(settingsPath, action, { binPath, force }) {
  const { outcome, replaced } = updateClock(settingsPath, action, { binDir: dirname(binPath), force });
  return replaced ? `${outcome}; replaced statusLine ${JSON.stringify(replaced)}` : outcome;
}

function readState(settingsPath, binPath) {
  const pieces = readClockState(settingsPath, { binDir: dirname(binPath) });
  return Object.entries(pieces).map(([piece, state]) => `${piece} ${state}`).join(', ');
}

export const cmdClock = createHookCommand({
  name: 'clock', noun: 'hooks', update, readState,
  bins: ['cah-status.js', 'cah-stamp.js'], canForce: true,
});
