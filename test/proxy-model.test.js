import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { proxyModelEndpoint, proxyModelDisplayName } from '../lib/proxy-model.js';

const env = { ANTHROPIC_AUTH_TOKEN: 'ccgp', ANTHROPIC_BASE_URL: 'http://127.0.0.1:60093/call/private-token' };
const envFor = (token) => ({ ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:60093/call/${token}` });
const route = (requestedModel, backendModel = 'backend-model') => ({ kind: 'ccgp:model-route:v1', requestedModel, backendModel });
const fails = (failure, transient) => ({ failure, transient });
const KEEP_MS = 24 * 60 * 60_000;

function directory(t) {
  const path = mkdtempSync(join(tmpdir(), 'cah-proxy-model-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

const keyOf = (environment, requested) => createHash('sha256')
  .update(proxyModelEndpoint(environment, requested).href).digest('hex');
const slotOf = (environment, requested) => `proxy-label-${Number.parseInt(keyOf(environment, requested).slice(0, 2), 16) % 64}.json`;
const slotFiles = (dir) => readdirSync(dir).filter((name) => /^proxy-label-\d+\.json$/.test(name));
const entriesIn = (dir) => slotFiles(dir).flatMap((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')).entries);
const rawIn = (dir) => slotFiles(dir).map((name) => readFileSync(join(dir, name), 'utf8')).join('');

// Nine tokens whose entries meet in one slot (64 slots: nine always exist among 513).
function collidingTokens(count) {
  const bySlot = new Map();
  for (let n = 0; n < 5000; n++) {
    const token = `tok${n}`;
    const slot = slotOf(envFor(token), 'opus');
    const list = bySlot.get(slot) ?? [];
    list.push(token);
    if (list.length === count) return list;
    bySlot.set(slot, list);
  }
  throw new Error('no colliding tokens');
}

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}/call/private-token`;
}

describe('optional proxy display model', () => {
  it('does nothing without ccgp, including when no CLI or cache directory exists', async () => {
    let called = false;
    assert.equal(await proxyModelDisplayName('opus', '/missing/cache', {
      env: {}, fetchRoute: () => { called = true; throw Error('must not run'); },
    }), null);
    assert.equal(called, false);
  });

  it('rejects remote, redirected, credential-bearing, and malformed endpoint contexts', () => {
    for (const base of ['https://example.test/call/token', 'http://example.test/call/token',
      'http://user:pass@127.0.0.1/call/token', 'http://127.0.0.1/other/token',
      'http://127.0.0.1/call/token?secret=x', 'not a URL']) {
      assert.equal(proxyModelEndpoint({ ...env, ANTHROPIC_BASE_URL: base }, 'opus'), null);
    }
    assert.equal(proxyModelEndpoint(env, 'bad\nmodel'), null);
    assert.equal(proxyModelEndpoint({ ...env, ANTHROPIC_AUTH_TOKEN: 'other' }, 'opus'), null);
  });

  it('caches labels by proxy and alias, without credentials or endpoint URLs', async (t) => {
    const dir = directory(t);
    let calls = 0;
    const fetchRoute = async (url) => { calls++; return route(url.searchParams.get('requested')); };
    const options = { env, nowMs: 1000, fetchRoute };
    assert.equal(await proxyModelDisplayName('opus', dir, options), 'backend-model');
    assert.equal(await proxyModelDisplayName('opus', dir, { ...options, nowMs: 2000 }), 'backend-model');
    assert.equal(calls, 1);
    assert.equal(await proxyModelDisplayName('sonnet', dir, options), 'backend-model');
    assert.equal(calls, 2);
    await proxyModelDisplayName('opus', dir, { ...options, env: { ...env,
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:60093/call/another-private-token' } });
    assert.equal(calls, 3);
    await proxyModelDisplayName('opus', dir, { ...options, nowMs: 62000 });
    assert.equal(calls, 4);
    assert.doesNotMatch(rawIn(dir), /private-token|127\.0\.0\.1|60093|requestedModel/);
  });

  it('records why a lookup failed and whether it may pass, and keeps no secret', async (t) => {
    const cases = [
      [{}, 'definitive', 'contract'],
      [route('wrong'), 'definitive', 'mismatch'],
      [route('opus', '\u001b[31mspoof'), 'definitive', 'unsafe-label'],
      [fails('status-404', false), 'definitive', 'status-404'],
      [fails('status-503', true), 'transient', 'status-503'],
      [fails('timeout', true), 'transient', 'timeout'],
      [fails('Not A Reason!', true), 'transient', 'error'],
      [null, 'transient', 'no-response'],
      [Error('private-token'), 'transient', 'error'],
    ];
    for (const [result, outcome, reason] of cases) {
      const dir = directory(t);
      const options = { env, nowMs: 1000, fetchRoute: async () => { if (result instanceof Error) throw result; return result; } };
      assert.equal(await proxyModelDisplayName('opus', dir, options), null, reason);
      const [entry, ...rest] = entriesIn(dir);
      assert.equal(rest.length, 0, reason);
      assert.deepEqual({ outcome: entry.outcome, reason: entry.reason, label: entry.label, labelAt: entry.labelAt },
        { outcome, reason, label: null, labelAt: null }, reason);
      assert.doesNotMatch(rawIn(dir), /private-token|127\.0\.0\.1|60093/, reason);
    }
  });

  it('asks again 5 seconds after a failure that may pass, never sooner', async (t) => {
    const dir = directory(t);
    let calls = 0;
    let available = false;
    const fetchRoute = async () => { calls++; return available ? route('opus') : fails('timeout', true); };
    assert.equal(await proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs: 1000 }), null);
    available = true;
    assert.equal(await proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs: 5999 }), null);
    assert.equal(calls, 1);
    assert.equal(await proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs: 6000 }), 'backend-model');
    assert.equal(calls, 2);
  });

  it('keeps showing the last good label through failures that may pass', async (t) => {
    const dir = directory(t);
    const answers = [route('opus', 'first-model'), fails('timeout', true), fails('network', true), route('opus', 'second-model')];
    let calls = 0;
    const fetchRoute = async () => answers[calls++];
    const ask = (nowMs) => proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs });
    assert.equal(await ask(1000), 'first-model');
    assert.equal(await ask(70000), 'first-model', 'the answer is late: the old label stays');
    assert.equal(calls, 2);
    assert.equal(await ask(74999), 'first-model', 'no new request inside the 5 seconds');
    assert.equal(calls, 2);
    assert.equal(await ask(75000), 'first-model', 'a second failure keeps it too');
    assert.equal(calls, 3);
    assert.equal(await ask(80000), 'second-model', 'a good answer replaces it');
    assert.equal(calls, 4);
  });

  it('forgets the last good label after 24 hours of failures', async (t) => {
    const dir = directory(t);
    let calls = 0;
    const fetchRoute = async () => (calls++ === 0 ? route('opus') : fails('timeout', true));
    const ask = (nowMs) => proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs });
    assert.equal(await ask(1000), 'backend-model');
    assert.equal(await ask(1000 + KEEP_MS - 1), 'backend-model');
    assert.equal(calls, 2);
    assert.equal(await ask(1000 + KEEP_MS), null, 'the label is a day old: not trusted, even before the retry');
    assert.equal(calls, 2);
    assert.equal(await ask(1000 + KEEP_MS + 5000), null);
    assert.equal(calls, 3);
  });

  it('takes the proxy\'s refusal at its word: it erases the label and holds for a minute', async (t) => {
    const dir = directory(t);
    const answers = [route('opus'), fails('status-404', false), route('opus', 'again')];
    let calls = 0;
    const fetchRoute = async () => answers[calls++];
    const ask = (nowMs) => proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs });
    assert.equal(await ask(1000), 'backend-model');
    assert.equal(await ask(62000), null);
    assert.equal(calls, 2);
    assert.equal(await ask(121999), null);
    assert.equal(calls, 2);
    assert.equal(await ask(122000), 'again');
    assert.equal(calls, 3);
  });

  it('does not trust an entry written in the future', async (t) => {
    const dir = directory(t);
    let calls = 0;
    const fetchRoute = async () => { calls++; return route('opus'); };
    await proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs: 5000 });
    assert.equal(await proxyModelDisplayName('opus', dir, { env, fetchRoute, nowMs: 1000 }), 'backend-model');
    assert.equal(calls, 2);
  });

  it('keeps up to eight keys of one slot together and drops the oldest of a ninth', async (t) => {
    const dir = directory(t);
    const tokens = collidingTokens(9);
    const asked = [];
    const fetchRoute = async (url) => {
      const token = url.pathname.split('/')[2];
      asked.push(token);
      return route('opus', `label-${token}`);
    };
    const ask = (token, nowMs) => proxyModelDisplayName('opus', dir, { env: envFor(token), nowMs, fetchRoute });
    for (const [i, token] of tokens.slice(0, 8).entries()) assert.equal(await ask(token, 1000 + i), `label-${token}`);
    assert.equal(slotFiles(dir).length, 1, 'one slot');
    for (const token of tokens.slice(0, 8)) assert.equal(await ask(token, 2000), `label-${token}`);
    assert.equal(asked.length, 8, 'a neighbour in the slot is not forgotten');

    assert.equal(await ask(tokens[8], 3000), `label-${tokens[8]}`);
    const keys = entriesIn(dir).map((entry) => entry.key);
    assert.equal(keys.length, 8);
    assert.equal(keys.includes(keyOf(envFor(tokens[0]), 'opus')), false, 'the oldest is dropped');
    assert.equal(keys.includes(keyOf(envFor(tokens[8]), 'opus')), true);
    assert.equal(await ask(tokens[0], 3500), `label-${tokens[0]}`);
    assert.equal(asked.length, 10, 'the dropped key is asked again');
    assert.equal(await ask(tokens[8], 3600), `label-${tokens[8]}`);
    assert.equal(asked.length, 10);
  });

  it('replaces a slot file of another shape instead of keeping it forever', async (t) => {
    const slot = slotOf(env, 'opus');
    const shapes = [
      'not json',
      JSON.stringify({ kind: 'cah-proxy-model:v1', key: 'x', label: 'old', capturedAt: 1000 }),
      'x'.repeat(20 * 1024),
      JSON.stringify({ kind: 'cah-proxy-model:v2', entries: [{ nonsense: true }, null, 7] }),
    ];
    for (const content of shapes) {
      const dir = directory(t);
      writeFileSync(join(dir, slot), content);
      assert.equal(await proxyModelDisplayName('opus', dir, { env, nowMs: 1000, fetchRoute: async () => route('opus') }), 'backend-model');
      const record = JSON.parse(readFileSync(join(dir, slot), 'utf8'));
      assert.equal(record.kind, 'cah-proxy-model:v2');
      assert.equal(record.entries.length, 1);
    }
  });

  it('leaves alone a slot it cannot own: a folder, or a file over 1 MiB', async (t) => {
    const slot = slotOf(env, 'opus');
    let called = false;
    const fetchRoute = async () => { called = true; return route('opus'); };
    const folder = directory(t);
    mkdirSync(join(folder, slot));
    assert.equal(await proxyModelDisplayName('opus', folder, { env, nowMs: 1000, fetchRoute }), null);
    assert.equal(statSync(join(folder, slot)).isDirectory(), true);

    const big = directory(t);
    writeFileSync(join(big, slot), Buffer.alloc(1024 * 1024 + 1));
    assert.equal(await proxyModelDisplayName('opus', big, { env, nowMs: 1000, fetchRoute }), null);
    assert.equal(statSync(join(big, slot)).size, 1024 * 1024 + 1);
    assert.equal(called, false);
  });

  it('neither reads nor touches the cache files of the older version', async (t) => {
    const dir = directory(t);
    const old = join(dir, 'proxy-model-7.json');
    const text = JSON.stringify({ kind: 'cah-proxy-model:v1', key: keyOf(env, 'opus'), label: 'old-label', capturedAt: 1000 }) + '\n';
    writeFileSync(old, text);
    assert.equal(await proxyModelDisplayName('opus', dir, { env, nowMs: 1000, fetchRoute: async () => route('opus', 'new-label') }), 'new-label');
    assert.equal(readFileSync(old, 'utf8'), text);
  });

  it('uses the local authenticated endpoint without following redirects', async (t) => {
    let redirect = false;
    const base = await listen(t, (req, res) => {
      if (redirect) { res.writeHead(302, { Location: 'http://example.test/' }); res.end(); return; }
      assert.equal(req.url, '/call/private-token/model?requested=opus');
      res.end(JSON.stringify(route('opus')));
    });
    const localEnv = { ...env, ANTHROPIC_BASE_URL: base };
    assert.equal(await proxyModelDisplayName('opus', directory(t), { env: localEnv }), 'backend-model');
    redirect = true;
    assert.equal(await proxyModelDisplayName('opus', directory(t), { env: localEnv }), null);
  });

  it('tells a failure that may pass from the proxy\'s own answer, on a real socket', async (t) => {
    let mode = 'ok';
    const base = await listen(t, (req, res) => {
      if (mode === 'drop') { req.socket.destroy(); return; }
      if (mode === 'mid-body') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"kind":"ccgp:model-');
        setTimeout(() => req.socket.destroy(), 20);
        return;
      }
      if (mode === 'redirect') { res.writeHead(302, { Location: '/elsewhere' }); res.end(); return; }
      if (/^status-\d+$/.test(mode)) { res.writeHead(Number(mode.slice(7))); res.end(); return; }
      if (mode === 'oversized') { res.end(JSON.stringify({ ...route('opus'), padding: 'x'.repeat(5000) })); return; }
      if (mode === 'invalid-json') { res.end('{invalid'); return; }
      res.end(JSON.stringify(route('opus')));
    });
    const localEnv = { ...env, ANTHROPIC_BASE_URL: base };
    const table = [
      ['ok', 'ok', null, 'backend-model'],
      ['status-404', 'definitive', 'status-404', null],
      ['status-401', 'definitive', 'status-401', null],
      ['redirect', 'definitive', 'status-302', null],
      ['oversized', 'definitive', 'oversized', null],
      ['invalid-json', 'definitive', 'invalid-json', null],
      ['status-503', 'transient', 'status-503', null],
      ['status-429', 'transient', 'status-429', null],
      ['status-408', 'transient', 'status-408', null],
      ['drop', 'transient', 'network', null],
      ['mid-body', 'transient', 'network', null],
    ];
    for (const [name, outcome, reason, label] of table) {
      mode = name;
      const dir = directory(t);
      assert.equal(await proxyModelDisplayName('opus', dir, { env: localEnv, nowMs: 1000 }), label, name);
      const [entry] = entriesIn(dir);
      assert.deepEqual({ outcome: entry.outcome, reason: entry.reason }, { outcome, reason }, name);
    }
  });

  it('gives a server that never answers a second, then treats it as a failure that may pass', async (t) => {
    const base = await listen(t, () => {});
    const dir = directory(t);
    const started = Date.now();
    assert.equal(await proxyModelDisplayName('opus', dir, { env: { ...env, ANTHROPIC_BASE_URL: base }, nowMs: 1000 }), null);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 900 && elapsed < 5000, `waited ${elapsed} ms`);
    const [entry] = entriesIn(dir);
    assert.deepEqual({ outcome: entry.outcome, reason: entry.reason }, { outcome: 'transient', reason: 'timeout' });
  });
});
