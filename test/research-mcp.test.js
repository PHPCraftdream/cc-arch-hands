import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from '../test-support/cli-sandbox.js';
import { startMcpServer } from '../test-support/mcp-stdio-client.js';

const SERVER = fileURLToPath(new URL('../templates/skills/research/scripts/mcp-server.mjs', import.meta.url));
const MAX_BYTES = 2 * 1024 * 1024;
const FROZEN_MS = Date.UTC(2026, 10, 30, 12, 0, 0);
const TOOL = 'dump_result';

// The server's project is CLAUDE_PROJECT_DIR; its working directory is another
// folder, so a dump that lands in the wrong one shows.
function setup(t, options = {}) {
  const project = tempDir(t, 'research-project');
  const elsewhere = tempDir(t, 'research-cwd');
  const server = startMcpServer(t, SERVER, { cwd: elsewhere, env: { CLAUDE_PROJECT_DIR: project }, ...options });
  return { project, elsewhere, server };
}

const dumpsIn = (project) => {
  const dir = join(project, 'docs', 'research');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

function saved(project, text) {
  const match = text.match(/^Saved: (docs\/research\/.+\.md) \((\d+) bytes\)$/);
  assert.ok(match, text);
  return { rel: match[1], bytes: Number(match[2]), path: join(project, ...match[1].split('/')) };
}

// The server reads the clock through Date only; this preload pins it so two
// dumps of one title meet in the same second.
function frozenClock(t) {
  const file = join(tempDir(t, 'research-clock'), 'freeze-clock.mjs');
  writeFileSync(file, [
    `const FIXED = ${FROZEN_MS};`,
    'const RealDate = Date;',
    'globalThis.Date = class extends RealDate {',
    '  constructor(...args) { super(...(args.length ? args : [FIXED])); }',
    '  static now() { return FIXED; }',
    '};',
    '',
  ].join('\n'));
  return ['--import', pathToFileURL(file).href];
}

function frozenStamp() {
  const d = new Date(FROZEN_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

describe('dump-result MCP server: protocol', () => {
  it('answers initialize with the asked protocol, or the latest one for an unknown ask', async (t) => {
    const { server } = setup(t);
    const asked = await server.call('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(asked.result.protocolVersion, '2024-11-05');
    const unknown = await server.call('initialize', { protocolVersion: '1999-01-01' });
    assert.equal(unknown.result.protocolVersion, '2025-06-18');
    const bare = await server.call('initialize');
    assert.equal(bare.result.protocolVersion, '2025-06-18');
    assert.deepEqual(bare.result.capabilities, { tools: {} });
    assert.equal(bare.result.serverInfo.name, 'dump-result');
    await server.close();
  });

  it('lists exactly one tool, dump_result, that takes an id, a title and the content', async (t) => {
    const { server } = setup(t);
    const { tools } = (await server.call('tools/list')).result;
    assert.equal(tools.length, 1);
    const [tool] = tools;
    assert.equal(tool.name, TOOL);
    assert.deepEqual(tool.inputSchema.required, ['id', 'content']);
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['content', 'id', 'title']);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.match(tool.description, /answers with one string, `Saved: <path> \(<bytes> bytes\)`/);
    assert.match(tool.inputSchema.properties.id.description, /ASCII letters and digits in kebab-case/);
    const shown = JSON.stringify(tool);
    assert.doesNotMatch(shown, /report|file ?name|overwrite|\bdirector|folder/i, 'the schema says nothing about files');
    await server.close();
  });

  it('answers ping, rejects unknown methods, tools and malformed input, and ignores notifications', async (t) => {
    const { server } = setup(t);
    const ping = await server.call('ping');
    assert.deepEqual(ping.result, {});

    // A reply to the notification would arrive first and carry another id.
    server.notify('notifications/initialized');
    server.write('');
    assert.equal((await server.call('ping')).id, 2);

    assert.equal((await server.call('resources/list')).error.code, -32601);
    assert.equal((await server.call('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
    assert.equal((await server.call('tools/call')).error.code, -32602);

    const malformed = await server.raw('{not json');
    assert.equal(malformed.id, null);
    assert.equal(malformed.error.code, -32700);
    const noMethod = await server.raw(JSON.stringify({ jsonrpc: '2.0', id: 9 }));
    assert.equal(noMethod.id, 9);
    assert.equal(noMethod.error.code, -32600);
    await server.close();
  });

  it('answers a batch with one array and leaves out the notifications in it', async (t) => {
    const { server } = setup(t);
    const replies = await server.raw(JSON.stringify([
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b', method: 'ping' },
    ]));
    assert.deepEqual(replies.map((r) => r.id), ['a', 'b']);
    await server.close();
  });

  it('reads requests that end in CRLF', async (t) => {
    const { server } = setup(t);
    const reply = await server.raw(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\r`);
    assert.equal(reply.id, 1);
    await server.close();
  });
});

describe('dump_result: where and how a dump is written', () => {
  it('writes under docs/research of CLAUDE_PROJECT_DIR and reports a path relative to it', async (t) => {
    const { project, elsewhere, server } = setup(t);
    const { text, isError } = await server.tool(TOOL, { id: 'first-dump', title: 'First dump', content: 'Body' });
    assert.equal(isError, false);
    const file = saved(project, text);
    assert.match(file.rel, /^docs\/research\/\d{8}-\d{6}-first-dump\.md$/);
    assert.equal(readFileSync(file.path, 'utf8'), '# First dump\n\nBody\n');
    assert.equal(file.bytes, statSync(file.path).size);
    assert.equal(existsSync(join(elsewhere, 'docs')), false, 'the working directory is not the project');
    await server.close();
  });

  it('falls back to the working directory when CLAUDE_PROJECT_DIR is not set', async (t) => {
    const cwd = tempDir(t, 'research-cwd-only');
    const server = startMcpServer(t, SERVER, { cwd, env: { CLAUDE_PROJECT_DIR: null } });
    const { text } = await server.tool(TOOL, { title: 'Here', content: 'x' });
    assert.ok(existsSync(saved(cwd, text).path));
    await server.close();
  });

  it('creates docs/research when it is missing and keeps what is already there', async (t) => {
    const { project, server } = setup(t);
    const first = saved(project, (await server.tool(TOOL, { id: 'one', content: 'a' })).text);
    const second = saved(project, (await server.tool(TOOL, { id: 'two', content: 'b' })).text);
    assert.notEqual(first.rel, second.rel);
    assert.deepEqual(dumpsIn(project), [first.rel, second.rel].map((rel) => rel.split('/').pop()).sort());
    await server.close();
  });

  it('counts UTF-8 bytes, not characters', async (t) => {
    const { project, server } = setup(t);
    const { text } = await server.tool(TOOL, { content: '\u00e9' });
    const file = saved(project, text);
    assert.equal(file.bytes, 3, 'two bytes for the letter and one for the final newline');
    assert.equal(statSync(file.path).size, 3);
    await server.close();
  });

  it('builds the name from the id alone, as lowercase ASCII words joined by hyphens', async (t) => {
    const { project, server } = setup(t);
    const nameOf = async (args) => saved(project, (await server.tool(TOOL, { content: 'x', ...args })).text).rel.split('/').pop();
    const tail = async (args) => (await nameOf(args)).replace(/^\d{8}-\d{6}-/, '');
    assert.equal(await tail({ id: 'installer-write-order' }), 'installer-write-order.md');
    // Every id differs: two dumps of one id in one second would get "-2".
    assert.equal(await tail({ id: '  Installer Write_Order V2!  ' }), 'installer-write-order-v2.md');
    assert.equal(await tail({ id: 'café au lait' }), 'caf-au-lait.md', 'a letter outside ASCII is a separator');
    assert.equal(await tail({ id: 'résumé-αβγ-2' }), 'r-sum-2.md');
    assert.equal(await tail({ id: 'Version 2' }), 'version-2.md', 'a digit is kept');
    assert.equal(await tail({ id: 'a/../b\\c:d' }), 'a-b-c-d.md', 'no path survives in a name');
    assert.equal(await tail({ id: '..', title: 'T' }), 'result.md');
    for (const name of dumpsIn(project)) assert.match(name, /^[a-z0-9-]+\.md$/, name);
    await server.close();
  });

  it('the title, whatever its letters, never reaches the name', async (t) => {
    const { project, server } = setup(t);
    const { text } = await server.tool(TOOL, { id: 'write-order', title: 'αβγ é', content: 'x' });
    assert.match(saved(project, text).rel, /^docs\/research\/\d{8}-\d{6}-write-order\.md$/);
    const none = await server.tool(TOOL, { title: 'Only a title', content: 'x' });
    assert.match(saved(project, none.text).rel, /-result(?:-\d+)?\.md$/, 'a title is not an id');
    await server.close();
  });

  it('caps the id at 60 characters and never ends it in a hyphen; an id with no ASCII letter or digit becomes "result"', async (t) => {
    const { project, server } = setup(t);
    const long = saved(project, (await server.tool(TOOL, { id: 'x'.repeat(100), content: 'x' })).text);
    assert.match(long.rel, /^docs\/research\/\d{8}-\d{6}-x{60}\.md$/);
    const hyphens = saved(project, (await server.tool(TOOL, { id: 'a '.repeat(40), content: 'x' })).text);
    assert.match(hyphens.rel, /^docs\/research\/\d{8}-\d{6}-(?:a-){29}a\.md$/);
    for (const id of ['***', 'αβγ', '', null, undefined]) {
      const bare = saved(project, (await server.tool(TOOL, { id, content: 'x' })).text);
      assert.match(bare.rel, /^docs\/research\/\d{8}-\d{6}-result(?:-\d+)?\.md$/, JSON.stringify(id));
    }
    await server.close();
  });

  it('ignores the arguments of the older tool, so none of them steers the path', async (t) => {
    const { project, elsewhere, server } = setup(t);
    const { text } = await server.tool(TOOL, { id: 'kept', content: 'x', filename: '../../escape', overwrite: true });
    assert.match(saved(project, text).rel, /^docs\/research\/\d{8}-\d{6}-kept\.md$/);
    assert.equal(dumpsIn(project).length, 1);
    assert.deepEqual(readdirSync(project), ['docs'], 'nothing is written outside docs/research');
    assert.equal(existsSync(join(elsewhere, 'escape.md')), false);
    await server.close();
  });

  it('adds the title as an H1 unless the content already starts with one', async (t) => {
    const { project, server } = setup(t);
    const write = async (args) => readFileSync(saved(project, (await server.tool(TOOL, args)).text).path, 'utf8');
    assert.equal(await write({ title: 'A', content: 'Body' }), '# A\n\nBody\n');
    assert.equal(await write({ title: 'B', content: '# Own\n\nBody\n' }), '# Own\n\nBody\n');
    assert.equal(await write({ title: 'C', content: '## Key points\n\nx' }), '# C\n\n## Key points\n\nx\n');
    assert.equal(await write({ title: 'D', content: '#hashtag text' }), '# D\n\n#hashtag text\n');
    assert.equal(await write({ title: 'E\n  second   line', content: 'x' }), '# E second line\n\nx\n');
    assert.equal(await write({ content: 'no title' }), 'no title\n');
    assert.equal(await write({ content: 'ends\n' }), 'ends\n');
    await server.close();
  });
});

describe('dump_result: never overwrites', () => {
  it('numbers a dump whose id and second are already taken, and never replaces one', async (t) => {
    const { project, server } = setup(t, { nodeArgs: frozenClock(t) });
    const stamp = frozenStamp();
    const names = [];
    for (const body of ['first', 'second', 'third']) {
      const file = saved(project, (await server.tool(TOOL, { id: 'same', title: 'Same', content: body })).text);
      names.push(file.rel.split('/').pop());
      assert.equal(readFileSync(file.path, 'utf8'), `# Same\n\n${body}\n`);
    }
    assert.deepEqual(names, [`${stamp}-same.md`, `${stamp}-same-2.md`, `${stamp}-same-3.md`]);
    assert.deepEqual(dumpsIn(project), [...names].sort(), 'all three files exist');
    await server.close();
  });

  it('stops after 99 dumps of one id in one second and says so', async (t) => {
    const { project, server } = setup(t, { nodeArgs: frozenClock(t) });
    for (let n = 1; n <= 99; n++) {
      const { isError } = await server.tool(TOOL, { id: 'same', content: String(n) });
      assert.equal(isError, false, `dump ${n}`);
    }
    const last = await server.tool(TOOL, { id: 'same', content: '100' });
    assert.equal(last.isError, true);
    assert.match(last.text, /^Error: no free slot for \d{8}-\d{6}-same$/);
    assert.equal(dumpsIn(project).length, 99);
    await server.close();
  });
});

describe('dump_result: refusals leave nothing behind', () => {
  it('rejects arguments of the wrong shape', async (t) => {
    const { project, server } = setup(t);
    const refused = async (args, message) => {
      const { text, isError } = await server.tool(TOOL, args);
      assert.equal(isError, true, JSON.stringify(args));
      assert.equal(text, `Error: ${message}`);
    };
    await refused({}, 'content: required non-empty string');
    await refused({ content: '' }, 'content: required non-empty string');
    await refused({ content: ' \n\t' }, 'content: required non-empty string');
    await refused({ content: 5 }, 'content: required non-empty string');
    await refused({ content: 'x', title: 5 }, 'title: must be a string');
    await refused({ content: 'x', id: 5 }, 'id: must be a string');
    await refused([], 'arguments: must be an object');
    await refused('text', 'arguments: must be an object');

    const missing = await server.call('tools/call', { name: TOOL });
    assert.equal(missing.result.isError, true);
    assert.equal(missing.result.content[0].text, 'Error: content: required non-empty string');
    assert.equal(existsSync(join(project, 'docs')), false);
    await server.close();
  });

  it('limits the written file to 2 MiB, title heading included', async (t) => {
    const { project, server } = setup(t);
    const over = await server.tool(TOOL, { content: 'a'.repeat(MAX_BYTES) });
    assert.equal(over.isError, true);
    assert.equal(over.text, `Error: content: ${MAX_BYTES + 1} bytes, limit is ${MAX_BYTES}`);
    const overWithTitle = await server.tool(TOOL, { title: 'T', content: 'a'.repeat(MAX_BYTES - 5) });
    assert.equal(overWithTitle.isError, true, 'the "# T" heading counts');
    assert.equal(existsSync(join(project, 'docs')), false, 'a refused dump creates no folder');

    const exact = await server.tool(TOOL, { title: 'T', content: 'a'.repeat(MAX_BYTES - 6) });
    assert.equal(exact.isError, false, exact.text);
    const file = saved(project, exact.text);
    assert.equal(file.bytes, MAX_BYTES);
    assert.equal(statSync(file.path).size, MAX_BYTES);
    await server.close();
  });
});
