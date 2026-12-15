import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  registerCheckpointWatch, checkpointName, renderEvents, heldSection, findCheckpoint, ownTurn,
  COMPACT_INSTRUCTIONS, COMPACT_TRIES, COMPACT_RETRY_MS, DROP_REASON, HELD_TEXT_LIMIT,
  IDLE_MIN_MS, IDLE_SKIP_REASON, IDLE_MIN_TOKENS, idleOf, HOLD_REASON, MAX_DENIES, stopReason,
  BACKGROUND_MAX_MS, backgroundBusy,
} from '../templates/skills/checkpoint-watch/hooks/engine.mjs';
import { readWatchState, updateWatch } from '../lib/checkpoint-watch.js';
import { SettingsFileError } from '../lib/settings-file.js';
import { tempDir } from '../test-support/cli-sandbox.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cli = join(__dirname, '..', 'bin', 'cah.js');
const PLUGIN = 'cah-checkpoint-watch';
const LIMIT_MS = 60_000;

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

function defaultGit(argv) {
  const args = argv.slice(1);
  if (args.includes('--is-inside-work-tree')) return { exitCode: 0, stdout: 'true\n', stderr: '' };
  if (args.includes('check-ignore')) return { exitCode: 1, stdout: '', stderr: '' };
  if (args.includes('--short')) return { exitCode: 0, stdout: 'abc1234\n', stderr: '' };
  return { exitCode: 0, stdout: '', stderr: '' };
}

// A fake `$` and `on`: hooks are kept by event, timers run only on flush().
function harness({ mode = 'checkpoint', percent = 95, git = defaultGit } = {}) {
  const hooks = {};
  const timers = [];
  const files = {};
  const calls = { abort: [], command: [], compact: [], submit: [], log: [], process: [], engineCompact: [] };
  const h = {
    percent,
    tokens: 300_000,
    // The folder the session started in ($.session.root()).
    root: '/repo',
    // Per-source settings (local, user); a source not listed here reads `settings`.
    bySource: null,
    settings: mode ? { cahCheckpointWatch: { mode } } : {},
    compact: async () => ({ messages: [], tokensBefore: 900_000, tokensAfter: 20_000 }),
    // When set, $.command.run rejects with it.
    commandError: null,
    // When set, $.prompt.submit resolves to it.
    submitResult: null,
    // The session's $.state, by "plugin/key".
    state: new Map(),
    // What $.agent.list() answers.
    agents: [],
    // When set, what the next tool.call resolves to (the tool's record under `result`).
    toolResult: null,
    files, calls, timers,
  };
  const $ = {
    plugin: { name: PLUGIN },
    session: {
      root: async () => h.root,
      usage: async () => ({ context: { percent: h.percent, tokens: h.tokens } }),
      compact: async (args) => { calls.compact.push(args); return h.compact(args); },
    },
    settings: { read: async (args) => h.bySource?.[args?.source] ?? h.settings },
    turn: { abort: async ({ turnId }) => { calls.abort.push(turnId); } },
    agent: { list: async () => h.agents },
    command: {
      run: async (args) => {
        calls.command.push(args);
        if (h.commandError) throw h.commandError;
        return { text: '' };
      },
      register: async (spec) => ({ command: spec.name }),
    },
    prompt: { submit: async ({ text }) => { calls.submit.push(text); return h.submitResult ?? { text }; } },
    state: {
      get: async ({ plugin, key }) => ({ value: h.state.get(`${plugin}/${key}`), version: 0 }),
      set: async ({ plugin, key }, value) => { h.state.set(`${plugin}/${key}`, structuredClone(value)); return { isSet: true, version: 1 }; },
    },
    clock: {
      after: (ms, fn) => {
        const timer = { ms, fn, done: false, cancel() { this.done = true; } };
        timers.push(timer);
        return timer;
      },
    },
    ui: { log: (text) => calls.log.push(text), toast: () => {} },
    fs: {
      exists: async (path) => path in files,
      read: async (path) => { if (!(path in files)) throw new Error(`ENOENT ${path}`); return files[path]; },
      write: async (path, text) => { files[path] = text; },
    },
    process: { run: async (argv) => { calls.process.push(argv); return git(argv); } },
  };
  const on = (event, matcher, hook) => {
    (hooks[event] ??= []).push(hook ? { matcher, hook } : { matcher: null, hook: matcher });
  };
  h.w = registerCheckpointWatch(on, { threshold: 90, limitMs: LIMIT_MS });
  h.emit = async (event, e) => {
    const list = (hooks[event] ?? []).filter(({ matcher }) => !matcher
      || Object.entries(matcher).every(([key, value]) => e[key] === value));
    const next = async (x) => {
      if (event === 'prompt.submit') return x.context ? { text: x.text, context: x.context } : { text: x.text };
      if (event === 'session.compact') { calls.engineCompact.push(x.trigger); return { messages: [] }; }
      if (event === 'tool.call' && h.toolResult) return { result: h.toolResult };
      return x;
    };
    return list.length ? list[0].hook($, e, next) : next(e);
  };
  // Runs every due timer (ms <= upTo), including the ones they schedule.
  h.flush = async (upTo = 0) => {
    for (let guard = 0; guard < 200; guard++) {
      await settle();
      const timer = timers.find((t) => !t.done && t.ms <= upTo);
      if (!timer) return;
      timer.done = true;
      timer.fn();
    }
    throw new Error('timers never settled');
  };
  // The silence timer of `minutes`: fires it by hand (flush(upTo) would also fire the cycle's limit timer).
  h.silenceTimers = (minutes) => timers.filter((t) => t.ms === minutes * 60_000);
  h.fireSilence = async (minutes) => {
    const timer = h.silenceTimers(minutes).find((t) => !t.done);
    assert.ok(timer, `no live ${minutes}-minute silence timer`);
    timer.done = true;
    timer.fn();
    await h.flush(0);
  };
  return h;
}

// A main turn reaches the threshold in a tool call, then ends.
// What the cycle passes to /checkpoint and /resume: the name and the launch folder.
function rooted(h, name) {
  return `${name} --root "${h.root}"`;
}

async function startCycle(h) {
  await h.emit('turn.start', { turnId: 'T1', text: 'work' });
  await h.emit('tool.call', { tool: 'Bash' });
  await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
  await h.flush(0);
  return h.w.cycle?.name;
}

async function runCheckpointTurn(h, name, { write = true } = {}) {
  await h.emit('turn.start', { turnId: 'T3', text: `<command-name>/checkpoint</command-name>\n<command-args>${rooted(h, name)}</command-args>` });
  if (write) h.files[`/repo/docs/checkpoints/${name}.md`] = '# Checkpoint\n\n## Session summary\nwork\n';
  await h.emit('turn.complete', { turnId: 'T3', reason: 'answer' });
  await h.flush(500);
}

describe('checkpoint-watch engine: trigger', () => {
  it('does nothing in a project that did not turn it on', async () => {
    const h = harness({ mode: null });
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    await h.flush(0);
    assert.equal(h.w.cycle, null);
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.command, []);
  });

  it('does nothing below the threshold, and ignores subagent tool calls', async () => {
    const h = harness({ percent: 89 });
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    assert.equal(h.w.cycle, null);
    h.percent = 95;
    await h.emit('tool.call', { tool: 'Bash', agentId: 'sub-1' });
    assert.equal(h.w.cycle, null);
  });

  it('at the threshold refuses the turn\'s further tool calls, then runs /checkpoint once it ends', async () => {
    const h = harness();
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    const name = h.w.cycle.name;
    assert.match(name, /^watch-\d{4}-\d{2}-\d{2}-\d{6}$/);
    assert.equal(h.w.cycle.phase, 'stopping');
    await h.flush(0);
    assert.deepEqual(h.calls.command, [], 'nothing runs while the turn goes on');
    const refused = await h.emit('tool.call', { tool: 'Bash' });
    assert.equal(refused.deny, stopReason(90));
    const sub = await h.emit('tool.call', { tool: 'Bash', agentId: 'sub-1' });
    assert.equal(sub.deny, undefined, 'subagents are left alone');
    await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await h.flush(0);
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.command, [{ command: 'checkpoint', args: rooted(h, name) }]);
  });

  it('aborts a turn that keeps calling tools only as a last resort', async () => {
    const h = harness();
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    for (let i = 1; i < MAX_DENIES; i++) await h.emit('tool.call', { tool: 'Bash' });
    assert.deepEqual(h.calls.abort, []);
    await h.emit('tool.call', { tool: 'Bash' });
    assert.deepEqual(h.calls.abort, ['T1']);
    await h.emit('turn.complete', { turnId: 'T1', reason: 'aborted' });
    await h.flush(0);
    assert.equal(h.calls.command[0].command, 'checkpoint');
  });

  it('reads the watch setting at most every 30 s on tool calls', async () => {
    const h = harness({ percent: 50 });
    let reads = 0;
    const read = h.settings;
    h.bySource = { get local() { reads += 1; return read; } };
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    for (let i = 0; i < 5; i++) await h.emit('tool.call', { tool: 'Bash' });
    assert.equal(reads, 1);
  });

  it('an answer that ends at the threshold starts the cycle without an abort', async () => {
    const h = harness();
    await h.emit('turn.start', { turnId: 'T1', text: 'explain' });
    await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await h.flush(0);
    assert.deepEqual(h.calls.abort, []);
    assert.equal(h.calls.command[0].command, 'checkpoint');
  });
});

