// old-models.js — which model commands and agents a directory gets. The older
// generations (f1*, o1*, s1*, h1*, …) come only on request; the saved
// `replaceOldModels` setting (default true) decides what an install does with
// the ones already there.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { AllModelCommands, isOlderModel } from './manifest.js';
import { classifyContent, Ownership } from './sentinel.js';
import { captureRegularFileSnapshot } from './fs-atomic-identity.js';
import { editSettings, parseSettings } from './settings-file.js';

export const REPLACE_KEY = 'replaceOldModels';

export const configPath = (home = homedir()) => join(home, '.claude', 'cah.json');

export function replacesOldModels(path = configPath()) {
  return parseSettings(path, captureRegularFileSnapshot(path))[REPLACE_KEY] !== false;
}

export function setReplacesOldModels(value, path = configPath()) {
  return editSettings(path, (settings) => {
    if (settings[REPLACE_KEY] === value) return null;
    settings[REPLACE_KEY] = value;
    return 'saved';
  }, { create: true });
}

// Whether `dir` holds an older-generation file of ours.
export function hasOldModels(dir, set) {
  return AllModelCommands.filter(isOlderModel).some(({ name }) => {
    const { present, content } = captureRegularFileSnapshot(join(dir, `${name}.md`));
    const owner = classifyContent(present, content, set);
    return owner === Ownership.mine || owner === Ownership.legacy;
  });
}

// The entries `dir` should hold after an install; the leaf writer prunes the rest.
// `keepOldDirs`: dirs that held older models before a reinstall emptied them.
export function modelsFor(dir, set, { oldModels = false, keepOldDirs = null } = {}) {
  const all = oldModels || keepOldDirs?.has(dir) || (!replacesOldModels() && hasOldModels(dir, set));
  return all ? AllModelCommands : AllModelCommands.filter((mc) => !isOlderModel(mc));
}
