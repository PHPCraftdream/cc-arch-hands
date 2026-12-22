// `cah clock on|off|status`: the statusLine and stamp hooks in settings.json.
// The bins themselves are covered by clock.test.js and stamp.test.js.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clockHooks, clockStatusLine, readClockState, refreshSeconds, updateClock } from '../lib/clock.js';
import { disableProbe, enableProbe } from '../lib/probe.js';
import { SettingsBusyError, SettingsFileError, UNSAFE_SHELL_CHARS } from '../lib/settings-file.js';
import { updateNobg } from '../lib/nobg.js';
import { updateRewake } from '../lib/rewake.js';
import { acquireSettingsLock, releaseSettingsLock } from '../lib/settings-lock.js';
import { cliCaller, tempDir } from '../test-support/cli-sandbox.js';

const BIN_DIR = 'C:/Users/me/.claude/cah-bin/bin';
const OPTIONS = { binDir: BIN_DIR, env: {} };
const FOREIGN_LINE = { type: 'command', command: 'my-own-bar' };
const FOREIGN_HOOK = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const on = (path, extra = {}) => updateClock(path, 'enable', { ...OPTIONS, ...extra });
const off = (path) => updateClock(path, 'disable');
const state = (path) => readClockState(path, OPTIONS);
const states = (statusLine, Stop, PostToolUse) => ({ statusLine, Stop, PostToolUse });
// Our hooks as they sit in settings.json: an array of matcher entries per event.
const savedHooks = () => Object.fromEntries(Object.entries(clockHooks(BIN_DIR)).map(([event, entry]) => [event, [entry]]));

function settingsFile(t, value) {
  const path = join(tempDir(t, 'cah-clock-set'), 'settings.json');
  if (value !== undefined) writeJson(path, value);
  return path;
}

describe('clock refresh interval', () => {
  it('is 60 seconds, or CAH_STATUSLINE_REFRESH_MS rounded up to at least 5 seconds', () => {
    for (const [text, seconds] of [
      [undefined, 60], ['', 60], ['0', 60], ['-5000', 60], ['1.5', 60], ['10s', 60],
      ['99999999999999999999', 60], ['1', 5], ['5000', 5], ['5001', 6], ['60000', 60], ['90000', 90],
    ]) {
      assert.equal(refreshSeconds({ CAH_STATUSLINE_REFRESH_MS: text }), seconds, String(text));
    }
  });
});

