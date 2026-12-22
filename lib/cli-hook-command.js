// The shared body of `cah <name> on|off|status` for a feature that is one
// sentinel-tagged hook set of companion bins in settings.json (`cah rewake`,
// `cah nobg`, `cah clock`). Global scope covers ~/.claude/settings.json and every ccgp
// profile (ccgp copies settings.json into a profile only when it starts, so
// writing it here spares the restart); --local/--cwd cover one project's.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Scope } from './scope.js';
import { settingsTargets } from './settings-targets.js';

const ACTIONS = { on: 'enable', off: 'disable', status: 'status' };

// `noun` is 'hook' or 'hooks'; `statusFooter(binDir)` is extra text for `status`;
// `bins` are the bins the feature needs, the first one passed on as `binPath`;
// `canForce` adds `on --force`.
export function createHookCommand({
  name, noun, update, readState, statusFooter = null, bins = [`cah-${name}.js`], canForce = false,
}) {
  const usage = `Usage:\n  cah ${name} ${canForce ? 'on [--force]|off|status' : 'on|off|status'} [--global|--local] [--cwd PATH]\n`;
  const pronoun = noun === 'hook' ? 'it' : 'them';

  return function run(rest) {
    if (rest.length === 0 || rest[0] === '-h' || rest[0] === '--help') {
      process.stdout.write(usage);
      return rest.length === 0 ? 2 : 0;
    }
    const action = ACTIONS[rest[0]];
    if (!action) {
      process.stderr.write(`cah ${name}: unknown action "${rest[0]}" (on|off|status)\n${usage}`);
      return 2;
    }
    let list;
    let force;
    try {
      const { values } = parseArgs({
        args: rest.slice(1), strict: true, allowPositionals: false,
        options: {
          global: { type: 'boolean', default: false },
          local: { type: 'boolean', default: false },
          cwd: { type: 'string', default: '' },
          ...(canForce ? { force: { type: 'boolean', default: false } } : {}),
        },
      });
      force = values.force === true;
      if (force && action !== 'enable') throw new Error('--force works only with `on`');
      list = settingsTargets(values);
    } catch (error) {
      process.stderr.write(`cah ${name}: ${error.message}\n`);
      return 2;
    }

    const binDir = new Scope({ global: true }).resolveBinDir();
    const binPaths = bins.map((bin) => join(binDir, 'bin', bin));
    const binPath = binPaths[0];
    const missing = binPaths.find((path) => !existsSync(path));
    if (action !== 'disable' && missing) {
      process.stderr.write(`cah ${name}: ${missing} is missing; run \`cah install --only bins\` first.\n`);
      return 1;
    }

    let failed = false;
    for (const target of list) {
      try {
        const outcome = action === 'status'
          ? readState(target.settingsPath, binPath)
          : update(target.settingsPath, action, { binPath, force });
        process.stdout.write(`${target.label} (${target.settingsPath}): ${outcome}\n`);
      } catch (error) {
        failed = true;
        process.stderr.write(`${target.label}: ${error.message}\n`);
      }
    }
    if (action === 'status') {
      if (statusFooter) process.stdout.write(statusFooter(binDir));
    } else if (!failed) {
      process.stdout.write(`New sessions pick the ${noun} up; restart a running session if /hooks does not list ${pronoun}.\n`);
    }
    return failed ? 1 : 0;
  };
}
