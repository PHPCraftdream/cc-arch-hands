// Regression: a settings.json that lost the cah-sentinel and cah-name keys (seen
// in a real ~/.claude/settings.json and two ccgp profiles). Every settings command
// must still recognise its own entries, clean up doubled hooks, and keep its hands
// off commands that only look similar.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_HOOK, readWatchState, updateWatch } from '../lib/checkpoint-watch.js';
import { clockHooks, clockStatusLine, readClockState, updateClock } from '../lib/clock.js';
import { nobgHooks, readNobgState, updateNobg } from '../lib/nobg.js';
import { ProbeAlreadyActiveError, disableProbe, enableProbe, probeStatus } from '../lib/probe.js';
import { readRewakeState, rewakeHooks, updateRewake } from '../lib/rewake.js';
import { HOOK_SENTINEL, isOwnEntry } from '../lib/sentinel-hooks.js';
import { cliCaller, tempDir } from '../test-support/cli-sandbox.js';

const BIN_DIR = 'C:/Users/me/.claude/cah-bin/bin';
const CLOCK = { binDir: BIN_DIR, env: {} };
const ALL_ON = { statusLine: 'enabled', Stop: 'enabled', PostToolUse: 'enabled' };

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// The value without marker keys, at any depth; `sorted` also orders the keys, as ccgp's copy does.
function unmarked(value, sorted = false) {
  if (Array.isArray(value)) return value.map((item) => unmarked(item, sorted));
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).filter(([key]) => key !== 'cah-sentinel' && key !== 'cah-name');
  if (sorted) entries.sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, item]) => [key, unmarked(item, sorted)]));
}
const dropMarkers = (path, sorted) => {
  writeJson(path, unmarked(readJson(path), sorted));
  assert.doesNotMatch(readFileSync(path, 'utf8'), /cah-sentinel|cah-name/);
};
const settingsFile = (t) => join(tempDir(t, 'cah-unmarked'), 'settings.json');

const FEATURES = [
  {
    name: 'nobg', hooks: nobgHooks(`${BIN_DIR}/cah-nobg.js`), on: 'enabled', offState: 'disabled',
    enable: (path, dir = BIN_DIR) => updateNobg(path, 'enable', { binPath: `${dir}/cah-nobg.js` }),
    disable: (path) => updateNobg(path, 'disable'),
    read: (path) => readNobgState(path, `${BIN_DIR}/cah-nobg.js`),
  },
  {
    name: 'rewake', hooks: rewakeHooks(`${BIN_DIR}/cah-rewake.js`), on: 'enabled', offState: 'disabled',
    enable: (path, dir = BIN_DIR) => updateRewake(path, 'enable', { binPath: `${dir}/cah-rewake.js` }),
    disable: (path) => updateRewake(path, 'disable'),
    read: (path) => readRewakeState(path, `${BIN_DIR}/cah-rewake.js`),
  },
  {
    name: 'clock', hooks: clockHooks(BIN_DIR), on: ALL_ON,
    offState: { statusLine: 'disabled', Stop: 'disabled', PostToolUse: 'disabled' },
    enable: (path, dir = BIN_DIR) => updateClock(path, 'enable', { binDir: dir, env: {} }).outcome,
    disable: (path) => updateClock(path, 'disable').outcome,
    read: (path) => readClockState(path, CLOCK),
  },
];