describe('clock settings wiring', () => {
  it('writes all three pieces, keeps foreign hooks, and removes only its own', (t) => {
    const before = { model: 'x', hooks: { Stop: [FOREIGN_HOOK], PreToolUse: [FOREIGN_HOOK] } };
    const path = settingsFile(t, before);

    assert.deepEqual(state(path), states('disabled', 'disabled', 'disabled'));
    assert.deepEqual(on(path), { outcome: 'enabled', replaced: null });
    assert.deepEqual(state(path), states('enabled', 'enabled', 'enabled'));

    const hooks = clockHooks(BIN_DIR);
    assert.deepEqual(readJson(path), {
      model: 'x',
      hooks: { Stop: [FOREIGN_HOOK, hooks.Stop], PreToolUse: [FOREIGN_HOOK], PostToolUse: [hooks.PostToolUse] },
      statusLine: {
        type: 'command', command: `node "${BIN_DIR}/cah-status.js"`, padding: 0, refreshInterval: 60,
        'cah-sentinel': 'cah-status:v1', 'cah-name': 'clock',
      },
    });
    assert.equal(hooks.Stop.hooks[0].command, `node "${BIN_DIR}/cah-stamp.js"`);

    const text = readFileSync(path, 'utf8');
    assert.equal(on(path).outcome, 'already-enabled');
    assert.equal(readFileSync(path, 'utf8'), text);

    assert.equal(off(path).outcome, 'disabled');
    assert.deepEqual(readJson(path), before);
    assert.equal(off(path).outcome, 'not-enabled');
  });

  it('creates a missing file on enable, never on disable, and keeps an emptied one', (t) => {
    const path = join(tempDir(t, 'cah-clock-new'), 'new', 'settings.json');
    assert.equal(off(path).outcome, 'not-enabled');
    assert.equal(existsSync(path), false);
    assert.deepEqual(state(path), states('disabled', 'disabled', 'disabled'));
    assert.equal(on(path).outcome, 'enabled');
    assert.equal(off(path).outcome, 'disabled');
    assert.deepEqual(readJson(path), {});
  });

  it('migrates bare names, another home and a millisecond interval, and keeps the padding', (t) => {
    const oldHook = { matcher: '', hooks: [{ type: 'command', command: 'cah-stamp', 'cah-sentinel': 'cah-hook:v1', 'cah-name': 'clock' }] };
    const path = settingsFile(t, {
      statusLine: { ...clockStatusLine('D:/old/bin', {}), command: 'cah-status', refreshInterval: 60000, padding: 2 },
      hooks: { Stop: [oldHook] },
    });
    assert.deepEqual(state(path), states('stale', 'stale', 'disabled'));
    assert.deepEqual(on(path), { outcome: 'updated', replaced: null });
    const saved = readJson(path);
    assert.deepEqual(saved.statusLine, { ...clockStatusLine(BIN_DIR, {}), padding: 2 });
    assert.deepEqual(saved.hooks, savedHooks());

    assert.equal(on(path, { binDir: 'D:/other/bin' }).outcome, 'updated');
    assert.equal(readJson(path).hooks.Stop.length, 1, 'a moved bin replaces the hook, never adds a second');
  });

  it('completes a file that holds only some of the pieces', (t) => {
    const path = settingsFile(t, { statusLine: clockStatusLine(BIN_DIR, {}) });
    assert.equal(on(path).outcome, 'updated');
    assert.deepEqual(state(path), states('enabled', 'enabled', 'enabled'));
    const hooksOnly = settingsFile(t, { hooks: savedHooks() });
    assert.equal(on(hooksOnly).outcome, 'updated');
    assert.deepEqual(state(hooksOnly), states('enabled', 'enabled', 'enabled'));
  });

  it('writes nothing over a foreign statusLine without force, and returns it with force', (t) => {
    const path = settingsFile(t, { statusLine: FOREIGN_LINE });
    const text = readFileSync(path, 'utf8');
    assert.equal(state(path).statusLine, 'foreign');
    assert.throws(() => on(path), (error) => error instanceof SettingsFileError
      && error.message.includes('--force') && error.message.includes('my-own-bar'));
    assert.equal(readFileSync(path, 'utf8'), text, 'no hooks either');

    assert.deepEqual(on(path, { force: true }), { outcome: 'enabled', replaced: FOREIGN_LINE });
    assert.deepEqual(state(path), states('enabled', 'enabled', 'enabled'));
    assert.deepEqual(on(path, { force: true }), { outcome: 'already-enabled', replaced: null });
  });

  it('disable leaves a foreign statusLine and still removes our hooks', (t) => {
    const path = settingsFile(t, { statusLine: FOREIGN_LINE, hooks: savedHooks() });
    assert.equal(off(path).outcome, 'disabled');
    assert.deepEqual(readJson(path), { statusLine: FOREIGN_LINE });
    assert.equal(off(path).outcome, 'not-enabled');
  });

  it('refuses a file where the probe is armed, and works again after the probe stops', (t) => {
    const path = settingsFile(t);
    const dir = join(path, '..');
    const probe = { settingsPath: path, backupPath: join(dir, 'backup.json'), logPath: join(dir, 'probe.log') };
    on(path);
    enableProbe({ ...probe, probeBinAbsPath: `${BIN_DIR}/cah-status-probe.js` });
    const text = readFileSync(path, 'utf8');
    assert.equal(state(path).statusLine, 'probe');
    for (const run of [() => on(path), () => on(path, { force: true }), () => off(path)]) {
      assert.throws(run, /cah probe statusline stop/);
    }
    assert.equal(readFileSync(path, 'utf8'), text);
    disableProbe(probe);
    assert.deepEqual(state(path), states('enabled', 'enabled', 'enabled'));
    assert.equal(off(path).outcome, 'disabled');
  });

  it('refuses invalid JSON and malformed hooks without touching the file', (t) => {
    const path = settingsFile(t);
    for (const text of ['{ nope', '[]', '{"hooks":[]}', '{"hooks":{"Stop":{}}}']) {
      writeFileSync(path, text);
      assert.throws(() => on(path), SettingsFileError, text);
      assert.equal(readFileSync(path, 'utf8'), text);
    }
    assert.deepEqual(readdirSync(join(path, '..')), ['settings.json'], 'no lock or temp file is left');
  });

  it('refuses a bin path a shell would interpret, accepts plain characters', (t) => {
    const path = settingsFile(t, {});
    for (const char of ['"', '`', '$', '&', '<', '>', '|', ';', '^', '!', '%', '\n']) {
      assert.equal(UNSAFE_SHELL_CHARS.test(char), true, JSON.stringify(char));
      assert.throws(() => on(path, { binDir: `C:/Users/a${char}b/bin` }), SettingsFileError, JSON.stringify(char));
    }
    for (const char of ['(', ')', ' ', '-', '_', '.', ',', "'", '+', '=', '@', '#']) {
      assert.equal(UNSAFE_SHELL_CHARS.test(char), false, JSON.stringify(char));
    }
    assert.deepEqual(readJson(path), {});
  });

  it('turns backslashes into slashes, and the command runs through the platform shell', (t) => {
    const binDir = join(tempDir(t, 'cah-clock-shell'), 'user home (ok)', 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'cah-status.js'), "process.stdout.write('CLOCK_OK');\n");
    const { command } = clockStatusLine(binDir, {});
    if (process.platform === 'win32') assert.equal(command.includes('\\'), false);
    const shell = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command],
        { encoding: 'utf8', windowsVerbatimArguments: true })
      : spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
    assert.equal(shell.status, 0, shell.stderr);
    assert.equal(shell.stdout, 'CLOCK_OK');
  });

  it('keeps a CRLF file CRLF', (t) => {
    const path = settingsFile(t);
    writeFileSync(path, '{\r\n  "model": "x"\r\n}\r\n');
    on(path);
    assert.equal(readFileSync(path, 'utf8').replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  });

  it('writes nothing while another settings command holds the lock', (t) => {
    const path = settingsFile(t, { model: 'x' });
    const handle = acquireSettingsLock(path);
    try {
      assert.throws(() => on(path, { lockOptions: { deadlineMs: 0 } }), SettingsBusyError);
      assert.deepEqual(readJson(path), { model: 'x' });
    } finally {
      releaseSettingsLock(handle);
    }
    assert.equal(on(path).outcome, 'enabled');
  });

  it('shares a file with rewake and nobg: each removes only its own hooks', (t) => {
    const path = settingsFile(t, {});
    updateRewake(path, 'enable', { binPath: `${BIN_DIR}/cah-rewake.js` });
    updateNobg(path, 'enable', { binPath: `${BIN_DIR}/cah-nobg.js` });
    const others = readJson(path);
    on(path);
    assert.equal(updateRewake(path, 'enable', { binPath: `${BIN_DIR}/cah-rewake.js` }), 'already-enabled');
    off(path);
    assert.deepEqual(readJson(path), others);
  });
});

