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
// A set CCGP_HOME or CLAUDE_CONFIG_DIR would send a global install into real profiles.
const { call, ok } = cliCaller({ CCGP_HOME: '', CLAUDE_CONFIG_DIR: '' });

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

// The tool name the shipped server lists, asked the way Claude Code asks.
async function exposedToolName(t) {
  const server = startMcpServer(t, SERVER_FILE);
  const [tool] = (await server.call('tools/list')).result.tools;
  await server.close();
  return tool.name;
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

    const tool = await exposedToolName(t);
    assert.ok(skill.includes(`\`${tool}\``), 'the skill names the tool the server exposes');
    for (const name of Object.keys(manifest('.mcp.json').mcpServers)) assert.ok(skill.includes(`\`${name}\``), name);
    assert.ok(skill.includes(manifest('.claude-plugin/plugin.json').name));
    assert.match(skill, /ToolSearch/, 'a deferred tool is loaded before the call');
  });

  it('puts the dump rules into the prompt of every agent, in a block an agent can follow alone', async (t) => {
    const skill = text('SKILL.md');
    assert.match(skill, /\*\*Every `Agent` call of the run ends its `prompt` with the block below, verbatim:/);
    assert.match(skill, /`Explore`/, 'a read-only exploration agent is named among those that get the block');

    const block = skill.match(/```\nTask id: #<id>[\s\S]*?\n```/)[0];
    const [server] = Object.keys(manifest('.mcp.json').mcpServers);
    const plugin = manifest('.claude-plugin/plugin.json').name;
    // How Claude Code names a plugin server's tool: characters outside A-Za-z0-9_- become _.
    const part = (s) => s.replace(/[^A-Za-z0-9_-]/g, '_');
    const fullName = `mcp__plugin_${part(plugin)}_${part(server)}__${part(await exposedToolName(t))}`;
    assert.ok(block.includes(`\`${fullName}\``), `the block gives the full tool name ${fullName}`);
    assert.match(block, /find it first with ToolSearch \(query `dump_result`\)/);
    assert.match(block, /MANDATORY, and the last tool call before your final reply/);
    assert.match(block, /yourself, exactly once/);
    assert.match(block, /will not save your report for you/);
    assert.match(block, /allowed even when your role is read-only\. A read-only role is not a reason to skip it/);
    assert.match(block, /counts as delivered only when the call answered `Saved: <path>`/);
    assert.match(block, /Never write the report with Write, Edit or Bash/);
    assert.match(block, /With no findings, reply with a status only and save nothing/);
    assert.match(block, /Never claim a file was written/);
    assert.doesNotMatch(block, /this skill|the skill/i, 'an agent never sees the skill, so the block cannot point to it');
  });

  it('keeps the dump with the agent: the coordinator never saves, nudges once, and closes only saved tasks', () => {
    const skill = text('SKILL.md');
    assert.match(skill, /Check every agent that finished, one by one/);
    assert.match(skill, /the agent skipped its last step\. Do not\s+call `dump_result` yourself/);
    assert.match(skill, /Continue that agent once with `SendMessage`/);
    assert.match(skill, /suggest running the task again\s+with `general-purpose`/);
    assert.match(skill, /You, the coordinator, never call `dump_result`/);
    assert.doesNotMatch(skill, /saved by the\s+coordinator|Prepared by/, 'no path where the coordinator saves a report');
    assert.match(skill, /only a status or an error and no findings: that is not a\s+report/);
    assert.match(skill, /ends with exactly one report saved by that\s+agent/);
    assert.match(skill, /actual\s+paths[\s\S]*never a path promised/);
    assert.match(skill, /`TaskUpdate` to `completed` only the task of an agent that has a saved report/);
  });

  it('warns that Explore may skip the dump and does not use it as the example agent', () => {
    const skill = text('SKILL.md');
    assert.match(skill, /`Explore` is the agent most\s+likely to skip the call/);
    assert.match(skill, /launch `general-purpose` for it instead of `Explore`/);
    assert.doesNotMatch(skill, /^\/research @agent-Explore/m);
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