describe('entries without marker keys', () => {
  for (const { name, hooks, on, offState, enable, disable, read } of FEATURES) {
    for (const sorted of [false, true]) {
      it(`${name}: still enabled, enabling again changes nothing, off removes them${sorted ? ' (keys reordered)' : ''}`, (t) => {
        const path = settingsFile(t);
        writeJson(path, { model: 'x' });
        enable(path);
        dropMarkers(path, sorted);
        assert.deepEqual(read(path), on);
        const text = readFileSync(path, 'utf8');
        assert.equal(enable(path), 'already-enabled');
        assert.equal(readFileSync(path, 'utf8'), text);
        assert.equal(disable(path), 'disabled');
        assert.deepEqual(readJson(path), { model: 'x' });
      });
    }

    it(`${name}: on replaces doubled hooks with one, off removes them all`, (t) => {
      const path = settingsFile(t);
      enable(path);
      const settings = unmarked(readJson(path));
      // An unmarked copy next to an unmarked one and a marked one, as repeated enabling left them.
      for (const [event, entry] of Object.entries(hooks)) settings.hooks[event].push(unmarked(entry), entry);
      writeJson(path, settings);
      assert.notDeepEqual(read(path), on, 'doubled hooks are not healthy');
      assert.equal(enable(path), 'updated');
      assert.deepEqual(read(path), on);
      for (const event of Object.keys(hooks)) assert.deepEqual(readJson(path).hooks[event], [hooks[event]]);

      writeJson(path, settings);
      assert.equal(disable(path), 'disabled');
      assert.deepEqual(read(path), offState);
      assert.deepEqual(readJson(path), {});
    });

    it(`${name}: entries of another home are moved, not doubled, and get their markers back`, (t) => {
      const path = settingsFile(t);
      enable(path, 'D:/old home/.claude/cah-bin/bin');
      dropMarkers(path);
      assert.equal(enable(path), 'updated');
      assert.deepEqual(read(path), on);
      assert.deepEqual(readJson(path).hooks, Object.fromEntries(Object.entries(hooks).map(([event, entry]) => [event, [entry]])));
      if (name === 'clock') assert.deepEqual(readJson(path).statusLine, clockStatusLine(BIN_DIR, {}));
    });
  }

  it('each feature leaves the unmarked hooks of the others alone', (t) => {
    const path = settingsFile(t);
    for (const { enable } of FEATURES) enable(path);
    dropMarkers(path);
    for (const { name, on, offState, disable, read, enable } of FEATURES) {
      const others = FEATURES.filter((other) => other.name !== name);
      disable(path);
      assert.deepEqual(read(path), offState, name);
      for (const other of others) assert.deepEqual(other.read(path), other.on, `${other.name} after ${name} off`);
      enable(path);
      assert.deepEqual(read(path), on, name);
    }
  });

  it('a user command around our bin, or the same file name elsewhere, stays foreign', (t) => {
    const path = settingsFile(t);
    const foreign = [
      `node "${BIN_DIR}/cah-nobg.js" | tee log`, `node "${BIN_DIR}/cah-nobg.js" && echo ok`,
      `echo hi; node "${BIN_DIR}/cah-nobg.js"`, 'node "D:/mine/cah-nobg.js"', `node "${BIN_DIR}/cah-nobg-own.js"`,
      `deno "${BIN_DIR}/cah-nobg.js"`,
    ].map((command) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] }));
    writeJson(path, { statusLine: { type: 'command', command: `node "${BIN_DIR}/cah-status.js" | sed s/a/b/` }, hooks: { PreToolUse: foreign } });
    const before = readJson(path);
    assert.equal(readNobgState(path, `${BIN_DIR}/cah-nobg.js`), 'disabled');
    assert.equal(updateNobg(path, 'disable'), 'not-enabled');
    assert.equal(readClockState(path, CLOCK).statusLine, 'foreign');
    assert.equal(updateClock(path, 'disable').outcome, 'not-enabled');
    assert.deepEqual(readJson(path), before);
  });
});

describe('isOwnEntry', () => {
  const own = { sentinel: HOOK_SENTINEL, name: 'nobg', bin: 'cah-nobg' };
  it('accepts every way the command was written', () => {
    for (const command of [
      `node "${BIN_DIR}/cah-nobg.js"`, `node ${BIN_DIR}/cah-nobg.js`, `node.exe "${BIN_DIR}/cah-nobg.js"`,
      'node "C:\\Users\\me\\.claude\\cah-bin\\bin\\cah-nobg.js"', 'node "/home/a b/.claude/cah-bin/bin/cah-nobg.js" reset',
    ]) assert.equal(isOwnEntry({ command }, own), true, command);
  });

  it('trusts marker keys over the command, and refuses anything that is not an entry', () => {
    const command = `node "${BIN_DIR}/cah-nobg.js"`;
    assert.equal(isOwnEntry({ command, 'cah-sentinel': HOOK_SENTINEL, 'cah-name': 'other' }, own), false);
    assert.equal(isOwnEntry({ command: 'x', 'cah-sentinel': HOOK_SENTINEL, 'cah-name': 'nobg' }, own), true);
    for (const value of [null, undefined, 'x', [], {}, { command: 5 }]) assert.equal(isOwnEntry(value, own), false);
  });
});

