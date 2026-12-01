import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { join } from 'node:path';
import { captureRegularFileSnapshot, writeFileAtomic } from './fsutil.js';
import { lstatMaybe } from './fs-atomic-identity.js';

const FRESH_MS = 60_000; // an answer, good or refused, is reused this long
const RETRY_MS = 5_000; // after a failure that may pass: ask again no sooner
const KEEP_MS = 24 * 60 * 60_000; // the last good label outlives failures this long
const TIMEOUT_MS = 1000;
const MAX_BODY = 4096;
const SLOTS = 64;
const SLOT_ENTRIES = 8;
const MAX_FILE = 16 * 1024;
const MAX_READ = 1024 * 1024; // a bigger file is left alone
const KIND = 'cah-proxy-model:v2';
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]\-]{0,255}$/;
const REASON = /^[a-z0-9-]{1,40}$/;
const OUTCOMES = ['ok', 'transient', 'definitive'];

// Only the explicit ccgp launcher context enables this optional integration.
export function proxyModelEndpoint(env, requested) {
  if (env?.ANTHROPIC_AUTH_TOKEN !== 'ccgp' || typeof requested !== 'string' || !MODEL_ID.test(requested)) return null;
  try {
    const url = new URL(env.ANTHROPIC_BASE_URL);
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
        || url.username || url.password || url.search || url.hash
        || !/^\/call\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null;
    url.pathname = url.pathname.replace(/\/$/, '') + '/model';
    url.searchParams.set('requested', requested);
    return url;
  } catch {
    return null;
  }
}

// A fetch answers with the parsed body, or with { failure, transient }:
// transient failures (no answer in time, a dropped connection, 5xx) may pass,
// the others (404, a redirect, a broken body) are the proxy's answer.
const failure = (reason, transient) => ({ failure: reason, transient });

function fetchRoute(url) {
  return new Promise((resolve) => {
    let request;
    let timer;
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => { finish(failure('timeout', true)); request?.destroy(); }, TIMEOUT_MS);
    try {
      request = get(url, { agent: false }, (response) => {
        const code = response.statusCode;
        if (code !== 200) {
          finish(failure(`status-${code}`, code >= 500 || code === 408 || code === 429));
          response.destroy();
          return;
        }
        let size = 0;
        const chunks = [];
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY) { finish(failure('oversized', false)); response.destroy(); return; }
          chunks.push(chunk);
        });
        response.on('error', () => finish(failure('network', true)));
        response.on('close', () => finish(failure('network', true)));
        response.on('end', () => {
          try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { finish(failure('invalid-json', false)); }
        });
      });
      request.on('error', () => finish(failure('network', true)));
    } catch {
      finish(failure('network', true));
    }
  });
}

function classify(result, requested) {
  if (typeof result?.failure === 'string' && typeof result.transient === 'boolean') {
    return { reason: REASON.test(result.failure) ? result.failure : 'error', transient: result.transient };
  }
  if (!result || typeof result !== 'object') return { reason: 'no-response', transient: true };
  if (result.kind !== 'ccgp:model-route:v1') return { reason: 'contract', transient: false };
  if (result.requestedModel !== requested) return { reason: 'mismatch', transient: false };
  if (typeof result.backendModel !== 'string' || !MODEL_ID.test(result.backendModel)) {
    return { reason: 'unsafe-label', transient: false };
  }
  return { label: result.backendModel };
}

const validEntry = (e) => e && typeof e === 'object' && /^[0-9a-f]{64}$/.test(e.key)
  && OUTCOMES.includes(e.outcome) && Number.isFinite(e.checkedAt)
  && (e.label === null || (typeof e.label === 'string' && MODEL_ID.test(e.label)))
  && (e.labelAt === null || Number.isFinite(e.labelAt))
  && (e.reason === null || (typeof e.reason === 'string' && REASON.test(e.reason)));

// The last good label while it is still young enough to trust.
const goodLabel = (entry, now) => (entry.label !== null && entry.labelAt !== null
  && entry.labelAt <= now && now - entry.labelAt < KEEP_MS ? entry.label : null);

// The label to show without asking again, or undefined when it is time to ask.
function reuse(entry, now) {
  if (!entry || entry.checkedAt > now) return undefined;
  const window = entry.outcome === 'transient' ? RETRY_MS : FRESH_MS;
  return now - entry.checkedAt < window ? goodLabel(entry, now) : undefined;
}

// A slot holds the entries of every key that hashes to it. A file of another
// shape counts as empty and is replaced; a link, a folder or a huge file is left.
function readSlot(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const info = lstatMaybe(path);
      if (info && (!info.isFile() || info.size > BigInt(MAX_READ))) return null;
      const snapshot = captureRegularFileSnapshot(path);
      let entries = [];
      if (snapshot.present && snapshot.content.length <= MAX_FILE) {
        try {
          const record = JSON.parse(snapshot.content.toString('utf8'));
          if (record?.kind === KIND && Array.isArray(record.entries)) entries = record.entries.filter(validEntry);
        } catch { /* replaced below */ }
      }
      return { entries, expected: snapshot.expectedDestination };
    } catch { /* another process swapped the file: look again */ }
  }
  return null; // unreadable: no request that nothing could keep
}

// Cache only labels and a hash of the authenticated endpoint, never its URL.
export async function proxyModelDisplayName(requested, directory, options = {}) {
  const url = proxyModelEndpoint(options.env ?? process.env, requested);
  if (!url) return null;
  const now = options.nowMs ?? Date.now();
  const key = createHash('sha256').update(url.href).digest('hex');
  const path = join(directory, `proxy-label-${Number.parseInt(key.slice(0, 2), 16) % SLOTS}.json`);
  const slot = readSlot(path);
  if (!slot) return null;
  const previous = slot.entries.find((e) => e.key === key);
  const cached = reuse(previous, now);
  if (cached !== undefined) return cached;

  let answer;
  try {
    answer = classify(await (options.fetchRoute ?? fetchRoute)(url), requested);
  } catch {
    answer = { reason: 'error', transient: true };
  }
  let next;
  if (answer.label !== undefined) {
    next = { key, outcome: 'ok', label: answer.label, labelAt: now, checkedAt: now, reason: null };
  } else if (answer.transient) {
    const kept = previous && goodLabel(previous, now) !== null ? previous : null;
    next = { key, outcome: 'transient', label: kept?.label ?? null, labelAt: kept?.labelAt ?? null,
      checkedAt: now, reason: answer.reason };
  } else {
    next = { key, outcome: 'definitive', label: null, labelAt: null, checkedAt: now, reason: answer.reason };
  }

  const entries = [next, ...slot.entries.filter((e) => e.key !== key)]
    .sort((a, b) => b.checkedAt - a.checkedAt).slice(0, SLOT_ENTRIES);
  try {
    writeFileAtomic(path, JSON.stringify({ kind: KIND, entries }) + '\n', {
      expectedDestination: slot.expected, waitForFence: false, mode: 0o600,
    });
  } catch { /* best effort: a racing writer keeps its own update */ }
  return goodLabel(next, now);
}
