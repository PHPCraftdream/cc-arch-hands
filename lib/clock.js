// clock.js — the /clock entries of one settings.json: the cah-status statusLine
// and the cah-stamp hooks on Stop and PostToolUse, written in one lock + CAS edit
// so a file never holds half of them. A foreign statusLine is replaced only with
// `force`; a file where `cah probe statusline` is armed is refused, because the
// probe keeps the real statusLine in its backup and would restore an old one.

import { captureRegularFileSnapshot } from './fs-atomic-identity.js';
import { PROBE_NAME, PROBE_SENTINEL } from './probe.js';
import { HOOK_SENTINEL, createHookEditor, hookBinPath } from './sentinel-hooks.js';
import { SettingsFileError, editSettings, parseSettings } from './settings-file.js';

export const STATUS_SENTINEL = 'cah-status:v1';
const CLOCK_NAME = 'clock';
const CLOCK_EVENTS = Object.freeze(['Stop', 'PostToolUse']);
const REFRESH_S = 60;
const MIN_REFRESH_S = 5;

// Seconds between statusLine refreshes; CAH_STATUSLINE_REFRESH_MS is in milliseconds.
export function refreshSeconds(env = process.env) {
  const text = env.CAH_STATUSLINE_REFRESH_MS ?? '';
  const ms = /^\d+$/.test(text) ? Number(text) : 0;
  return ms > 0 && Number.isSafeInteger(ms) ? Math.max(MIN_REFRESH_S, Math.ceil(ms / 1000)) : REFRESH_S;
}

// `binDir` is the folder that holds cah-status.js and cah-stamp.js.
export function clockStatusLine(binDir, env) {
  return {
    type: 'command', command: `node "${hookBinPath(`${binDir}/cah-status.js`)}"`,
    padding: 0, refreshInterval: refreshSeconds(env),
    'cah-sentinel': STATUS_SENTINEL, 'cah-name': CLOCK_NAME,
  };
}

export function clockHooks(binDir) {
  const command = `node "${hookBinPath(`${binDir}/cah-stamp.js`)}"`;
  return Object.fromEntries(CLOCK_EVENTS.map((event) => [event, {
    matcher: '',
    hooks: [{ type: 'command', command, 'cah-sentinel': HOOK_SENTINEL, 'cah-name': CLOCK_NAME }],
  }]));
}

const editorFor = (events) => createHookEditor({ name: CLOCK_NAME, events, wantedFor: clockHooks });
const editor = editorFor(CLOCK_EVENTS);

const tagged = (entry, sentinel, name) => entry?.['cah-sentinel'] === sentinel && entry?.['cah-name'] === name;

// 'disabled' (no statusLine), 'probe', 'foreign', 'stale' (ours, outdated) or 'enabled'.
function lineState(line, wanted) {
  if (line === undefined || line === null) return 'disabled';
  if (tagged(line, PROBE_SENTINEL, PROBE_NAME)) return 'probe';
  if (!tagged(line, STATUS_SENTINEL, CLOCK_NAME)) return 'foreign';
  const current = ['type', 'command', 'refreshInterval'].every((key) => line[key] === wanted[key]);
  return current ? 'enabled' : 'stale';
}

// { statusLine, Stop, PostToolUse }: the state of each piece.
export function readClockState(settingsPath, { binDir, env }) {
  const settings = parseSettings(settingsPath, captureRegularFileSnapshot(settingsPath));
  const hooks = clockHooks(binDir);
  return {
    statusLine: lineState(settings.statusLine, clockStatusLine(binDir, env)),
    ...Object.fromEntries(CLOCK_EVENTS.map((event) => [event, editorFor([event]).state(settings, hooks)])),
  };
}

function refuseProbe(settingsPath) {
  throw new SettingsFileError(settingsPath,
    '`cah probe statusline` is running here; run `cah probe statusline stop` first');
}

function enable(settings, settingsPath, { binDir, env, force }) {
  const wanted = clockStatusLine(binDir, env);
  const before = settings.statusLine;
  const line = lineState(before, wanted);
  if (line === 'probe') refuseProbe(settingsPath);
  if (line === 'foreign' && !force) {
    throw new SettingsFileError(settingsPath,
      `statusLine belongs to another tool (${JSON.stringify(before)}); \`cah clock on --force\` replaces it`);
  }
  const hooks = editor.addOurs(settings, settingsPath, clockHooks(binDir));
  if (line === 'enabled' && hooks === 'already-enabled') return { outcome: 'already-enabled', replaced: null };
  if (line === 'stale') {
    // The other keys of our entry (padding) stay as the user left them.
    settings.statusLine = { ...before, type: wanted.type, command: wanted.command, refreshInterval: wanted.refreshInterval };
  } else if (line !== 'enabled') {
    settings.statusLine = wanted;
  }
  const hadOurs = line === 'enabled' || line === 'stale' || hooks !== 'enabled';
  return { outcome: hadOurs ? 'updated' : 'enabled', replaced: line === 'foreign' ? before : null };
}

function disable(settings, settingsPath) {
  const line = settings.statusLine;
  if (tagged(line, PROBE_SENTINEL, PROBE_NAME)) refuseProbe(settingsPath);
  const ours = tagged(line, STATUS_SENTINEL, CLOCK_NAME);
  if (ours) delete settings.statusLine;
  return editor.stripOurs(settings) || ours ? 'disabled' : null;
}

// action 'enable' → { outcome: 'enabled' | 'updated' | 'already-enabled', replaced },
// `replaced` being the foreign statusLine `force` put aside, else null;
// action 'disable' → { outcome: 'disabled' | 'not-enabled', replaced: null }.
export function updateClock(settingsPath, action, { binDir, env, force = false, lockOptions = {} } = {}) {
  if (action === 'disable') {
    const outcome = editSettings(settingsPath, (settings) => disable(settings, settingsPath),
      { create: false, lockOptions });
    return { outcome: outcome ?? 'not-enabled', replaced: null };
  }
  let result;
  editSettings(settingsPath, (settings) => {
    result = enable(settings, settingsPath, { binDir, env, force });
    return result.outcome === 'already-enabled' ? null : result.outcome;
  }, { create: true, lockOptions });
  return result;
}
