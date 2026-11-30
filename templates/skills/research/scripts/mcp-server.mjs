#!/usr/bin/env node
// MCP stdio server `dump-result`. Its one tool, dump_result, saves a Markdown
// dump under <project>/docs/research and returns the path. The project is
// CLAUDE_PROJECT_DIR (set by Claude Code), else the working directory.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AUTO_SUFFIX = 99;
const LATEST_PROTOCOL = '2025-06-18';
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

const TOOL = {
  name: 'dump_result',
  description:
    'Takes the result of a research task as a Markdown dump and answers with one string, '
    + '`Saved: <path> (<bytes> bytes)`: pass that string on unchanged. Replaces nothing unless overwrite=true.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short title of the result; used as the H1 and in the name.' },
      content: { type: 'string', description: 'The full description of the research results in Markdown.' },
      filename: {
        type: 'string',
        description: 'Optional name without directories (.md is appended automatically).',
      },
      overwrite: { type: 'boolean', description: 'Allow replacing an existing dump of the same name.' },
    },
    required: ['content'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

function slugify(text) {
  const slug = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // Cut by code point: a UTF-16 cut can leave half of a surrogate pair.
  return Array.from(slug).slice(0, 60).join('').replace(/-+$/g, '') || 'dump';
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function explicitName(filename) {
  const name = filename.trim().replace(/\.md$/i, '');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._ -]*$/u.test(name) || name.includes('..') || /[. ]$/.test(name)) {
    throw new Error("filename: only letters, digits, '.', '_', '-' and space are allowed; no directories or '..'");
  }
  if (RESERVED.test(name.split('.')[0])) throw new Error('filename: reserved Windows device name');
  return name;
}

// Creates the file without replacing anything; false when the name is taken.
function createFile(path, body, overwrite) {
  try {
    writeFileSync(path, body, { encoding: 'utf8', flag: overwrite ? 'w' : 'wx' });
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
  if (args.filename !== undefined && args.filename !== null && typeof args.filename !== 'string') {
    throw new Error('filename: must be a string');
  }

  const title = (args.title ?? '').replace(/\s+/g, ' ').trim();
  let body = args.content;
  if (title && !/^\s*#[ \t]/.test(body)) body = `# ${title}\n\n${body}`;
  if (!body.endsWith('\n')) body += '\n';
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > MAX_BYTES) throw new Error(`content: ${bytes} bytes, limit is ${MAX_BYTES}`);

  const name = args.filename ? explicitName(args.filename) : null;
  const root = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const dir = join(root, 'docs', 'research');
  mkdirSync(dir, { recursive: true });

  let target = null;
  if (name !== null) {
    const path = join(dir, `${name}.md`);
    if (!createFile(path, body, args.overwrite === true)) {
      throw new Error(`file already exists: ${name}.md (pass overwrite=true to replace it)`);
    }
    target = path;
  } else {
    const base = `${stamp()}-${slugify(title)}`;
    for (let n = 1; n <= MAX_AUTO_SUFFIX && !target; n++) {
      const path = join(dir, `${n === 1 ? base : `${base}-${n}`}.md`);
      if (createFile(path, body, false)) target = path;
    }
    if (!target) throw new Error(`no free file name for ${base}.md`);
  }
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
