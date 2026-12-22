// sentinel-hooks.js — add, update and remove a cah-owned set of hooks in one
// settings.json. Our hooks carry the cah-hook:v1 sentinel and a cah-name, or, when
// a rewrite of the file dropped those keys, run our bin from cah-bin; every other
// hook is left exactly as it is. Writers share settings.json.lock with the
// other cah settings commands and `cah probe`, and publish through an atomic
// compare-and-swap, so a concurrent edit is refused instead of overwritten.
// Used by `cah rewake`, `cah nobg` and `cah clock`.

import { captureRegularFileSnapshot } from './fs-atomic-identity.js';
import { writeFileAtomic } from './fsutil.js';
import { withSettingsLock } from './settings-lock.js';
import {
  SettingsBusyError, SettingsFileError, UNSAFE_SHELL_CHARS, isPlainObject, parseSettings, settingsText,
} from './settings-file.js';

export const HOOK_SENTINEL = 'cah-hook:v1';

const OWN_COMMAND = /^node(?:\.exe)? (?:"[^"]*\/cah-bin\/bin\/([\w-]+)\.js"|[^"\s]*\/cah-bin\/bin\/([\w-]+)\.js)(?: [\w-]+)*$/;

// Whether a hook or statusLine entry is ours: by its two marker keys, or, for an
// entry with neither (a rewrite of settings.json by another program can drop
// them), by a command that only runs `bin` (no `.js`) from a cah-bin folder.
// A command with anything added (a pipe, a second command) is the user's.
export function isOwnEntry(entry, { sentinel, name, bin }) {
  if (!isPlainObject(entry)) return false;
  if (entry['cah-sentinel'] !== undefined || entry['cah-name'] !== undefined) {
    return entry['cah-sentinel'] === sentinel && entry['cah-name'] === name;
  }
  const match = typeof entry.command === 'string' && entry.command.replace(/\\/g, '/').match(OWN_COMMAND);
  return !!match && (match[1] ?? match[2]) === bin;
}

// A hook without its marker keys and key order: what makes it work.
function working(hook) {
  const { 'cah-sentinel': sentinel, 'cah-name': name, ...rest } = hook;
  return JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
}

// The bin path as it goes into a hook command: forward slashes, no shell syntax.
export function hookBinPath(binPath) {
  const path = String(binPath).replace(/\\/g, '/');
  if (UNSAFE_SHELL_CHARS.test(path)) {
    throw new SettingsFileError(path, 'the bin path holds characters a shell would interpret');
  }
  return path;
}

// `name` is the cah-name of the hooks, `bin` the bin they run (no `.js`);
// `events` the hook events they sit under;
// `wantedFor(binPath)` returns { [event]: { matcher, hooks: [one hook] } }.
export function createHookEditor({ name, bin, events, wantedFor }) {
  const isOurs = (hook) => isOwnEntry(hook, { sentinel: HOOK_SENTINEL, name, bin });

  function ourHooks(settings, event) {
    const entries = isPlainObject(settings.hooks) && Array.isArray(settings.hooks[event])
      ? settings.hooks[event] : [];
    return entries.flatMap((entry) => (Array.isArray(entry?.hooks) ? entry.hooks.filter(isOurs) : []));
  }

  // The matchers of the entries that hold our hooks under `event`.
  function ourMatchers(settings, event) {
    const entries = isPlainObject(settings.hooks) && Array.isArray(settings.hooks[event])
      ? settings.hooks[event] : [];
    return entries.filter((entry) => Array.isArray(entry?.hooks) && entry.hooks.some(isOurs))
      .map((entry) => entry.matcher ?? '');
  }

  // 'enabled' (all hooks once, current command and matcher), 'stale' (ours, but
  // outdated, incomplete or doubled) or 'disabled' (none of ours).
  function state(settings, wanted) {
    const found = events.map((event) => ourHooks(settings, event));
    if (found.every((hooks) => hooks.length === 0)) return 'disabled';
    const current = events.every((event, i) => found[i].length === 1
      && working(found[i][0]) === working(wanted[event].hooks[0])
      && ourMatchers(settings, event).every((matcher) => matcher === (wanted[event].matcher ?? '')));
    return current ? 'enabled' : 'stale';
  }

  // Drops our hooks, then any matcher entry, event array and hooks object left empty.
  function stripOurs(settings) {
    if (!isPlainObject(settings.hooks)) return 0;
    let removed = 0;
    for (const event of events) {
      const entries = settings.hooks[event];
      if (!Array.isArray(entries)) continue;
      const kept = [];
      for (const entry of entries) {
        if (!Array.isArray(entry?.hooks) || !entry.hooks.some(isOurs)) { kept.push(entry); continue; }
        const hooks = entry.hooks.filter((hook) => !isOurs(hook));
        removed += entry.hooks.length - hooks.length;
        if (hooks.length) kept.push({ ...entry, hooks });
      }
      if (kept.length) settings.hooks[event] = kept;
      else delete settings.hooks[event];
    }
    if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
    return removed;
  }

  // Puts the wanted hooks in place of ours: 'already-enabled', 'updated' or 'enabled'.
  function addOurs(settings, settingsPath, wanted) {
    if (state(settings, wanted) === 'enabled') return 'already-enabled';
    if (settings.hooks !== undefined && !isPlainObject(settings.hooks)) {
      throw new SettingsFileError(settingsPath, '"hooks" is not an object');
    }
    for (const event of events) {
      const entries = settings.hooks?.[event];
      if (entries !== undefined && !Array.isArray(entries)) {
        throw new SettingsFileError(settingsPath, `"hooks.${event}" is not an array`);
      }
    }
    const outcome = stripOurs(settings) ? 'updated' : 'enabled';
    settings.hooks ??= {};
    for (const event of events) (settings.hooks[event] ??= []).push(wanted[event]);
    return outcome;
  }

  function read(settingsPath, binPath) {
    const snapshot = captureRegularFileSnapshot(settingsPath);
    if (!snapshot.present) return 'disabled';
    return state(parseSettings(settingsPath, snapshot), wantedFor(binPath));
  }

  // action 'enable' → 'enabled' | 'updated' | 'already-enabled';
  // action 'disable' → 'disabled' | 'not-enabled'.
  function update(settingsPath, action, { binPath, lockOptions = {} } = {}) {
    const wanted = action === 'enable' ? wantedFor(binPath) : null;
    const result = withSettingsLock(settingsPath, () => {
      const snapshot = captureRegularFileSnapshot(settingsPath);
      if (action === 'disable' && !snapshot.present) return 'not-enabled';
      const settings = parseSettings(settingsPath, snapshot);
      let outcome;
      if (action === 'enable') {
        outcome = addOurs(settings, settingsPath, wanted);
        if (outcome === 'already-enabled') return outcome;
      } else {
        if (!stripOurs(settings)) return 'not-enabled';
        outcome = 'disabled';
      }
      writeFileAtomic(settingsPath, settingsText(settings, snapshot), {
        expectedDestination: snapshot.expectedDestination,
      });
      return outcome;
    }, lockOptions);
    if (!result.ok) throw new SettingsBusyError(settingsPath);
    return result.value;
  }

  // state, addOurs and stripOurs work on a parsed settings object, for a feature
  // that edits more than hooks in the same write.
  return { read, update, state, addOurs, stripOurs };
}
