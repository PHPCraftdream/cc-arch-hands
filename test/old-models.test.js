import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AllModelCommands, isOlderModel } from '../lib/manifest.js';
import { cliCaller, tempDir } from '../test-support/cli-sandbox.js';

const { call, ok } = cliCaller({ CLAUDE_CONFIG_DIR: '', CCGP_HOME: '' });
const CURRENT = AllModelCommands.filter((mc) => !isOlderModel(mc)).map((mc) => `${mc.name}.md`).sort();
const EVERY = AllModelCommands.map((mc) => `${mc.name}.md`).sort();
const ONLY = ['--only', 'commands,agents'];

function installed(home) {
  const [commands, agents] = ['commands', 'agents']
    .map((kind) => readdirSync(join(home, '.claude', kind)).sort());
  assert.deepEqual(agents, commands);
  return commands;
}

describe('older model generations', () => {
  it('installs only the newest model of each family by default', (t) => {
    const home = tempDir(t, 'cah-old-default');
    ok(home, 'install', ...ONLY);
    assert.deepEqual(installed(home), CURRENT);
    assert.match(call(home, 'doctor').stdout, /mine: 40,/);
  });

  it('adds them with --old-models and removes them on the next plain install', (t) => {
    const home = tempDir(t, 'cah-old-flag');
    assert.match(ok(home, 'install', ...ONLY, '--old-models').stdout, /removes the older models/);
    assert.deepEqual(installed(home), EVERY);
    ok(home, 'install', ...ONLY);
    assert.deepEqual(installed(home), CURRENT);
  });

  it('keeps and refreshes installed ones under replace-old off, reinstall included', (t) => {
    const home = tempDir(t, 'cah-old-keep');
    ok(home, 'replace-old', 'off');
    ok(home, 'install', ...ONLY);
    assert.deepEqual(installed(home), CURRENT, 'off never adds older models by itself');
    ok(home, 'install', ...ONLY, '--old-models');
    ok(home, 'install', ...ONLY);
    assert.deepEqual(installed(home), EVERY);
    ok(home, 'reinstall', ...ONLY);
    assert.deepEqual(installed(home), EVERY);
    ok(home, 'replace-old', 'on');
    ok(home, 'install', ...ONLY);
    assert.deepEqual(installed(home), CURRENT);
  });

  it('refuses an invalid cah.json before writing anything', (t) => {
    const home = tempDir(t, 'cah-old-broken');
    ok(home, 'replace-old', 'off');
    writeFileSync(join(home, '.claude', 'cah.json'), '{');
    const result = call(home, 'install', ...ONLY);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /invalid JSON/);
    assert.equal(existsSync(join(home, '.claude', 'commands')), false);
  });

  it('keeps a skills-only run working beside an invalid cah.json', (t) => {
    const home = tempDir(t, 'cah-old-skills');
    ok(home, 'replace-old', 'off');
    writeFileSync(join(home, '.claude', 'cah.json'), '{');
    ok(home, 'install', '--only', 'clock');
  });

  it('decides per directory: agents kept under off do not bring older commands', (t) => {
    const home = tempDir(t, 'cah-old-per-dir');
    ok(home, 'replace-old', 'off');
    ok(home, 'install', '--only', 'agents', '--old-models');
    ok(home, 'install', ...ONLY);
    assert.deepEqual(readdirSync(join(home, '.claude', 'agents')).sort(), EVERY);
    assert.deepEqual(readdirSync(join(home, '.claude', 'commands')).sort(), CURRENT);
  });

  it('never touches a foreign file under an older name, and doctor reports only that one', (t) => {
    const home = tempDir(t, 'cah-old-foreign');
    mkdirSync(join(home, '.claude', 'commands'), { recursive: true });
    const foreign = join(home, '.claude', 'commands', 'o1h.md');
    writeFileSync(foreign, 'mine, not cah\n');
    ok(home, 'install', ...ONLY);
    assert.equal(readFileSync(foreign, 'utf8'), 'mine, not cah\n');
    const doctor = call(home, 'doctor');
    assert.equal(doctor.status, 2);
    assert.match(doctor.stdout, /mine: 40, legacy: 0, foreign: 1, missing: (\d+)/);
    const without = Number(/missing: (\d+)/.exec(doctor.stdout)[1]);
    rmSync(foreign);
    assert.equal(Number(/missing: (\d+)/.exec(call(home, 'doctor').stdout)[1]), without,
      'the foreign file does not make its whole generation count as missing');
  });

  it('counts a gap among installed older models as missing', (t) => {
    const home = tempDir(t, 'cah-old-gap');
    ok(home, 'install', ...ONLY, '--old-models');
    const before = Number(/missing: (\d+)/.exec(call(home, 'doctor').stdout)[1]);
    rmSync(join(home, '.claude', 'commands', 'o1h.md'));
    assert.match(call(home, 'doctor').stdout, new RegExp(`missing: ${before + 1} `));
  });

  it('uninstall removes the older models under either setting', (t) => {
    for (const setting of ['on', 'off']) {
      const home = tempDir(t, `cah-old-uninstall-${setting}`);
      ok(home, 'replace-old', setting);
      ok(home, 'install', ...ONLY, '--old-models');
      ok(home, 'uninstall', ...ONLY);
      assert.deepEqual(installed(home), [], setting);
    }
  });

  it('does not take --old-models on uninstall', (t) => {
    const home = tempDir(t, 'cah-old-flag-uninstall');
    assert.equal(call(home, 'uninstall', '--old-models').status, 2);
  });

  it('switches off and on, says which, and keeps the other keys of cah.json', (t) => {
    const home = tempDir(t, 'cah-old-switch');
    mkdirSync(join(home, '.claude'), { recursive: true });
    const config = join(home, '.claude', 'cah.json');
    writeFileSync(config, JSON.stringify({ other: 1 }));
    assert.match(ok(home, 'replace-old', 'off').stdout, /^replace-old: off [\s\S]*kept and refreshed[\s\S]*cah install/);
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { other: 1, replaceOldModels: false });
    assert.match(ok(home, 'replace-old', 'status').stdout, /^replace-old: off /);
    assert.match(ok(home, 'replace-old', 'on').stdout, /^replace-old: on [\s\S]*only the newest/);
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { other: 1, replaceOldModels: true });
  });

  it('status writes nothing', (t) => {
    const home = tempDir(t, 'cah-old-status');
    ok(home, 'replace-old', 'status');
    assert.equal(existsSync(join(home, '.claude', 'cah.json')), false);
  });

  it('rejects anything but on, off and status', (t) => {
    const home = tempDir(t, 'cah-old-args');
    assert.equal(call(home, 'replace-old').status, 2);
    assert.equal(call(home, 'replace-old', 'yes').status, 2);
    assert.match(ok(home, 'replace-old', 'status').stdout, /^replace-old: on /);
  });
});
