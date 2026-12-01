import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CHILD_DEADLINE_MS } from '../test-support/process-batches.js';
import { mockCcgp } from '../test-support/mock-ccgp.js';

function fixture(t, proxy) {
  const home = mkdtempSync(join(tmpdir(), 'cah-proxy-integration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, '.claude', 'cah-bin', 'cache');
  mkdirSync(cache, { recursive: true });
  const update = join(cache, 'update-check.json');
  writeFileSync(update, JSON.stringify({ latestVersion: null, checkedAt: Date.now() }));
  const transcript = join(home, 'transcript.jsonl');
  const payload = { session_id: 'mock-session', transcript_path: transcript,
    model: { id: 'claude-opus-5-5', display_name: 'Original Opus' },
    context_window: { context_window_size: 200000, total_input_tokens: 20000 } };
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: '',
    ANTHROPIC_AUTH_TOKEN: 'ccgp', ANTHROPIC_BASE_URL: proxy.baseURL(),
    CAH_TEST_ONLY: '0', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '', CAH_CONTEXT_TRACE_DIR: '',
    CLAUDE_CONFIG_DIR: join(home, 'claude-config'),
    CAH_STAMP_HINT_HOME: home, CAH_RATE_LIMITS_CACHE: join(cache, 'rate-limits.json'),
    CAH_STAMP_THROTTLE_PATH: join(cache, 'stamp-state', 'last-stamp.json'), CAH_STAMP_MIN_INTERVAL_MS: '1',
    CAH_UPDATE_CHECK_CACHE: update };
  for (const key of Object.keys(env)) {
    if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
  }
  let turn = 0;
  const setModel = (model) => {
    payload.model = { id: model, display_name: model.includes('sonnet') ? 'Original Sonnet' : 'Original Opus' };
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', requestId: `mock-request-${++turn}`,
      message: { role: 'assistant', model, usage: { input_tokens: 20000 } } }) + '\n');
  };
  setModel(payload.model.id);
  const run = (kind, event = 'Stop', overrides = {}) => new Promise((resolve, reject) => {
    const file = fileURLToPath(new URL(`../bin/cah-${kind}.js`, import.meta.url));
    const child = execFile(process.execPath, [file], { env: { ...env, ...overrides },
      timeout: DEFAULT_CHILD_DEADLINE_MS, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (error) { reject(error); return; }
      resolve({ stdout: stdout.trim(), stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ ...payload, hook_event_name: event }));
  });
  return { home, cache, payload, env, run, setModel };
}

function stampLine(result) {
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout).systemMessage;
}

const slotNames = (cache) => readdirSync(cache).filter((name) => /^proxy-label-\d+\.json$/.test(name));

function labelRecords(cache) {
  return slotNames(cache).map((name) => readFileSync(join(cache, name), 'utf8'));
}

const entriesOf = (cache) => labelRecords(cache).flatMap((raw) => JSON.parse(raw).entries);

// Moves every entry `ms` into the past; `labels` moves the last good label too.
function ageCache(cache, ms, { labels = false } = {}) {
  for (const name of slotNames(cache)) {
    const path = join(cache, name);
    const record = JSON.parse(readFileSync(path, 'utf8'));
    record.entries = record.entries.map((entry) => ({ ...entry, checkedAt: entry.checkedAt - ms,
      labelAt: entry.labelAt === null || !labels ? entry.labelAt : entry.labelAt - ms }));
    writeFileSync(path, JSON.stringify(record) + '\n');
  }
}

