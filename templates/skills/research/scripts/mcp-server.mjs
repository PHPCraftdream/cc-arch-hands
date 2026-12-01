#!/usr/bin/env node
// MCP stdio server `dump-result`. Its one tool, dump_result, saves a Markdown
// dump as <project>/docs/research/<stamp>-<id>.md and returns the path. The
// project is CLAUDE_PROJECT_DIR (set by Claude Code), else the working directory.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AUTO_SUFFIX = 99;
const LATEST_PROTOCOL = '2025-06-18';
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

const TOOL = {
  name: 'dump_result',
  description:
    'Takes the result of a research task as a Markdown dump and answers with one string, '
    + '`Saved: <path> (<bytes> bytes)`: pass that string on unchanged.',
  inputSchema: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Short identifier of the result: ASCII letters and digits in kebab-case '
          + '(lowercase words joined by hyphens), for example `installer-write-order`.',
      },
      title: { type: 'string', description: 'Short title of the result; used as the H1.' },
      content: { type: 'string', description: 'The full description of the research results in Markdown.' },
    },
    required: ['id', 'content'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

// The name of a dump is built from the id alone and holds only [a-z0-9-];
// an id with no ASCII letter or digit becomes "result".
function slugify(id) {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, 60).replace(/-+$/g, '') || 'result';
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Creates the file without replacing anything; false when the name is taken.
function createFile(path, body) {
  try {
    writeFileSync(path, body, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

function dumpResult(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments: must be an object');
  if (typeof args.content !== 'string' || args.content.trim() === '') {
    throw new Error('content: required non-empty string');
  }
  if (args.title !== undefined && typeof args.title !== 'string') throw new Error('title: must be a string');
  if (args.id !== undefined && args.id !== null && typeof args.id !== 'string') throw new Error('id: must be a string');

  const title = (args.title ?? '').replace(/\s+/g, ' ').trim();
  let body = args.content;
  if (title && !/^\s*#[ \t]/.test(body)) body = `# ${title}\n\n${body}`;
  if (!body.endsWith('\n')) body += '\n';
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > MAX_BYTES) throw new Error(`content: ${bytes} bytes, limit is ${MAX_BYTES}`);

  const root = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const dir = join(root, 'docs', 'research');
  mkdirSync(dir, { recursive: true });

  let target = null;
  const base = `${stamp()}-${slugify(args.id ?? '')}`;
  for (let n = 1; n <= MAX_AUTO_SUFFIX && !target; n++) {
    const path = join(dir, `${n === 1 ? base : `${base}-${n}`}.md`);
    if (createFile(path, body)) target = path;
  }
  if (!target) throw new Error(`no free slot for ${base}`);
  return `Saved: ${relative(root, target).split(sep).join('/')} (${bytes} bytes)`;
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function handle(message) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
    return message && message.id !== undefined ? fail(message.id, -32600, 'Invalid Request') : null;
  }
  const { id, method, params } = message;
  if (id === undefined || id === null) return null; // a notification takes no reply

  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.has(asked) ? asked : LATEST_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'dump-result', version: '1.0.0' },
      });
    }
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: [TOOL] });
    case 'tools/call': {
      if (!params || params.name !== TOOL.name) return fail(id, -32602, `Unknown tool: ${params && params.name}`);
      try {
        return reply(id, { content: [{ type: 'text', text: dumpResult(params.arguments ?? {}) }] });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    send(fail(null, -32700, 'Parse error'));
    return;
  }
  if (Array.isArray(parsed)) {
    const out = parsed.map(handle).filter(Boolean);
    if (out.length > 0) send(out);
  } else {
    const out = handle(parsed);
    if (out) send(out);
  }
});