describe('checkpoint-watch engine: idle compaction', () => {
  // A finished answer below the threshold, then the session sits idle.
  async function idle(h, idleMs = IDLE_MIN_MS) {
    h.percent = 50;
    await h.emit('turn.start', { turnId: 'T1', text: 'explain' });
    await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await h.flush(0);
    h.w.lastTurnEnd = Date.now() - idleMs;
  }

  it('vetoes the idle auto compaction and runs checkpoint, compact, resume instead', async () => {
    const h = harness({ mode: 'commit' });
    await idle(h);
    assert.equal(h.w.cycle, null);
    const out = await h.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(out, { skip: IDLE_SKIP_REASON });
    assert.deepEqual(h.calls.engineCompact, []);
    const name = h.w.cycle.name;
    await h.flush(0);
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.command, [{ command: 'checkpoint', args: rooted(h, name) }]);
    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.compact, [{ instructions: COMPACT_INSTRUCTIONS }]);
    assert.deepEqual(h.calls.command.at(-1), { command: 'resume', args: rooted(h, name) });
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.equal(h.w.cycle, null);
    assert.ok(h.calls.process.some((argv) => argv.includes('commit')));
  });

  it('lets the compaction through when the project did not turn the watch on', async () => {
    const h = harness({ mode: null });
    await idle(h);
    const out = await h.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(out, { messages: [] });
    assert.deepEqual(h.calls.engineCompact, ['auto']);
    assert.equal(h.w.cycle, null);
  });

  it('lets a threshold compaction inside a turn, a short pause and a subagent\'s through', async () => {
    const h = harness();
    await idle(h, IDLE_MIN_MS - 60_000);
    await h.emit('session.compact', { trigger: 'auto', messages: [] });
    h.w.lastTurnEnd = Date.now() - IDLE_MIN_MS;
    await h.emit('session.compact', { trigger: 'auto', agentId: 'sub-1', messages: [] });
    await h.emit('turn.start', { turnId: 'T2', text: 'more' });
    await h.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(h.calls.engineCompact, ['auto', 'auto', 'auto']);
    assert.equal(h.w.cycle, null);
  });

  it('never touches manual, plugin or precompute compactions', async () => {
    const h = harness();
    await idle(h);
    for (const trigger of ['manual', 'plugin', 'precompute']) {
      await h.emit('session.compact', { trigger, messages: [] });
    }
    assert.deepEqual(h.calls.engineCompact, ['manual', 'plugin', 'precompute']);
    assert.equal(h.w.cycle, null);
  });

  it('lets the compaction through before any turn ended in this process', async () => {
    const h = harness();
    await h.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(h.calls.engineCompact, ['auto']);
    assert.equal(h.w.cycle, null);
  });
});