describe('cah clock', () => {
  function sandbox(t) {
    const dir = tempDir(t, 'cah-clock-cli');
    const home = join(dir, 'home');
    const profile = join(dir, 'ccgp', 'claude', 'work');
    const project = join(dir, 'project');
    for (const folder of [home, profile, join(project, '.claude')]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(profile, '.ccgp-mirror.ktav'), 'files: []\n');
    const { call } = cliCaller({
      CCGP_HOME: join(dir, 'ccgp'), CLAUDE_CONFIG_DIR: '', CAH_STATUSLINE_REFRESH_MS: '',
    });
    const binDir = join(home, '.claude', 'cah-bin', 'bin');
    return {
      binDir,
      run: (...args) => call(home, 'clock', ...args),
      addBins: (...names) => {
        mkdirSync(binDir, { recursive: true });
        for (const name of names) writeFileSync(join(binDir, name), '// placeholder\n');
      },
      globalFile: join(home, '.claude', 'settings.json'),
      profileFile: join(profile, 'settings.json'),
      projectFile: join(project, '.claude', 'settings.json'),
      project,
      stateOf: (path) => readClockState(path, { binDir, env: {} }),
    };
  }
  const ALL_ON = states('enabled', 'enabled', 'enabled');
  const ALL_OFF = states('disabled', 'disabled', 'disabled');

  it('needs both bins before it writes', (t) => {
    const box = sandbox(t);
    box.addBins('cah-status.js');
    const missing = box.run('on');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /cah-stamp\.js is missing; run `cah install --only bins`/);
    assert.equal(existsSync(box.globalFile), false);
  });

  it('global scope covers ~/.claude and every ccgp profile; --cwd only the project', (t) => {
    const box = sandbox(t);
    box.addBins('cah-status.js', 'cah-stamp.js');

    const enabled = box.run('on');
    assert.equal(enabled.status, 0, enabled.stderr);
    assert.match(enabled.stdout, /^global \(.*\): enabled$/m);
    assert.match(enabled.stdout, /^ccgp profile work \(.*\): enabled$/m);
    assert.deepEqual(box.stateOf(box.globalFile), ALL_ON);
    assert.deepEqual(box.stateOf(box.profileFile), ALL_ON);
    assert.equal(existsSync(box.projectFile), false);

    const local = box.run('on', '--cwd', box.project);
    assert.equal(local.status, 0, local.stderr);
    assert.match(local.stdout, /^project \(.*\): enabled$/m);

    const status = box.run('status');
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /^global \(.*\): statusLine enabled, Stop enabled, PostToolUse enabled$/m);

    const disabled = box.run('off');
    assert.equal(disabled.status, 0, disabled.stderr);
    assert.deepEqual(box.stateOf(box.globalFile), ALL_OFF);
    assert.deepEqual(box.stateOf(box.profileFile), ALL_OFF);
    assert.deepEqual(box.stateOf(box.projectFile), ALL_ON, 'the project keeps its own setting');
    assert.equal(box.run('off', '--cwd', box.project).status, 0);
    assert.deepEqual(box.stateOf(box.projectFile), ALL_OFF);
  });

  it('exits 1 on a foreign statusLine, still serves the other files, and --force prints the old entry', (t) => {
    const box = sandbox(t);
    box.addBins('cah-status.js', 'cah-stamp.js');
    writeJson(box.globalFile, { statusLine: FOREIGN_LINE });

    const refused = box.run('on');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^global: .*belongs to another tool.*my-own-bar.*--force/m);
    assert.deepEqual(readJson(box.globalFile), { statusLine: FOREIGN_LINE });
    assert.deepEqual(box.stateOf(box.profileFile), ALL_ON);

    const forced = box.run('on', '--force');
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(forced.stdout.includes(`replaced statusLine ${JSON.stringify(FOREIGN_LINE)}`), forced.stdout);
    assert.deepEqual(box.stateOf(box.globalFile), ALL_ON);
  });

  it('rejects unknown actions and flags that do not fit', (t) => {
    const box = sandbox(t);
    assert.equal(box.run().status, 2);
    assert.equal(box.run('--help').status, 0);
    assert.equal(box.run('sideways').status, 2);
    assert.equal(box.run('on', '--global', '--local').status, 2);
    for (const action of ['off', 'status']) {
      const result = box.run(action, '--force');
      assert.equal(result.status, 2);
      assert.match(result.stderr, /--force works only with `on`/);
    }
  });
});

describe('the /clock skill', () => {
  it('only runs `cah clock`, and asks before --force', () => {
    const text = readFileSync(new URL('../templates/skills/clock/SKILL.md', import.meta.url), 'utf8');
    for (const command of [
      'cah clock on', 'cah clock on --cwd "<cwd>"', 'cah clock off', 'cah clock off --cwd "<cwd>"',
      'cah clock status', 'cah clock status --cwd "<cwd>"',
    ]) assert.ok(text.includes(`| \`${command}\``), command);
    assert.match(text, /Never use `--force` without that answer/);
    assert.match(text, /Never edit `settings\.json` by hand/);
    assert.doesNotMatch(text, /owner\.json|JSON\.stringify/, 'the write protocol lives in the code');
  });
});
