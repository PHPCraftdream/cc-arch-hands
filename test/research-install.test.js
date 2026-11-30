import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDeps } from '../lib/cli.js';
import { AllSkills } from '../lib/manifest.js';
import { SentinelSkill } from '../lib/sentinel.js';
import { embeddedTemplates } from '../lib/templates.js';
import { cliCaller, tempDir } from '../test-support/cli-sandbox.js';
import { startMcpServer } from '../test-support/mcp-stdio-client.js';

const TREE = ['.claude-plugin/plugin.json', '.mcp.json', 'SKILL.md', 'scripts/mcp-server.mjs'];
const SERVER = 'scripts/mcp-server.mjs';
const SERVER_FILE = fileURLToPath(new URL(`../templates/skills/research/${SERVER}`, import.meta.url));
const SERVER_ARG = '${CLAUDE_PLUGIN_ROOT}/scripts/mcp-server.mjs';
const { call, ok } = cliCaller();

const files = new Map(embeddedTemplates().skillTree('research').map((f) => [f.relPath, f.bytes]));
const text = (rel) => files.get(rel).toString('utf8');
const manifest = (rel) => JSON.parse(text(rel));

function home(t) {
  const dir = tempDir(t, 'research-home');
  const path = join(dir, 'home');
  mkdirSync(path);
  return path;
}

const skillDir = (homeDir) => join(homeDir, '.claude', 'skills', 'research');

function state(homeDir, name = 'research') {
  const rows = ok(homeDir, 'list', '--json').stdout.trim().split('\n').map((line) => JSON.parse(line));
  return rows.find((r) => r.kind === 'skill' && r.name === name).state;
}

const missingCount = (homeDir) => Number(call(homeDir, 'doctor').stdout.match(/missing: (\d+)/)[1]);

describe('research skill: what the template ships', () => {
  it('is one skill tree: the skill, the plugin manifest, the MCP declaration and the server', () => {
    assert.ok(AllSkills.includes('research'));
    assert.deepEqual([...files.keys()].sort(), TREE);
  });

  it('needs no companion class and no other skill', () => {
    assert.deepEqual(resolveDeps({ classes: [], skills: ['research'] }), { classes: [], skills: ['research'], notices: [] });
  });

  it('declares the dump-result server and starts the shipped script through CLAUDE_PLUGIN_ROOT', () => {
    const { mcpServers } = manifest('.mcp.json');
    assert.deepEqual(Object.keys(mcpServers), ['dump-result']);
    assert.equal(mcpServers['dump-result'].command, 'node');
    assert.deepEqual(mcpServers['dump-result'].args, [SERVER_ARG]);
    assert.ok(files.has(SERVER), 'the declared script is in the tree');
  });

  it('names the plugin without a reserved prefix and keeps the server out of the manifest', () => {
    const plugin = manifest('.claude-plugin/plugin.json');
    assert.equal(plugin.name, 'cah-research');
    assert.doesNotMatch(plugin.name, /^(claude|anthropic)/);
    for (const key of ['mcpServers', 'hooks', 'skills']) assert.equal(key in plugin, false, key);
  });

  it('publishes a manual-only skill that names the tool and the server the template ships', async (t) => {
    const skill = text('SKILL.md');
    const front = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
    assert.match(front, /^name: research$/m);
    assert.match(front, /^disable-model-invocation: true$/m);
    assert.match(front, /^argument-hint: "@agent-name <instructions>"$/m);

    const server = startMcpServer(t, SERVER_FILE);
    const [tool] = (await server.call('tools/list')).result.tools;
    await server.close();
    assert.ok(skill.includes(`\`${tool.name}\``), 'the skill names the tool the server exposes');
    for (const name of Object.keys(manifest('.mcp.json').mcpServers)) assert.ok(skill.includes(`\`${name}\``), name);
    assert.ok(skill.includes(manifest('.claude-plugin/plugin.json').name));
    assert.match(skill, /ToolSearch/, 'a deferred tool is loaded before the call');
  });

  it('holds no Cyrillic and names no language', () => {
    for (const [rel, bytes] of files) {
      const body = bytes.toString('utf8');
      assert.doesNotMatch(body, new RegExp('[\\u0400-\\u04FF]'), rel);
      assert.doesNotMatch(body, /\b(?:russian|english|language)\b/i, rel);
    }
  });
});