describe('checkpoint-watch engine: silence timer', () => {
  const idleOn = (mode = 'checkpoint', minutes = 30) => ({ cahCheckpointIdle: { mode, minutes } });
  // One finished answer; the context is below the 90% threshold.
  async function answer(h, turnId = 'T1') {
    h.percent = 40;
    await h.emit('turn.start', { turnId, text: 'explain' });
    await h.emit('turn.complete', { turnId, reason: 'answer' });
    await h.flush(0);
  }

  it('starts the cycle after the configured minutes of silence, then resumes and commits', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn('commit', 20), user: {} };
    await answer(h);
    assert.equal(h.silenceTimers(20).length, 1);
    await h.fireSilence(20);
    const name = h.w.cycle.name;
    assert.equal(h.w.cycle.trigger, 'idle');
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.command, [{ command: 'checkpoint', args: rooted(h, name) }]);
    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.compact, [{ instructions: COMPACT_INSTRUCTIONS }]);
    assert.deepEqual(h.calls.command.at(-1), { command: 'resume', args: rooted(h, name) });
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.equal(h.w.cycle, null);
    assert.ok(h.calls.process.some((argv) => argv.includes('commit')));
    await h.emit('turn.complete', { turnId: 'T4', reason: 'answer' });
    await h.flush(0);
    assert.equal(h.silenceTimers(20).filter((t) => !t.done).length, 1, 'it is armed again after /resume');
  });

  it('arms nothing without a setting', async () => {
    const h = harness({ mode: 'checkpoint' });
    await answer(h);
    assert.deepEqual(h.silenceTimers(30), []);
    assert.equal(h.w.idleTimer, null);
  });

  it('a new turn resets the timer, and a stale timer does nothing', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn(), user: {} };
    await answer(h);
    const first = h.silenceTimers(30)[0];
    await h.emit('turn.start', { turnId: 'T2', text: 'more' });
    assert.equal(first.done, true, 'the new turn cancels it');
    first.fn();
    await h.flush(0);
    assert.equal(h.w.cycle, null, 'a cancelled timer that still runs is ignored');
    await h.emit('turn.complete', { turnId: 'T2', reason: 'answer' });
    await h.flush(0);
    assert.equal(h.silenceTimers(30).filter((t) => !t.done).length, 1);
  });

  it('needs 200k tokens (inclusive) and no running turn', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn(), user: {} };
    await answer(h);
    h.tokens = IDLE_MIN_TOKENS - 1;
    await h.fireSilence(30);
    assert.equal(h.w.cycle, null, 'one token short');
    await answer(h, 'T2');
    h.tokens = IDLE_MIN_TOKENS;
    h.w.mainTurn = 'T9';
    await h.fireSilence(30);
    assert.equal(h.w.cycle, null, 'a turn is running');
    h.w.mainTurn = null;
    await answer(h, 'T3');
    await h.fireSilence(30);
    assert.equal(h.w.cycle.trigger, 'idle', 'exactly 200k is enough');
  });

  it('does nothing outside a Git repository', async () => {
    const h = harness({
      mode: null,
      git: (argv) => (argv.includes('--is-inside-work-tree')
        ? { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } : defaultGit(argv)),
    });
    h.bySource = { local: {}, user: idleOn() };
    await answer(h);
    await h.fireSilence(30);
    assert.equal(h.w.cycle, null);
    assert.deepEqual(h.calls.command, []);
  });

  it('the project setting wins over the user one, and a project off mutes it', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn('checkpoint', 15), user: idleOn('commit', 40) };
    await answer(h);
    assert.equal(h.silenceTimers(15).length, 1);
    assert.deepEqual(h.silenceTimers(40), []);

    const g = harness({ mode: null });
    g.bySource = { local: {}, user: idleOn('commit', 40) };
    await answer(g);
    assert.equal(g.silenceTimers(40).length, 1, 'the user setting applies where the project says nothing');

    const m = harness({ mode: null });
    m.bySource = { local: { cahCheckpointIdle: { mode: 'off' } }, user: idleOn('commit', 40) };
    await answer(m);
    assert.deepEqual(m.silenceTimers(40), []);
    assert.equal(m.w.idleTimer, null);
  });

  it('reads the setting again when the timer runs out', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn(), user: {} };
    await answer(h);
    h.bySource = { local: { cahCheckpointIdle: { mode: 'off' } }, user: {} };
    await h.fireSilence(30);
    assert.equal(h.w.cycle, null);
  });

  it('a failed silence cycle blocks the next one until the context shrinks', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn(), user: {} };
    await answer(h);
    await h.fireSilence(30);
    assert.equal(h.w.cycle.trigger, 'idle');
    await h.emit('command.run', { command: 'checkpoint-watch-cancel', args: '' });
    assert.equal(h.w.cycle, null);
    assert.equal(h.w.idleBlocked, true);
    const commands = h.calls.command.length;
    await answer(h, 'T5');
    await h.fireSilence(30);
    assert.equal(h.calls.command.length, commands, 'blocked: no second cycle');
    h.tokens = 10_000;
    await answer(h, 'T6');
    await h.fireSilence(30);
    assert.equal(h.w.idleBlocked, false, 'a small context lifts the block');
    h.tokens = 300_000;
    await answer(h, 'T7');
    await h.fireSilence(30);
    assert.equal(h.calls.command.length, commands + 1);
  });

  it('the threshold cycle keeps working beside it and disarms the timer', async () => {
    const h = harness({ mode: 'checkpoint' });
    h.bySource = { local: { ...h.settings, ...idleOn() }, user: {} };
    await answer(h);
    const timer = h.silenceTimers(30)[0];
    h.percent = 95;
    await h.emit('turn.start', { turnId: 'T2', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    await h.flush(0);
    assert.equal(h.w.cycle.trigger, 'threshold');
    assert.equal(timer.done, true);
  });

  it('vetoes Claude Code\'s idle compaction for a project that only has the silence setting', async () => {
    const h = harness({ mode: null });
    h.bySource = { local: idleOn('commit'), user: {} };
    await answer(h);
    h.w.lastTurnEnd = Date.now() - IDLE_MIN_MS;
    const out = await h.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(out, { skip: IDLE_SKIP_REASON });
    assert.equal(h.w.cycle.mode, 'commit');
    assert.equal(h.w.cycle.trigger, 'idle');
  });

  describe('background work', () => {
    const MIN = 60_000;
    const notice = (id, status = 'completed') => ({
      origin: { kind: 'task-notification' },
      text: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>done</summary>\n</task-notification>`,
    });
    // One answered turn whose tool call left `result` behind; the context is below the threshold.
    async function turnWith(h, tool, result, turnId = 'T1') {
      h.percent = 40;
      await h.emit('turn.start', { turnId, text: 'work' });
      h.toolResult = result;
      await h.emit('tool.call', { tool });
      h.toolResult = null;
      await h.emit('turn.complete', { turnId, reason: 'answer' });
      await h.flush(0);
    }
    function silenceHarness() {
      const h = harness({ mode: null });
      h.bySource = { local: idleOn(), user: {} };
      return h;
    }
    // The timer armed while it waits for background work: the rest up to 50 minutes of silence.
    const waiting = (h) => h.timers.filter((t) => !t.done && t.ms > 19 * MIN && t.ms <= 20 * MIN);
    const waitLines = (h) => h.calls.log.filter((line) => line.includes('background work is still running'));

    it('waits for a background command, and its notification ends the wait (the CI-watch case)', async () => {
      const h = silenceHarness();
      await turnWith(h, 'Bash', { stdout: '', backgroundTaskId: 'bag6ayqox' });
      assert.deepEqual([...h.w.background.keys()], ['bag6ayqox']);
      h.w.lastTurnEnd = Date.now() - 30 * MIN;
      await h.fireSilence(30);
      assert.equal(h.w.cycle, null, 'no cycle while the watcher runs');
      assert.deepEqual(h.calls.command, []);
      assert.equal(waiting(h).length, 1, 're-armed for the rest of the 50 minutes');
      assert.equal(waitLines(h).length, 1);
      assert.match(waitLines(h)[0], /silent for 30 min, .* at most 20 more min/);

      const passed = await h.emit('prompt.submit', notice('bag6ayqox'));
      assert.equal(passed.text, notice('bag6ayqox').text, 'the notification reaches the session');
      assert.equal(h.w.background.size, 0);
      await h.emit('turn.start', { turnId: 'T2', text: notice('bag6ayqox').text });
      assert.equal(waiting(h).length, 0, 'the woken turn disarms the wait');
      await h.emit('turn.complete', { turnId: 'T2', reason: 'answer' });
      await h.flush(0);
      await h.fireSilence(30);
      assert.equal(h.w.cycle.trigger, 'idle', 'real silence after it starts the cycle');
    });

    it('stops waiting at 50 minutes of silence', async () => {
      const h = silenceHarness();
      await turnWith(h, 'Bash', { backgroundTaskId: 'srv' });
      h.w.lastTurnEnd = Date.now() - 30 * MIN;
      await h.fireSilence(30);
      const [timer] = waiting(h);
      h.w.lastTurnEnd = Date.now() - 50 * MIN;
      timer.done = true;
      timer.fn();
      await h.flush(0);
      assert.equal(h.w.cycle.trigger, 'idle');
      assert.ok(h.calls.log.some((line) => line.includes('silent for 50 min: saving checkpoint')));
      assert.equal(waitLines(h).length, 1, 'said once');

      const late = silenceHarness();
      late.bySource = { local: idleOn('checkpoint', 50), user: {} };
      await turnWith(late, 'Bash', { backgroundTaskId: 'srv' });
      late.w.lastTurnEnd = Date.now() - 50 * MIN;
      await late.fireSilence(50);
      assert.equal(late.w.cycle.trigger, 'idle', 'a 50-minute setting never waits');
    });

    it('a failed, stopped or TaskStop-ped task no longer holds the cycle back; other notices change nothing', async () => {
      for (const end of ['failed', 'stopped', 'TaskStop']) {
        const h = silenceHarness();
        await turnWith(h, 'Bash', { backgroundTaskId: 'b1' });
        await h.emit('prompt.submit', notice('other'));
        await h.emit('prompt.submit', notice('b1', 'running'));
        await h.emit('prompt.submit', { origin: { kind: 'composer' }, text: notice('b1').text });
        assert.equal(h.w.background.size, 1, end);
        if (end === 'TaskStop') await turnWith(h, 'TaskStop', { message: 'stopped', task_id: 'b1', task_type: 'shell' }, 'T2');
        else await h.emit('prompt.submit', notice('b1', end));
        assert.equal(h.w.background.size, 0, end);
        await h.fireSilence(30);
        assert.equal(h.w.cycle?.trigger, 'idle', end);
      }
    });

    it('one notification text may close several tasks', async () => {
      const h = silenceHarness();
      await turnWith(h, 'Bash', { backgroundTaskId: 'a' });
      await turnWith(h, 'PowerShell', { backgroundTaskId: 'b' }, 'T2');
      await h.emit('prompt.submit', { origin: { kind: 'task-notification' }, text: notice('a').text + notice('b', 'failed').text });
      assert.equal(h.w.background.size, 0);
    });

    it('a monitor counts until its deadline, a persistent one and a subagent\'s command never', async () => {
      const h = silenceHarness();
      await turnWith(h, 'Monitor', { taskId: 'm1', timeoutMs: 10 * MIN });
      await turnWith(h, 'Monitor', { taskId: 'm2', timeoutMs: 0, persistent: true }, 'T2');
      h.percent = 40;
      h.toolResult = { backgroundTaskId: 'sub' };
      await h.emit('tool.call', { tool: 'Bash', agentId: 'sub-1' });
      h.toolResult = null;
      assert.deepEqual([...h.w.background.keys()], ['m1']);
      assert.equal(await backgroundBusy(h.w, {}, Date.now() + 9 * MIN), true);
      assert.equal(await backgroundBusy(h.w, {}, Date.now() + 11 * MIN), false, 'past its deadline');
      assert.equal(h.w.background.size, 0);

      await turnWith(h, 'Bash', { backgroundTaskId: 'old' }, 'T3');
      assert.equal(await backgroundBusy(h.w, {}, Date.now() + BACKGROUND_MAX_MS - MIN), true);
      assert.equal(await backgroundBusy(h.w, {}, Date.now() + BACKGROUND_MAX_MS + MIN), false, 'an end never reported is forgotten');
    });

    it('a subagent still at work holds the cycle back, an idle or ended one does not', async () => {
      for (const [status, busy] of [['running', true], ['pending', true], ['waiting', true],
        ['idle', false], ['completed', false], ['failed', false], ['killed', false]]) {
        const h = silenceHarness();
        h.agents = [{ id: 'a1', status }];
        await answer(h);
        h.w.lastTurnEnd = Date.now() - 30 * MIN;
        await h.fireSilence(30);
        assert.equal(h.w.cycle === null, busy, status);
        assert.equal(waiting(h).length, busy ? 1 : 0, status);
      }
    });

    it('a notification held by a running cycle still closes its task', async () => {
      const h = silenceHarness();
      await answer(h);
      await h.fireSilence(30);
      const name = h.w.cycle.name;
      await h.emit('turn.start', { turnId: 'T3', text: `/checkpoint ${name}` });
      h.toolResult = { backgroundTaskId: 'b1' };
      await h.emit('tool.call', { tool: 'Bash' });
      h.toolResult = null;
      assert.equal(h.w.background.size, 1);
      const out = await h.emit('prompt.submit', notice('b1'));
      assert.deepEqual(out, { drop: DROP_REASON });
      assert.equal(h.w.background.size, 0);
      assert.equal(h.w.cycle.held.length, 1, 'and it is still written into the checkpoint');
    });

    it('survives a reload of the mod', async () => {
      const h = silenceHarness();
      await turnWith(h, 'Bash', { backgroundTaskId: 'b1' });
      const saved = h.state.get('cah-checkpoint-watch/activity');
      assert.equal(saved.background.length, 1);
      assert.equal(saved.background[0][0], 'b1');
      h.state.set('cah-checkpoint-watch/activity', { ...saved, lastTurnEnd: Date.now() - 30 * MIN });

      const reloaded = silenceHarness();
      reloaded.state = h.state;
      await reloaded.emit('session.start', {});
      assert.deepEqual([...reloaded.w.background.keys()], ['b1']);
      await reloaded.flush(0);
      assert.equal(reloaded.w.cycle, null, 'the re-armed timer waits too');
      assert.equal(waiting(reloaded).length, 1);

      const old = silenceHarness();
      old.state = new Map([['cah-checkpoint-watch/activity', { mainTurn: null, lastTurnEnd: Date.now() }]]);
      await old.emit('session.start', {});
      assert.equal(old.w.background.size, 0, 'a state saved by an older mod has no list');
    });

    it('a turn that began and ended while the timer read the settings leaves the cycle to its own timer', async () => {
      const h = silenceHarness();
      await answer(h);
      const settings = h.bySource.local;
      let open;
      const gate = new Promise((resolve) => { open = resolve; });
      h.bySource = { get local() { return gate; }, user: {} };
      const timer = h.silenceTimers(30)[0];
      timer.done = true;
      timer.fn();
      await settle();
      await h.emit('turn.start', { turnId: 'T2', text: 'more' });
      await h.emit('turn.complete', { turnId: 'T2', reason: 'answer' });
      open(settings);
      await h.flush(0);
      assert.equal(h.w.cycle, null, 'the timer that ran out before that turn starts nothing');
      assert.equal(h.silenceTimers(30).filter((t) => !t.done).length, 1);
    });
  });

  it('idleOf: nothing, off, a mode, clamped minutes', () => {
    assert.equal(idleOf({}), undefined);
    assert.equal(idleOf({ cahCheckpointIdle: 'yes' }), undefined);
    assert.equal(idleOf({ cahCheckpointIdle: { mode: 'sometimes' } }), undefined);
    assert.equal(idleOf({ cahCheckpointIdle: { mode: 'off', minutes: 10 } }), null);
    assert.deepEqual(idleOf({ cahCheckpointIdle: { mode: 'commit' } }), { mode: 'commit', minutes: 30 });
    assert.deepEqual(idleOf({ cahCheckpointIdle: { mode: 'checkpoint', minutes: 2 } }), { mode: 'checkpoint', minutes: 5 });
    assert.deepEqual(idleOf({ cahCheckpointIdle: { mode: 'checkpoint', minutes: 99 } }), { mode: 'checkpoint', minutes: 50 });
    assert.deepEqual(idleOf({ cahCheckpointIdle: { mode: 'checkpoint', minutes: '25' } }), { mode: 'checkpoint', minutes: 25 });
  });
});

describe('checkpoint-watch engine: the full cycle', () => {
  it('holds wake-ups, compacts, writes Held events, commits and resumes', async () => {
    const h = harness({ mode: 'commit' });
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    // Typed while T1 runs: queued before the hold began.
    await h.emit('prompt.submit', { text: 'typed mid-turn', turnId: 'T1', origin: { kind: 'composer' }, wait: false });
    await h.emit('tool.call', { tool: 'Bash' });
    await h.flush(0);
    const name = h.w.cycle.name;

    const dropped = await h.emit('prompt.submit', { text: 'background task done', origin: { kind: 'task-notification' }, wait: false });
    assert.deepEqual(dropped, { drop: DROP_REASON });
    const own = await h.emit('prompt.submit', {
      text: `/checkpoint ${name}`, origin: { kind: 'plugin', name: PLUGIN }, command: { name: 'checkpoint', args: name }, wait: false,
    });
    assert.equal(own.text, `/checkpoint ${name}`);

    await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await h.flush(0);
    // The queued prompt starts a turn of its own: recorded, its tools refused, never aborted.
    await h.emit('turn.start', { turnId: 'T2', text: 'typed mid-turn' });
    const refused = await h.emit('tool.call', { tool: 'Read' });
    assert.equal(refused.deny, HOLD_REASON);
    await h.emit('turn.complete', { turnId: 'T2', reason: 'answer' });
    assert.deepEqual(h.calls.abort, []);

    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.compact, [{ instructions: COMPACT_INSTRUCTIONS }]);
    assert.deepEqual(h.calls.command.at(-1), { command: 'resume', args: rooted(h, name) });

    const late = await h.emit('prompt.submit', { text: 'late tick', origin: { kind: 'scheduled-trigger' }, isMeta: true, wait: false });
    assert.deepEqual(late, { drop: DROP_REASON });

    await h.emit('turn.start', { turnId: 'T4', text: `<command-name>/resume</command-name>\n<command-args>${name}</command-args>` });
    assert.equal(h.w.cycle, null);
    const saved = h.files[`/repo/docs/checkpoints/${name}.md`];
    assert.match(saved, /^# Checkpoint\n\n## Session summary\nwork\n\n## Held events\n/);
    assert.match(saved, /### 1\. \d{2}:\d{2}:\d{2} · task notification\n\n```text\nbackground task done\n```/);
    assert.match(saved, /### 2\. \d{2}:\d{2}:\d{2} · user message\n\n```text\ntyped mid-turn\n```/);
    assert.match(saved, /### 3\. \d{2}:\d{2}:\d{2} · scheduled trigger\n\n```text\nlate tick\n```/);

    await h.flush(0);
    const spec = `docs/checkpoints/${name}.md`;
    assert.deepEqual(h.calls.process.find((argv) => argv.includes('commit')),
      ['git', '-C', '/repo', 'commit', '--only', '-m', `checkpoint: ${name}`, '--', spec]);
    assert.ok(h.calls.log.some((line) => line.includes(`checkpoint ${name}: committed abc1234`)));

    const after = await h.emit('prompt.submit', { text: 'hello', origin: { kind: 'composer' }, wait: false });
    assert.equal(after.text, 'hello');
    assert.ok(h.timers[0].done, 'the cycle time limit is cancelled');
  });

  it('checkpoint mode never runs git commit, and no held events leave the file alone', async () => {
    const h = harness();
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.equal(h.files[`/repo/docs/checkpoints/${name}.md`], '# Checkpoint\n\n## Session summary\nwork\n');
    assert.equal(h.calls.process.some((argv) => argv.includes('commit')), false);
  });

  it('an ignored docs/checkpoints/ is reported, never force-added', async () => {
    const git = (argv) => (argv.includes('check-ignore') ? { exitCode: 0, stdout: '', stderr: '' } : defaultGit(argv));
    const h = harness({ mode: 'commit', git });
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.equal(h.calls.process.some((argv) => argv.includes('add')), false);
    assert.ok(h.calls.log.some((line) => line.includes('not committed: docs/checkpoints/ is ignored')));
  });

  it('a host that keeps refusing $.session.compact gets the /compact command, then /resume', async () => {
    const h = harness();
    h.compact = async () => { throw new Error('not supported here'); };
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    await h.flush(COMPACT_RETRY_MS);
    assert.equal(h.calls.compact.length, COMPACT_TRIES);
    assert.deepEqual(h.calls.command.slice(-2), [
      { command: 'compact', args: COMPACT_INSTRUCTIONS },
      { command: 'resume', args: rooted(h, name) },
    ]);
  });
});

describe('checkpoint-watch engine: a cycle that stops', () => {
  it('an interrupted checkpoint turn stops the hold and sends the held events back', async () => {
    const h = harness();
    const name = await startCycle(h);
    await h.emit('prompt.submit', { text: 'are you there?', origin: { kind: 'composer' }, wait: false });
    await h.emit('turn.start', { turnId: 'T3', text: `/checkpoint ${name}` });
    await h.emit('turn.complete', { turnId: 'T3', reason: 'aborted' });
    assert.equal(h.w.cycle, null);
    assert.equal(h.calls.submit.length, 1);
    assert.match(h.calls.submit[0], /^checkpoint-watch stopped \(the checkpoint turn ended: aborted\)/);
    assert.match(h.calls.submit[0], /user message\n\n```text\nare you there\?\n```/);
    assert.equal(h.calls.compact.length, 0);
  });

  it('after a stop it waits for the context to drop below the threshold', async () => {
    const h = harness();
    const name = await startCycle(h);
    await h.emit('command.run', { command: 'checkpoint-watch-cancel', args: '' });
    assert.equal(h.w.cycle, null);
    await h.emit('turn.start', { turnId: 'T5', text: 'more' });
    await h.emit('tool.call', { tool: 'Bash' });
    assert.equal(h.w.cycle, null, 'no new cycle at the same fill');
    h.percent = 40;
    await h.emit('tool.call', { tool: 'Bash' });
    h.percent = 95;
    await h.emit('tool.call', { tool: 'Bash' });
    assert.ok(h.w.cycle && h.w.cycle.name >= name);
  });

  it('a host that refuses $.command.run after a stop gets the same command as a prompt', async () => {
    const h = harness();
    h.commandError = new Error('cah-checkpoint-watch: $.command.run: the session was stopped and nobody has sent input since');
    const name = await startCycle(h);
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.submit, [`/checkpoint ${rooted(h, name)}`]);
    assert.ok(h.w.cycle, 'the cycle goes on');
    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.submit.at(-1), `/resume ${rooted(h, name)}`);
  });

  it('any other command error stops the cycle', async () => {
    const h = harness();
    h.commandError = new Error('boom');
    await startCycle(h);
    assert.equal(h.w.cycle, null);
    assert.deepEqual(h.calls.submit, []);
    assert.ok(h.calls.log.some((line) => line.includes('stopped: boom; trying again in 60 s')));
  });

  it('a prompt the host drops too stops the cycle at once', async () => {
    const h = harness();
    h.commandError = new Error('the session was stopped and nobody has sent input since');
    h.submitResult = { drop: 'a Stop stands' };
    await startCycle(h);
    assert.equal(h.w.cycle, null);
    assert.ok(h.calls.log.some((line) => line.includes('refused as a command and as a prompt: a Stop stands')));
  });

  it('a failed cycle is tried again after the cool-down; three failures in a row wait for a smaller context', async () => {
    const h = harness();
    h.commandError = new Error('boom');
    let turn = 0;
    // One finished answer at the same fill.
    const attempt = async () => {
      turn += 1;
      await h.emit('turn.start', { turnId: `A${turn}`, text: 'work' });
      await h.emit('turn.complete', { turnId: `A${turn}`, reason: 'answer' });
      await h.flush(0);
    };
    await attempt();
    assert.equal(h.w.failures, 1);
    await attempt();
    assert.equal(h.w.failures, 1, 'inside the cool-down: no new cycle');
    h.w.retryAt = 0;
    await attempt();
    assert.equal(h.w.failures, 2);
    h.w.retryAt = 0;
    await attempt();
    assert.equal(h.w.failures, 3);
    assert.ok(h.calls.log.some((line) => line.endsWith('not trying again until the context drops below 90%')));
    h.w.retryAt = 0;
    const commands = h.calls.command.length;
    await attempt();
    assert.equal(h.calls.command.length, commands, 'no fourth try at the same fill');
    await h.emit('prompt.submit', { text: 'hello', origin: { kind: 'composer' }, wait: false });
    await attempt();
    assert.equal(h.calls.command.length, commands, 'a message lifts only a refusal by the host');
    h.percent = 40;
    await attempt();
    assert.equal(h.w.failures, 0);
  });

  it('a host that keeps refusing the command is asked again after the next message of the user', async () => {
    const h = harness();
    h.commandError = new Error('the session was stopped and nobody has sent input since');
    h.submitResult = { drop: 'a Stop stands' };
    let turn = 0;
    const attempt = async () => {
      turn += 1;
      h.w.retryAt = 0;
      await h.emit('turn.start', { turnId: `A${turn}`, text: 'work' });
      await h.emit('turn.complete', { turnId: `A${turn}`, reason: 'answer' });
      await h.flush(0);
    };
    await startCycle(h);
    await attempt();
    await attempt();
    assert.equal(h.w.failures, 3);
    assert.ok(h.calls.log.some((line) => line.endsWith('below 90% or you send a message')));
    const commands = h.calls.command.length;
    await attempt();
    assert.equal(h.calls.command.length, commands, 'no fourth try');
    await h.emit('prompt.submit', { text: 'background task done', origin: { kind: 'task-notification' }, wait: false });
    assert.equal(h.w.failures, 3, 'only the user lifts it');
    await h.emit('prompt.submit', { text: 'hello', origin: { kind: 'composer' }, wait: false });
    assert.equal(h.w.failures, 0);
    h.commandError = null;
    h.submitResult = null;
    await attempt();
    assert.ok(h.w.cycle, 'the next turn end starts the cycle');
    assert.deepEqual(h.calls.abort, [], 'and stops no turn');
  });

  it('a hot reload picks the cycle up where it was', async () => {
    const h = harness({ mode: 'commit' });
    const name = await startCycle(h);
    await h.emit('prompt.submit', { text: 'are you there?', origin: { kind: 'composer' }, wait: false });
    await runCheckpointTurn(h, name);
    assert.equal(h.state.get('cah-checkpoint-watch/cycle').phase, 'resuming');

    // The module starts over: new hooks, new engine state, the same session $.state.
    const reloaded = harness({ mode: 'commit' });
    reloaded.state = h.state;
    reloaded.files[`/repo/docs/checkpoints/${name}.md`] = h.files[`/repo/docs/checkpoints/${name}.md`];
    await reloaded.emit('session.start', {});
    await reloaded.flush(0);
    assert.equal(reloaded.w.cycle.name, name);
    assert.deepEqual(reloaded.calls.command.at(-1), { command: 'resume', args: rooted(reloaded, name) });
    await reloaded.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await reloaded.flush(0);
    assert.equal(reloaded.w.cycle, null);
    assert.equal(reloaded.state.get('cah-checkpoint-watch/cycle'), null);
    assert.match(reloaded.files[`/repo/docs/checkpoints/${name}.md`], /## Held events[\s\S]*are you there\?/);
    assert.ok(reloaded.calls.process.some((argv) => argv.includes('commit')));
  });

  it('a turn a queued prompt starts while /resume is pending is recorded and refused, and aborted only as a last resort', async () => {
    const h = harness();
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    assert.equal(h.w.cycle.phase, 'resuming');
    await h.emit('turn.start', { turnId: 'T9', text: 'typed earlier' });
    assert.equal(h.w.cycle.held.length, 1);
    for (let i = 0; i < MAX_DENIES - 1; i++) {
      assert.equal((await h.emit('tool.call', { tool: 'Read' })).deny, HOLD_REASON);
    }
    assert.deepEqual(h.calls.abort, []);
    await h.emit('tool.call', { tool: 'Read' });
    assert.deepEqual(h.calls.abort, ['T9']);
    await h.emit('turn.complete', { turnId: 'T9', reason: 'aborted' });
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    assert.equal(h.w.cycle, null, 'the cycle still finishes with /resume');
  });

  it('after a reload the idle compaction is still taken for the idle one, and the silence timer runs on', async () => {
    const h = harness({ percent: 40 });
    h.bySource = { local: { cahCheckpointWatch: { mode: 'checkpoint' }, cahCheckpointIdle: { mode: 'checkpoint', minutes: 30 } }, user: {} };
    await h.emit('turn.start', { turnId: 'T1', text: 'explain' });
    await h.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await h.flush(0);
    const activity = h.state.get('cah-checkpoint-watch/activity');
    assert.deepEqual(activity.mainTurn, null);
    h.state.set('cah-checkpoint-watch/activity', { ...activity, lastTurnEnd: Date.now() - IDLE_MIN_MS });

    const reloaded = harness({ percent: 40 });
    reloaded.bySource = h.bySource;
    reloaded.state = h.state;
    await reloaded.emit('session.start', {});
    assert.equal(reloaded.silenceTimers(30).length, 0, 'the timer is re-armed for the rest of the silence');
    assert.ok(reloaded.timers.some((t) => t.ms === 0), 'which has already passed');
    const out = await reloaded.emit('session.compact', { trigger: 'auto', messages: [] });
    assert.deepEqual(out, { skip: IDLE_SKIP_REASON });
    assert.equal(reloaded.w.cycle.trigger, 'idle');
  });

  it('a cycle the stored state keeps from long ago, or with an unknown phase, is forgotten', async () => {
    for (const change of [{ savedAt: Date.now() - 2 * LIMIT_MS }, { phase: 'dancing' }, { mode: 'sometimes' }]) {
      const h = harness();
      await startCycle(h);
      const saved = h.state.get('cah-checkpoint-watch/cycle');
      h.state.set('cah-checkpoint-watch/cycle', { ...saved, ...change });
      const reloaded = harness();
      reloaded.state = h.state;
      await reloaded.emit('session.start', {});
      await reloaded.flush(0);
      assert.equal(reloaded.w.cycle, null, JSON.stringify(change));
      assert.equal(reloaded.state.get('cah-checkpoint-watch/cycle'), null);
      assert.deepEqual(reloaded.calls.command, []);
    }
  });

  // A reload in `phase` with the checkpoint file written or not, the saved context size, and the one now.
  async function reloadIn(phase, { file = true, saved = null, now = 300_000 } = {}) {
    const h = harness();
    const name = await startCycle(h);
    if (file) h.files[`/repo/docs/checkpoints/${name}.md`] = '# Checkpoint\n';
    h.state.set('cah-checkpoint-watch/cycle', { ...h.state.get('cah-checkpoint-watch/cycle'), phase, tokens: saved });
    const reloaded = harness();
    reloaded.state = h.state;
    reloaded.tokens = now;
    Object.assign(reloaded.files, h.files);
    await reloaded.emit('session.start', {});
    await reloaded.flush(0);
    return { name, reloaded };
  }

  it('a reload before /checkpoint ran asks for it again; once the file exists it goes on to compact', async () => {
    const without = await reloadIn('queued', { file: false });
    assert.deepEqual(without.reloaded.calls.command, [{ command: 'checkpoint', args: rooted(without.reloaded, without.name) }]);
    assert.equal(without.reloaded.w.cycle.phase, 'queued');
    const written = await reloadIn('queued');
    assert.deepEqual(written.reloaded.calls.command.map((c) => c.command), ['resume'], 'no second /checkpoint');
    assert.equal(written.reloaded.calls.compact.length, 1, 'it compacts instead');
  });

  it('a reload while the checkpoint turn runs waits for it', async () => {
    const { reloaded } = await reloadIn('checkpointing');
    assert.deepEqual(reloaded.calls.command, []);
    assert.equal(reloaded.w.cycle.phase, 'checkpointing');
  });

  it('a reload in the compaction compacts only when the context shows it has not happened', async () => {
    const pending = await reloadIn('compacting', { saved: 900_000, now: 880_000 });
    assert.equal(pending.reloaded.calls.compact.length, 1, 'the context is still full: compact');
    const done = await reloadIn('compacting', { saved: 900_000, now: 40_000 });
    assert.equal(done.reloaded.calls.compact.length, 0, 'the context shrank: it already happened');
    assert.deepEqual(done.reloaded.calls.command.at(-1), { command: 'resume', args: rooted(done.reloaded, done.name) });
    const unknown = await reloadIn('compacting', { saved: null, now: 40_000 });
    assert.equal(unknown.reloaded.calls.compact.length, 1, 'without a saved size it compacts');
  });

  it('a reload with the checkpoint file gone fails a cycle that needs it', async () => {
    const { reloaded } = await reloadIn('resuming', { file: false });
    assert.equal(reloaded.w.cycle, null);
    assert.ok(reloaded.calls.log.some((line) => line.includes('was not written')));
  });

  it('the size before the compaction is saved when it starts', async () => {
    const h = harness({ mode: 'checkpoint' });
    h.tokens = 777_000;
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    assert.equal(h.state.get('cah-checkpoint-watch/cycle').tokens, 777_000);
  });

  it('works on a host without $.state', async () => {
    const h = harness();
    h.state = null;
    const name = await startCycle(h);
    assert.ok(name);
    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.command.at(-1), { command: 'resume', args: rooted(h, name) });
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    assert.equal(h.w.cycle, null);
  });

  it('a reload while the turn is being stopped asks for /checkpoint at once and keeps refusing the turn', async () => {
    const h = harness();
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    const reloaded = harness();
    reloaded.state = h.state;
    await reloaded.emit('session.start', {});
    assert.equal(reloaded.w.cycle.phase, 'queued');
    const refused = await reloaded.emit('tool.call', { tool: 'Bash' });
    assert.equal(refused.deny, stopReason(90), 'a turn that still runs is not let go on');
    await reloaded.flush(0);
    assert.deepEqual(reloaded.calls.command, [{ command: 'checkpoint', args: rooted(reloaded, h.w.cycle.name) }],
      'the host runs it once the session is idle, whether or not the awaited turn ended in the gap');
    assert.deepEqual(reloaded.calls.abort, [], 'and no turn is aborted');
    await reloaded.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await reloaded.flush(0);
    assert.equal(reloaded.calls.command.length, 1, 'no second request when the old turn ends');
  });

  it('after such a reload a queued prompt that starts a turn is told it is held, not that the context is full', async () => {
    const h = harness();
    await h.emit('turn.start', { turnId: 'T1', text: 'work' });
    await h.emit('tool.call', { tool: 'Bash' });
    const reloaded = harness();
    reloaded.state = h.state;
    await reloaded.emit('session.start', {});
    await reloaded.emit('turn.complete', { turnId: 'T1', reason: 'answer' });
    await reloaded.emit('turn.start', { turnId: 'T9', text: 'typed earlier' });
    assert.equal((await reloaded.emit('tool.call', { tool: 'Read' })).deny, HOLD_REASON);
    assert.equal(reloaded.w.cycle.held.length, 1);
  });

  it('a compaction retry after a reload resumes instead of compacting again once the context shrank', async () => {
    const h = harness();
    const name = await startCycle(h);
    h.files[`/repo/docs/checkpoints/${name}.md`] = '# Checkpoint\n';
    h.state.set('cah-checkpoint-watch/cycle', { ...h.state.get('cah-checkpoint-watch/cycle'), phase: 'compacting', tokens: 900_000 });
    const reloaded = harness();
    reloaded.state = h.state;
    reloaded.tokens = 880_000;
    Object.assign(reloaded.files, h.files);
    // The host is still busy with the first compaction: it refuses this call, and finishes meanwhile.
    reloaded.compact = async () => {
      reloaded.tokens = 40_000;
      throw new Error('a compaction is already running');
    };
    await reloaded.emit('session.start', {});
    await reloaded.flush(COMPACT_RETRY_MS);
    assert.equal(reloaded.calls.compact.length, 1, 'no second compaction');
    assert.deepEqual(reloaded.calls.command.at(-1), { command: 'resume', args: rooted(reloaded, name) });
  });

  it('held events whose prompt the host refuses go with the next prompt, as its context', async () => {
    const h = harness();
    await startCycle(h);
    await h.emit('prompt.submit', { text: 'are you there?', origin: { kind: 'composer' }, wait: false });
    h.submitResult = { drop: 'a Stop stands' };
    await h.emit('command.run', { command: 'checkpoint-watch-cancel', args: '' });
    await h.flush(0);
    assert.equal(h.w.undelivered.length, 1);
    assert.ok(h.calls.log.some((line) => line.includes('the held events were not delivered (a Stop stands)')));
    h.submitResult = null;
    const out = await h.emit('prompt.submit', { text: 'hello', origin: { kind: 'composer' }, wait: false });
    assert.equal(out.text, 'hello');
    assert.equal(out.context.length, 1);
    assert.match(out.context[0], /user message\n\n```text\nare you there\?\n```/);
    assert.deepEqual(h.w.undelivered, []);
    const next = await h.emit('prompt.submit', { text: 'again', origin: { kind: 'composer' }, wait: false });
    assert.deepEqual(next, { text: 'again' });
  });

  it('a checkpoint that was not written stops the cycle before any compaction', async () => {
    const h = harness();
    const name = await startCycle(h);
    await runCheckpointTurn(h, name, { write: false });
    assert.equal(h.w.cycle, null);
    assert.equal(h.calls.compact.length, 0);
    assert.ok(h.calls.log.some((line) => line.includes(`the checkpoint ${name}.md was not written in /repo/docs/checkpoints`)));
  });

  it('a skipped compaction stops the cycle', async () => {
    const h = harness();
    h.compact = async () => ({ skip: 'blocked by a PreCompact hook' });
    const name = await startCycle(h);
    await runCheckpointTurn(h, name);
    assert.equal(h.w.cycle, null);
    assert.ok(h.calls.log.some((line) => line.includes('compaction skipped: blocked by a PreCompact hook')));
  });

  it('the time limit stops a cycle that never finishes', async () => {
    const h = harness();
    await startCycle(h);
    await h.flush(LIMIT_MS);
    assert.equal(h.w.cycle, null);
    assert.ok(h.calls.log.some((line) => line.includes('no result after 1 minutes')));
  });

  it('the cancel command answers when no cycle runs', async () => {
    const h = harness();
    const out = await h.emit('command.run', { command: 'checkpoint-watch-cancel', args: '' });
    assert.deepEqual(out, { text: 'checkpoint-watch: no cycle is running' });
  });
});

describe('checkpoint-watch engine: /checkpoint-now', () => {
  it('registers both commands when the session starts', async () => {
    const registered = [];
    const hooks = {};
    registerCheckpointWatch((event, matcher, hook) => { hooks[event] ??= hook ?? matcher; });
    const $ = { command: { register: async (spec) => registered.push(spec.name) } };
    await hooks['session.start']($, {}, async (x) => x);
    assert.deepEqual(registered, ['checkpoint-watch-cancel', 'checkpoint-now', 'ccheckpoint-now']);
  });

  it('runs checkpoint, compact, resume at once, with the watch off and a small context', async () => {
    const h = harness({ mode: null, percent: 5 });
    const out = await h.emit('command.run', { command: 'checkpoint-now', args: '' });
    const name = h.w.cycle.name;
    assert.match(name, /^now-\d{4}-\d{2}-\d{2}-\d{6}$/);
    assert.match(out.text, new RegExp(name));
    await h.flush(0);
    assert.deepEqual(h.calls.abort, []);
    assert.deepEqual(h.calls.command, [{ command: 'checkpoint', args: rooted(h, name) }]);
    await runCheckpointTurn(h, name);
    assert.deepEqual(h.calls.compact, [{ instructions: COMPACT_INSTRUCTIONS }]);
    assert.deepEqual(h.calls.command.at(-1), { command: 'resume', args: rooted(h, name) });
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.equal(h.w.cycle, null);
    assert.equal(h.calls.process.some((argv) => argv.includes('commit')), false, 'no commit step');
  });

  it('/ccheckpoint-now commits the checkpoint file after the compaction', async () => {
    const h = harness({ mode: null, percent: 5 });
    await h.emit('command.run', { command: 'ccheckpoint-now', args: '' });
    const name = h.w.cycle.name;
    await h.flush(0);
    await runCheckpointTurn(h, name);
    await h.emit('turn.start', { turnId: 'T4', text: `/resume ${name}` });
    await h.flush(0);
    assert.ok(h.calls.process.some((argv) => argv.includes('commit')));
    assert.ok(h.calls.log.some((line) => line.includes(`checkpoint ${name}: committed abc1234`)));
  });

  it('holds prompts that arrive while it runs, like the other cycles', async () => {
    const h = harness({ mode: null, percent: 5 });
    await h.emit('command.run', { command: 'checkpoint-now', args: '' });
    const out = await h.emit('prompt.submit', { text: 'and also this', origin: { kind: 'composer' } });
    assert.deepEqual(out, { drop: DROP_REASON });
    assert.equal(h.w.cycle.held.length, 1);
  });

  it('refuses outside a Git repository and while a cycle runs', async () => {
    const h = harness({ mode: null, git: () => ({ exitCode: 128, stdout: '', stderr: 'fatal' }) });
    const outside = await h.emit('command.run', { command: 'checkpoint-now', args: '' });
    assert.match(outside.text, /not a Git repository/);
    assert.equal(h.w.cycle, null);
    const g = harness({ mode: null });
    await g.emit('command.run', { command: 'checkpoint-now', args: '' });
    const again = await g.emit('command.run', { command: 'ccheckpoint-now', args: '' });
    assert.match(again.text, /already running/);
  });

  it('a failed run does not hold back the 90% cycle', async () => {
    const h = harness({ percent: 5 });
    await h.emit('command.run', { command: 'checkpoint-now', args: '' });
    await h.flush(LIMIT_MS);
    assert.equal(h.w.cycle, null);
    assert.equal(h.w.suppressed, false);
  });
});

describe('checkpoint-watch engine: helpers', () => {
  it('names checkpoints by local date and time', () => {
    assert.equal(checkpointName(new Date(2026, 10, 11, 9, 5, 7).getTime()), 'watch-2026-11-11-090507');
  });

  it('fences each event longer than any backtick run inside it and cuts huge texts', () => {
    const out = renderEvents([{ time: '10:00:00', label: 'user message', text: 'run ````js x````' }]);
    assert.match(out, /^### 1\. 10:00:00 · user message\n\n`{5}text\nrun ````js x````\n`{5}\n/);
    const big = renderEvents([{ time: 't', label: 'l', text: 'x'.repeat(HELD_TEXT_LIMIT + 7) }]);
    assert.match(big, /\[7 more characters cut\]/);
    assert.match(heldSection([]), /^## Held events\n/);
  });

  it('takes a turn for the cycle\'s own by the checkpoint name, or by the command tag', () => {
    const c = { name: 'watch-2026-11-11-090507' };
    assert.equal(ownTurn(c, '/checkpoint watch-2026-11-11-090507', 'checkpoint'), true);
    assert.equal(ownTurn(c, '<command-name>/checkpoint</command-name>', 'checkpoint'), true);
    assert.equal(ownTurn(c, '<command-name>/checkpoint</command-name>', 'resume'), false);
    assert.equal(ownTurn(c, '<command-name>/checkpoint</command-name>\n<command-args></command-args>', 'checkpoint'), true);
    assert.equal(ownTurn(c, '<command-name>/checkpoint</command-name>\n<command-args>my-notes</command-args>', 'checkpoint'),
      false, 'the user\'s own /checkpoint with another name');
    assert.equal(ownTurn(c, 'something else', 'resume'), false);
    assert.equal(ownTurn(c, undefined, 'resume'), false);
  });

  it('finds the checkpoint in the launch folder only, wherever the shell or the work is', async () => {
    const files = {};
    let root = '/proj/';
    const $ = {
      session: { root: async () => root },
      process: { run: async () => { throw new Error('the lookup must not run Git'); } },
      fs: { exists: async (path) => path in files },
    };
    assert.equal(await findCheckpoint($, 'n'), null);
    // The nested repository the work happens in, and the folder above, are not looked at.
    files['/proj/frontend/docs/checkpoints/n.md'] = '';
    files['/docs/checkpoints/n.md'] = '';
    assert.equal(await findCheckpoint($, 'n'), null);
    files['/proj/docs/checkpoints/n.md'] = '';
    assert.deepEqual(await findCheckpoint($, 'n'), { folder: '/proj', path: '/proj/docs/checkpoints/n.md' });
    root = 'D:\\proj\\';
    files['D:\\proj/docs/checkpoints/n.md'] = '';
    assert.deepEqual(await findCheckpoint($, 'n'), { folder: 'D:\\proj', path: 'D:\\proj/docs/checkpoints/n.md' });
    $.session.root = async () => { throw new Error('no session'); };
    assert.equal(await findCheckpoint($, 'n'), null);
  });

  it('a cycle started in an outer folder finds and commits the checkpoint there, whatever the shell directory', async () => {
    const h = harness({ mode: 'commit' });
    h.root = '/outer';
    const name = await startCycle(h);
    const held = await h.emit('prompt.submit', { text: 'background task done', origin: { kind: 'task-notification' }, wait: false });
    assert.deepEqual(held, { drop: DROP_REASON });
    await h.emit('turn.start', { turnId: 'T3', text: `<command-name>/checkpoint</command-name>\n<command-args>${name}</command-args>` });
    h.files[`/outer/docs/checkpoints/${name}.md`] = '# Checkpoint\n\n## Session summary\nwork\n';
    await h.emit('turn.complete', { turnId: 'T3', reason: 'answer' });
    await h.flush(500);
    assert.deepEqual(h.calls.command.map((c) => [c.command, c.args]),
      [['checkpoint', `${name} --root "/outer"`], ['resume', `${name} --root "/outer"`]], 'the cycle names its folder');
    await h.emit('turn.start', { turnId: 'T4', text: `<command-name>/resume</command-name>\n<command-args>${name}</command-args>` });
    assert.equal(h.w.cycle, null, 'the cycle ran to the end');
    assert.match(h.files[`/outer/docs/checkpoints/${name}.md`], /## Held events/);
    await h.flush(0);
    assert.deepEqual(h.calls.process.find((argv) => argv.includes('commit')),
      ['git', '-C', '/outer', 'commit', '--only', '-m', `checkpoint: ${name}`, '--', `docs/checkpoints/${name}.md`]);
    assert.ok(h.calls.log.some((line) => line.includes(`checkpoint ${name}: committed abc1234`)));
  });
});

describe('checkpoint-watch settings (lib/checkpoint-watch.js)', () => {
  function project(t) {
    const dir = tempDir(t, 'cah-watch');
    return {
      dir,
      paths: { localPath: join(dir, '.claude', 'settings.local.json'), projectPath: join(dir, '.claude', 'settings.json') },
    };
  }
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

  it('keeps a CRLF settings file CRLF with its indent', (t) => {
    const { paths } = project(t);
    mkdirSync(dirname(paths.localPath), { recursive: true });
    writeFileSync(paths.localPath, '{\r\n\t"env": { "A": "1" }\r\n}\r\n');
    updateWatch(paths, 'enable', { mode: 'commit' });
    const written = readFileSync(paths.localPath, 'utf8');
    assert.equal(written.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
    assert.match(written, /^\{\r\n\t"env"/);
    assert.deepEqual(read(paths.localPath), { env: { A: '1' }, cahCheckpointWatch: { mode: 'commit' } });
  });

  it('enables, switches mode, and disables in settings.local.json only', (t) => {
    const { paths } = project(t);
    assert.deepEqual(updateWatch(paths, 'enable', { mode: 'checkpoint' }), { local: 'enabled', legacy: null });
    assert.deepEqual(read(paths.localPath), { cahCheckpointWatch: { mode: 'checkpoint' } });
    assert.equal(existsSync(paths.projectPath), false);
    assert.equal(updateWatch(paths, 'enable', { mode: 'checkpoint' }).local, 'already-enabled');
    assert.equal(updateWatch(paths, 'enable', { mode: 'commit' }).local, 'updated');
    assert.deepEqual(readWatchState(paths), { mode: 'commit', legacyHook: false });
    assert.equal(updateWatch(paths, 'disable').local, 'disabled');
    assert.deepEqual(read(paths.localPath), {});
    assert.equal(updateWatch(paths, 'disable').local, 'not-enabled');
  });

  it('keeps other keys and never creates a file to disable', (t) => {
    const { paths } = project(t);
    assert.equal(updateWatch(paths, 'disable').local, 'not-enabled');
    assert.equal(existsSync(paths.localPath), false);
    mkdirSync(dirname(paths.localPath), { recursive: true });
    writeFileSync(paths.localPath, '{\n    "permissions": { "allow": ["Bash(ls)"] }\n}\n');
    updateWatch(paths, 'enable', { mode: 'commit' });
    const text = readFileSync(paths.localPath, 'utf8');
    assert.match(text, /^\{\n {4}"permissions"/, 'the file keeps its indent');
    assert.deepEqual(JSON.parse(text).permissions, { allow: ['Bash(ls)'] });
  });

  it('removes the legacy Stop hint hook and leaves foreign hooks alone', (t) => {
    const { paths } = project(t);
    mkdirSync(dirname(paths.projectPath), { recursive: true });
    const foreign = { type: 'command', command: 'echo hi' };
    const legacy = { type: 'command', command: 'node hint.js', 'cah-sentinel': 'cah-hook:v1', 'cah-name': 'checkpoint-watch' };
    writeFileSync(paths.projectPath, JSON.stringify({
      hooks: { Stop: [{ matcher: '', hooks: [foreign, legacy] }, { matcher: '', hooks: [legacy] }] },
    }));
    assert.equal(readWatchState(paths).legacyHook, true);
    assert.deepEqual(updateWatch(paths, 'enable', { mode: 'checkpoint' }), { local: 'enabled', legacy: 'removed' });
    assert.deepEqual(read(paths.projectPath), { hooks: { Stop: [{ matcher: '', hooks: [foreign] }] } });
    assert.equal(updateWatch(paths, 'disable').legacy, null);
  });

  it('refuses invalid JSON and writes nothing', (t) => {
    const { paths } = project(t);
    mkdirSync(dirname(paths.localPath), { recursive: true });
    writeFileSync(paths.localPath, '{ broken');
    assert.throws(() => updateWatch(paths, 'enable', { mode: 'checkpoint' }), SettingsFileError);
    assert.equal(readFileSync(paths.localPath, 'utf8'), '{ broken');
    assert.throws(() => updateWatch(paths, 'enable', { mode: 'sometimes' }), /unknown checkpoint-watch mode/);
  });
});

describe('cah checkpoint-watch', () => {
  function run(home, ...args) {
    return spawnSync(process.execPath, [cli, 'checkpoint-watch', ...args], {
      encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  }

  it('refuses a folder outside a Git repository', (t) => {
    const home = tempDir(t, 'cah-watch-home');
    const dir = tempDir(t, 'cah-watch-nogit');
    const r = run(home, 'on', '--cwd', dir);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /not inside a Git repository/);
    assert.equal(existsSync(join(dir, '.claude')), false);
  });

  it('turns the cycle on with --commit, reports status, and turns it off', (t) => {
    const home = tempDir(t, 'cah-watch-home');
    const dir = tempDir(t, 'cah-watch-repo');
    assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
    const on = run(home, 'on', '--commit', '--cwd', dir);
    assert.equal(on.status, 0, on.stderr);
    assert.match(on.stdout, /: enabled \(mode commit\)/);
    assert.match(on.stdout, /the mod is missing; run `cah install --only checkpoint-watch`/);
    const status = run(home, 'status', '--cwd', dir);
    assert.match(status.stdout, /enabled, mode commit/);
    assert.match(status.stdout, /mod: missing/);
    assert.equal(run(home, 'off', '--commit', '--cwd', dir).status, 2);
    const off = run(home, 'off', '--cwd', dir);
    assert.match(off.stdout, /: disabled/);
  });
});
