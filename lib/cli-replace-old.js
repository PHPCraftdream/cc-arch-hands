// `cah replace-old on|off|status` — whether an install removes the commands and
// agents of older model generations (on, the default) or keeps them refreshed.

import { configPath, replacesOldModels, setReplacesOldModels } from './old-models.js';

export function cmdReplaceOld(rest) {
  const [action, ...extra] = rest;
  if (!['on', 'off', 'status'].includes(action) || extra.length > 0) {
    process.stderr.write('cah replace-old: expected exactly one of on, off, status\n');
    return 2;
  }
  try {
    if (action !== 'status') setReplacesOldModels(action === 'on');
    const on = replacesOldModels();
    process.stdout.write(`replace-old: ${on ? 'on' : 'off'} (${configPath()})\n`);
    process.stdout.write(on
      ? '  an install keeps only the newest models and removes older commands and agents\n'
      : '  older commands and agents, once installed, are kept and refreshed\n');
    if (action !== 'status') process.stdout.write("  run 'cah install' to apply\n");
  } catch (e) {
    process.stderr.write(`cah replace-old: ${e.message}\n`);
    return 1;
  }
  return 0;
}
