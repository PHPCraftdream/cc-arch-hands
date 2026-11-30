import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const REPLY_TIMEOUT_MS = 10_000;

// Starts an MCP stdio server and speaks newline-delimited JSON-RPC to it.
// Replies are matched to requests in order, so a request that must get no reply
// is followed by one that must, and the next line proves the first got none.
// `nodeArgs` go before the script (`--import`), `env` is added to the inherited
// environment (a `null` value removes the variable), `cwd` is the server's folder.
export function startMcpServer(t, script, { cwd, env = {}, nodeArgs = [] } = {}) {
  const childEnv = { ...process.env };
  for (const [name, value] of Object.entries(env)) {
    if (value === null) delete childEnv[name];
    else childEnv[name] = value;
  }
  const child = spawn(process.execPath, [...nodeArgs, script], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });

  const lines = [];
  const waiting = [];
  let buffer = '';
  let stderr = '';
  let nextId = 1;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      const wait = waiting.shift();
      if (wait) wait(line);
      else lines.push(line);
    }
  });
  // 'close' comes after the output streams ended, so every reply line has arrived.
  const exited = new Promise((resolve) => child.once('close', resolve));

  const nextLine = () => new Promise((resolve, reject) => {
    if (lines.length > 0) {
      resolve(lines.shift());
      return;
    }
    const timer = setTimeout(() => reject(new Error(`no reply from the server within ${REPLY_TIMEOUT_MS} ms`)), REPLY_TIMEOUT_MS);
    waiting.push((line) => { clearTimeout(timer); resolve(line); });
  });

  const client = {
    // Writes one line as is and returns the next reply line parsed.
    async raw(text) {
      child.stdin.write(`${text}\n`);
      return JSON.parse(await nextLine());
    },
    // Writes one line without waiting for a reply.
    write(text) {
      child.stdin.write(`${text}\n`);
    },
    call(method, params) {
      return client.raw(JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }));
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    // tools/call of one tool; returns the first text block and the error flag.
    async tool(name, args) {
      const reply = await client.call('tools/call', { name, arguments: args });
      assert.equal(reply.error, undefined, JSON.stringify(reply.error));
      return { text: reply.result.content[0].text, isError: reply.result.isError === true };
    },
    // Closes stdin and checks the server exits cleanly: nothing on stderr and no
    // reply line that no request asked for.
    async close() {
      child.stdin.end();
      assert.equal(await exited, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(lines, []);
      assert.equal(buffer, '');
    },
  };
  return client;
}