describe('the probe and the legacy checkpoint hook without marker keys', () => {
  it('an armed probe stays armed: no second start, clock refuses it, stop restores the statusLine', (t) => {
    const settingsPath = settingsFile(t);
    const dir = join(settingsPath, '..');
    const probe = {
      settingsPath, backupPath: join(dir, 'backup.json'), logPath: join(dir, 'probe.log'),
      probeBinAbsPath: `${BIN_DIR}/cah-status-probe.js`,
    };
    updateClock(settingsPath, 'enable', CLOCK);
    enableProbe(probe);
    dropMarkers(settingsPath);
    assert.equal(probeStatus(probe).active, true);
    assert.throws(() => enableProbe(probe), ProbeAlreadyActiveError);
    assert.equal(readJson(probe.backupPath).previous['cah-name'], 'clock', 'the backup keeps the real statusLine');
    assert.throws(() => updateClock(settingsPath, 'enable', { ...CLOCK, force: true }), /cah probe statusline stop/);
    disableProbe(probe);
    assert.deepEqual(readClockState(settingsPath, CLOCK), ALL_ON);
  });

  it('the old Stop hint hook is removed', (t) => {
    const dir = tempDir(t, 'cah-unmarked-legacy');
    const paths = { localPath: join(dir, 'settings.local.json'), projectPath: join(dir, 'settings.json') };
    const foreign = { type: 'command', command: 'echo mine' };
    writeJson(paths.projectPath, {
      hooks: { Stop: [{ matcher: '', hooks: [foreign, { type: 'command', command: `node "${BIN_DIR}/${LEGACY_HOOK.bin}.js"` }] }] },
    });
    assert.equal(readWatchState(paths).legacyHook, true);
    assert.equal(updateWatch(paths, 'disable').legacy, 'removed');
    assert.deepEqual(readJson(paths.projectPath), { hooks: { Stop: [{ matcher: '', hooks: [foreign] }] } });
  });
});

describe('the reported settings.json, through the CLI', () => {
  it('clock status says enabled, and nobg on leaves one hook of two', (t) => {
    const dir = tempDir(t, 'cah-unmarked-cli');
    const home = join(dir, 'home');
    const binDir = join(home, '.claude', 'cah-bin', 'bin');
    mkdirSync(binDir, { recursive: true });
    for (const bin of ['cah-status', 'cah-stamp', 'cah-nobg']) writeFileSync(join(binDir, `${bin}.js`), '// placeholder\n');
    const path = join(home, '.claude', 'settings.json');
    const nobg = unmarked(nobgHooks(join(binDir, 'cah-nobg.js')).PreToolUse);
    const stamps = unmarked(clockHooks(binDir));
    writeJson(path, {
      statusLine: unmarked(clockStatusLine(binDir, {})),
      hooks: { PostToolUse: [stamps.PostToolUse], PreToolUse: [nobg, nobg], Stop: [stamps.Stop] },
    });
    const { ok } = cliCaller({ CCGP_HOME: join(dir, 'ccgp'), CLAUDE_CONFIG_DIR: '', CAH_STATUSLINE_REFRESH_MS: '' });

    assert.match(ok(home, 'clock', 'status').stdout, /^global \(.*\): statusLine enabled, Stop enabled, PostToolUse enabled$/m);
    assert.match(ok(home, 'clock', 'on').stdout, /^global \(.*\): already-enabled$/m);
    assert.match(ok(home, 'nobg', 'status').stdout, /^global \(.*\): stale$/m);
    assert.match(ok(home, 'nobg', 'on').stdout, /^global \(.*\): updated$/m);
    assert.equal(readJson(path).hooks.PreToolUse.length, 1);
    assert.match(ok(home, 'nobg', 'status').stdout, /^global \(.*\): enabled$/m);
    assert.match(ok(home, 'nobg', 'off').stdout, /^global \(.*\): disabled$/m);
    assert.equal(readJson(path).hooks.PreToolUse, undefined);
  });
});