describe('research skill: the installer carries the MCP server through its whole life', () => {
  it('installs the skill with its server, and the installed copy runs on its own', async (t) => {
    const h = home(t);
    assert.equal(state(h), 'missing');
    ok(h, 'install', '--only', 'research');
    assert.equal(state(h), 'mine');

    const dir = skillDir(h);
    for (const rel of TREE.filter((r) => r !== 'SKILL.md')) {
      assert.deepEqual(readFileSync(join(dir, ...rel.split('/'))), files.get(rel), rel);
    }
    const installed = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    assert.ok(installed.startsWith(text('SKILL.md')));
    assert.ok(installed.includes(SentinelSkill));

    const project = tempDir(t, 'research-project');
    const server = startMcpServer(t, join(dir, SERVER), { cwd: dir, env: { CLAUDE_PROJECT_DIR: project } });
    const written = await server.tool('dump_result', { title: 'Installed', content: 'works' });
    await server.close();
    assert.match(written.text, /^Saved: docs\/research\/\d{8}-\d{6}-installed\.md /);
    assert.equal(existsSync(join(dir, 'docs')), false, 'nothing is written next to the server');
  });

  it('updates in place: install restores a changed server and a deleted declaration', (t) => {
    const h = home(t);
    ok(h, 'install', '--only', 'research');
    const dir = skillDir(h);
    const healthy = missingCount(h);

    writeFileSync(join(dir, SERVER), '// edited\n');
    rmSync(join(dir, '.mcp.json'));
    assert.equal(state(h), 'incomplete', 'doctor and list see the missing declaration');
    assert.equal(missingCount(h), healthy + 1);

    ok(h, 'install', '--only', 'research');
    assert.equal(state(h), 'mine');
    assert.equal(missingCount(h), healthy);
    assert.deepEqual(readFileSync(join(dir, '.mcp.json')), files.get('.mcp.json'));
    assert.deepEqual(readFileSync(join(dir, SERVER)), files.get(SERVER));
  });

  it('reinstalls: reinstall brings back every file of the tree', (t) => {
    const h = home(t);
    ok(h, 'install', '--only', 'research');
    const dir = skillDir(h);
    writeFileSync(join(dir, SERVER), '// edited\n');
    rmSync(join(dir, '.claude-plugin', 'plugin.json'));
    rmSync(join(dir, '.mcp.json'));

    const reinstall = ok(h, 'reinstall', '--only', 'research');
    assert.match(reinstall.stdout, /phase 2/);
    assert.equal(state(h), 'mine');
    for (const rel of TREE.filter((r) => r !== 'SKILL.md')) {
      assert.deepEqual(readFileSync(join(dir, ...rel.split('/'))), files.get(rel), rel);
    }
  });

  it('uninstalls the skill and its server, and leaves a user file that sits beside them', (t) => {
    const h = home(t);
    ok(h, 'install', '--only', 'research');
    const dir = skillDir(h);
    writeFileSync(join(dir, 'notes.md'), 'mine\n');

    ok(h, 'uninstall', '--only', 'research');
    assert.equal(state(h), 'missing');
    for (const rel of TREE) assert.equal(existsSync(join(dir, ...rel.split('/'))), false, rel);
    assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8'), 'mine\n');
  });

  it('does not touch a research skill the user wrote, and says so', (t) => {
    const h = home(t);
    const dir = skillDir(h);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), 'my own research skill\n');

    const install = ok(h, 'install', '--only', 'research');
    assert.match(install.stdout, /^\s+skipped: research$/m);
    assert.equal(readFileSync(join(dir, 'SKILL.md'), 'utf8'), 'my own research skill\n');
    assert.equal(existsSync(join(dir, '.mcp.json')), false, 'no server is added beside a foreign skill');
    assert.equal(state(h), 'foreign');
  });

  it('reaches every ccgp profile, on install and on uninstall', (t) => {
    const dir = tempDir(t, 'research-ccgp');
    const h = join(dir, 'home');
    mkdirSync(h);
    const ccgpHome = join(dir, 'ccgp');
    const work = join(ccgpHome, 'claude', 'work');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, '.ccgp-mirror.ktav'), 'files: []\n');
    const env = { CCGP_HOME: ccgpHome, CLAUDE_CONFIG_DIR: '', XDG_CONFIG_HOME: '', OPENCODE_CONFIG_DIR: '' };

    ok(h, env, 'install', '--only', 'research');
    for (const rel of TREE.filter((r) => r !== 'SKILL.md')) {
      assert.deepEqual(readFileSync(join(work, 'skills', 'research', ...rel.split('/'))), files.get(rel), rel);
    }

    ok(h, env, 'uninstall', '--only', 'research');
    for (const rel of TREE) assert.equal(existsSync(join(work, 'skills', 'research', ...rel.split('/'))), false, rel);
  });
});