describe('ccgp metadata mock through companion binaries', () => {
  it('shares a fetched statusLine label with both hook events without duplicate requests', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    const status = await f.run('status');
    assert.equal(status.stderr, '');
    assert.match(status.stdout, /^mock-codex-opus · .*10% \(20k\/200k\)/);
    assert.equal(proxy.state.requests.length, 1);
    const first = stampLine(await f.run('stamp', 'PostToolUse'));
    assert.match(first, / · mock-codex-opus · 10% \(20k\/200k\)/);
    assert.doesNotMatch(first, /\[(?:l|m|h|x|xx)\]|5h |wk /);
    assert.equal((await f.run('stamp', 'Stop')).stdout, '');
    assert.equal(proxy.state.requests.length, 1);
    const raw = labelRecords(f.cache).join('');
    assert.doesNotMatch(raw, /unit-secret-|127\.0\.0\.1|requestedModel|ANTHROPIC_AUTH_TOKEN/);
  });

  it('fetches for a cold Stop hook and reuses its label in the statusLine', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    assert.match(stampLine(await f.run('stamp')), / · mock-codex-opus · /);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    assert.equal(proxy.state.requests.length, 1);
  });

  it('resolves a changed model and a different profile without inheriting another route', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    f.setModel('claude-sonnet-5-5');
    assert.match((await f.run('status')).stdout, /^mock-codex-sonnet · /);
    assert.match((await f.run('status', 'Stop', { ANTHROPIC_BASE_URL: proxy.baseURL('zai') })).stdout,
      /^mock-zai-sonnet · /);
    assert.equal(proxy.state.requests.length, 3);
    assert.deepEqual(proxy.state.requests.map((request) => request.requested),
      ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
  });

  it('keeps native labels without contacting ccgp even when its metadata cache is populated', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    await f.run('status');
    assert.equal(proxy.state.requests.length, 1);
    const status = await f.run('status', 'Stop', { ANTHROPIC_AUTH_TOKEN: '' });
    assert.match(status.stdout, /^Original Opus · /);
    const stamp = stampLine(await f.run('stamp', 'Stop', { ANTHROPIC_AUTH_TOKEN: '' }));
    assert.match(stamp, /Opus/);
    assert.doesNotMatch(stamp, /mock-codex/);
    assert.equal(proxy.state.requests.length, 1);
  });

  it('falls back for old, unavailable, malformed, oversized, or redirecting proxy responses', async (t) => {
    const modes = [['missing', 'definitive', 'status-404'], ['unavailable', 'transient', 'status-503'],
      ['invalid-json', 'definitive', 'invalid-json'], ['invalid-contract', 'definitive', 'contract'],
      ['mismatch', 'definitive', 'mismatch'], ['unsafe-label', 'definitive', 'unsafe-label'],
      ['oversized', 'definitive', 'oversized'], ['redirect', 'definitive', 'status-302'],
      ['disconnect', 'transient', 'network'], ['hang', 'transient', 'timeout']];
    for (const [mode, outcome, reason] of modes) {
      await t.test(mode, async (t) => {
        const proxy = await mockCcgp(t);
        proxy.state.mode = mode;
        const f = fixture(t, proxy);
        const status = await f.run('status');
        assert.equal(status.stderr, '');
        assert.match(status.stdout, /^Original Opus · .*10% \(20k\/200k\)/);
        assert.match(stampLine(await f.run('stamp')), /Opus/);
        assert.equal(proxy.state.requests.length, 1, 'the hook must reuse the failed lookup');
        assert.equal(proxy.state.redirectHits, 0);
        const entries = entriesOf(f.cache);
        assert.equal(entries.length, 1);
        assert.deepEqual({ outcome: entries[0].outcome, reason: entries[0].reason, label: entries[0].label },
          { outcome, reason, label: null });
      });
    }
  });

  it('recovers from an old proxy after negative-cache expiry', async (t) => {
    const proxy = await mockCcgp(t);
    proxy.state.mode = 'missing';
    const f = fixture(t, proxy);
    assert.match((await f.run('status')).stdout, /^Original Opus · /);
    proxy.state.mode = 'ok';
    assert.match((await f.run('status')).stdout, /^Original Opus · /);
    assert.equal(proxy.state.requests.length, 1);
    ageCache(f.cache, 120_000, { labels: true });
    assert.match(stampLine(await f.run('stamp')), /mock-codex-opus/);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    assert.equal(proxy.state.requests.length, 2);
  });

  it('does not query metadata for a deduplicated hook, even after its cache expires', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    assert.match(stampLine(await f.run('stamp', 'PostToolUse')), /mock-codex-opus/);
    ageCache(f.cache, 120_000, { labels: true });
    assert.equal((await f.run('stamp', 'Stop')).stdout, '');
    assert.equal(proxy.state.requests.length, 1);
  });

  it('keeps the mapped label in both hooks when ccgp stumbles after it has answered', async (t) => {
    for (const mode of ['unavailable', 'disconnect', 'hang']) {
      await t.test(mode, async (t) => {
        const proxy = await mockCcgp(t);
        const f = fixture(t, proxy);
        assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
        ageCache(f.cache, 120_000);
        proxy.state.mode = mode;
        const status = await f.run('status');
        assert.match(status.stdout, /^mock-codex-opus · .*10% \(20k\/200k\)/);
        assert.match(stampLine(await f.run('stamp')), / · mock-codex-opus · /);
        assert.equal(proxy.state.requests.length, 2, 'one failed lookup, shared by the stamp');
        const [entry] = entriesOf(f.cache);
        assert.deepEqual({ outcome: entry.outcome, label: entry.label }, { outcome: 'transient', label: 'mock-codex-opus' });
      });
    }
  });

  it('drops the label when ccgp itself says the route is gone', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    ageCache(f.cache, 120_000);
    proxy.state.mode = 'missing';
    assert.match((await f.run('status')).stdout, /^Original Opus · /);
    const stamp = stampLine(await f.run('stamp'));
    assert.match(stamp, /Opus/);
    assert.doesNotMatch(stamp, /mock-codex/);
    assert.equal(proxy.state.requests.length, 2, 'the stamp reuses the refusal');
  });

  it('switching models while ccgp is down shows each known mapping and the native name of a new model', async (t) => {
    const proxy = await mockCcgp(t);
    const f = fixture(t, proxy);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    f.setModel('claude-sonnet-5-5');
    assert.match((await f.run('status')).stdout, /^mock-codex-sonnet · /);
    ageCache(f.cache, 120_000);
    proxy.state.mode = 'unavailable';
    f.setModel('claude-opus-5-5');
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    f.setModel('claude-sonnet-5-5');
    assert.match((await f.run('status')).stdout, /^mock-codex-sonnet · /);
    f.setModel('claude-fable-5-2');
    assert.match((await f.run('status')).stdout, /^Original Opus · /, 'no history: the native label');
    assert.equal(proxy.state.requests.length, 5);
  });

  it('shows the mapping again within seconds once ccgp answers', async (t) => {
    const proxy = await mockCcgp(t);
    proxy.state.mode = 'unavailable';
    const f = fixture(t, proxy);
    assert.match((await f.run('status')).stdout, /^Original Opus · /);
    proxy.state.mode = 'ok';
    assert.match((await f.run('status')).stdout, /^Original Opus · /, 'not asked again inside 5 seconds');
    assert.equal(proxy.state.requests.length, 1);
    ageCache(f.cache, 6000);
    assert.match((await f.run('status')).stdout, /^mock-codex-opus · /);
    assert.equal(proxy.state.requests.length, 2);
  });
});
