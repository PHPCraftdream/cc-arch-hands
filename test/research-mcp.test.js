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

  it('lists exactly one tool, dump_result, and it requires content', async (t) => {
    const { server } = setup(t);
    const { tools } = (await server.call('tools/list')).result;
    assert.equal(tools.length, 1);
    const [tool] = tools;
    assert.equal(tool.name, TOOL);
    assert.deepEqual(tool.inputSchema.required, ['content']);
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['content', 'filename', 'overwrite', 'title']);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.match(tool.description, /answers with one string, `Saved: <path> \(<bytes> bytes\)`/);
    assert.doesNotMatch(tool.description, /report/i);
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
    const { text, isError } = await server.tool(TOOL, { title: 'First dump', content: 'Body' });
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
    const first = saved(project, (await server.tool(TOOL, { title: 'One', content: 'a' })).text);
    const second = saved(project, (await server.tool(TOOL, { title: 'Two', content: 'b' })).text);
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

  it('keeps letters of any alphabet in the file name', async (t) => {
    const { project, server } = setup(t);
    const { text } = await server.tool(TOOL, { title: 'R\u00e9sum\u00e9 na\u00efve \u03b1\u03b2\u03b3 / 2', content: 'x' });
    assert.match(saved(project, text).rel, /-r\u00e9sum\u00e9-na\u00efve-\u03b1\u03b2\u03b3-2\.md$/);
    await server.close();
  });

  it('caps the slug at 60 characters, never ends it in a dash, and falls back to "dump"', async (t) => {
    const { project, server } = setup(t);
    const long = saved(project, (await server.tool(TOOL, { title: 'x'.repeat(100), content: 'x' })).text);
    assert.match(long.rel, /^docs\/research\/\d{8}-\d{6}-x{60}\.md$/);
    const dashes = saved(project, (await server.tool(TOOL, { title: 'a '.repeat(40), content: 'x' })).text);
    assert.match(dashes.rel, /^docs\/research\/\d{8}-\d{6}-(?:a-){29}a\.md$/);
    const bare = saved(project, (await server.tool(TOOL, { title: '***', content: 'x' })).text);
    assert.match(bare.rel, /-dump\.md$/);
    const none = saved(project, (await server.tool(TOOL, { content: 'x' })).text);
    assert.match(none.rel, /-dump(?:-\d+)?\.md$/);
    await server.close();
  });

  it('cuts the slug between code points, never inside a surrogate pair', async (t) => {
    const { project, server } = setup(t);
    const astral = '\u{1d538}'; // a letter outside the BMP: two UTF-16 units
    const cut = saved(project, (await server.tool(TOOL, { title: `${'x'.repeat(59)}${astral}tail`, content: 'x' })).text);
    assert.match(cut.rel, new RegExp(`-x{59}${astral}\\.md$`, 'u'));
    assert.equal(cut.rel.includes('�'), false, 'no replacement character in the name');
    assert.equal(existsSync(cut.path), true, 'the reported path is the file on disk');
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
  it('numbers a dump whose title and second are already taken', async (t) => {
    const { project, server } = setup(t, { nodeArgs: frozenClock(t) });
    const stamp = frozenStamp();
    const names = [];
    for (const body of ['first', 'second', 'third']) {
      const file = saved(project, (await server.tool(TOOL, { title: 'Same', content: body })).text);
      names.push(file.rel.split('/').pop());
      assert.equal(readFileSync(file.path, 'utf8'), `# Same\n\n${body}\n`);
    }
    assert.deepEqual(names, [`${stamp}-same.md`, `${stamp}-same-2.md`, `${stamp}-same-3.md`]);
    assert.deepEqual(dumpsIn(project), [...names].sort(), 'all three files exist');
    await server.close();
  });

  it('stops after 99 files of one name and says so', async (t) => {
    const { project, server } = setup(t, { nodeArgs: frozenClock(t) });
    for (let n = 1; n <= 99; n++) {
      const { isError } = await server.tool(TOOL, { title: 'Same', content: String(n) });
      assert.equal(isError, false, `dump ${n}`);
    }
    const last = await server.tool(TOOL, { title: 'Same', content: '100' });
    assert.equal(last.isError, true);
    assert.match(last.text, /^Error: no free file name for \d{8}-\d{6}-same\.md$/);
    assert.equal(dumpsIn(project).length, 99);
    await server.close();
  });

  it('writes an explicit filename and replaces it only with overwrite=true', async (t) => {
    const { project, server } = setup(t);
    const path = join(project, 'docs', 'research', 'Notes 1.v2.md');
    const first = await server.tool(TOOL, { content: 'one', filename: 'Notes 1.v2' });
    assert.equal(first.text, 'Saved: docs/research/Notes 1.v2.md (4 bytes)');
    assert.equal(first.isError, false);

    for (const overwrite of [undefined, false, 'true', 1]) {
      const again = await server.tool(TOOL, { content: 'two', filename: 'Notes 1.v2', overwrite });
      assert.equal(again.isError, true, String(overwrite));
      assert.equal(again.text, 'Error: file already exists: Notes 1.v2.md (pass overwrite=true to replace it)');
      assert.equal(readFileSync(path, 'utf8'), 'one\n');
    }

    const replaced = await server.tool(TOOL, { content: 'three', filename: 'Notes 1.v2.md', overwrite: true });
    assert.equal(replaced.isError, false);
    assert.equal(readFileSync(path, 'utf8'), 'three\n');
    assert.deepEqual(dumpsIn(project), ['Notes 1.v2.md']);
    await server.close();
  });

  it('strips one .md in any case, trims the name, and treats an empty name as absent', async (t) => {
    const { project, server } = setup(t);
    assert.equal((await server.tool(TOOL, { content: 'x', filename: 'Report.MD' })).text, 'Saved: docs/research/Report.md (2 bytes)');
    assert.equal((await server.tool(TOOL, { content: 'x', filename: '  spaced  ' })).text, 'Saved: docs/research/spaced.md (2 bytes)');
    assert.equal((await server.tool(TOOL, { content: 'x', filename: 'twice.md.md' })).text, 'Saved: docs/research/twice.md.md (2 bytes)');
    const auto = await server.tool(TOOL, { content: 'x', filename: '' });
    assert.match(auto.text, /^Saved: docs\/research\/\d{8}-\d{6}-dump\.md /);
    assert.equal(dumpsIn(project).length, 4);
    await server.close();
  });
});

describe('dump_result: refusals leave nothing behind', () => {
  it('rejects file names that could leave the dump folder or hit a device name', async (t) => {
    const { project, server } = setup(t);
    const names = [
      '../escape', '..', 'a/b', 'a\\b', '/abs', 'C:\\x', 'a:b', 'a*b', '.hidden', '.md', '   ',
      'trailing.', 'con', 'NUL.txt', 'lpt1', 'Com9.log', 'COM0', 'lpt0.txt', 'com¹', 'LPT².log', 'Com³',
    ];
    for (const filename of names) {
      const { text, isError } = await server.tool(TOOL, { content: 'x', filename });
      assert.equal(isError, true, JSON.stringify(filename));
      assert.match(text, /^Error: filename: /, JSON.stringify(filename));
    }
    assert.equal(existsSync(join(project, 'docs')), false, 'a refused name creates no folder');
    await server.close();
  });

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
    await refused({ content: 'x', filename: 5 }, 'filename: must be a string');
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
