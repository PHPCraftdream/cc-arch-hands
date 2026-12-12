import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, unlinkSync, chmodSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir, waitForPath, runLeafWriterWorker } from './installer-test-helpers.js';
import { SentinelBin, SentinelModelCommand, SentinelModelAgent, SentinelCodexAgent, SentinelSkill } from '../lib/sentinel.js';
import { AllCodexAgents, AllSkills } from '../lib/manifest.js';
import { Scope, SKILL_MANIFEST_LEAF } from '../lib/scope.js';
import { writeModelCommands, removeModelCommands } from '../lib/commands.js';
import { writeModelAgents, removeModelAgents } from '../lib/agents.js';
import { writeCodexAgents, removeCodexAgents } from '../lib/codex-agents.js';
import { removeBins } from '../lib/binstall.js';
import { writeSkills, removeSkills } from '../lib/skills.js';
import { embeddedTemplates } from '../lib/templates.js';

// ---------------------------------------------------------------------------
// WriteCodexAgents
// ---------------------------------------------------------------------------

describe('writeCodexAgents', { concurrency: false }, () => {
  it('empty dir installs all Codex TOML agents', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const { written, skipped } = writeCodexAgents(null, scope);

    assert.equal(written, AllCodexAgents.length);
    assert.deepEqual(skipped, []);

    const agentsDir = join(dir, '.codex', 'agents');
    for (const agent of AllCodexAgents) {
      const data = readFileSync(join(agentsDir, `${agent.name}.toml`), 'utf8');
      assert.ok(data.startsWith(`${SentinelCodexAgent}\n`));
      assert.ok(data.includes(`name = "${agent.name}"`));
      assert.ok(data.includes(`model = "${agent.model}"`));
      assert.ok(data.includes(`model_reasoning_effort = "${agent.effort}"`));
      assert.ok(data.includes('developer_instructions = """'));
    }
  });

  it('writes the official xhigh value while retaining the Extra High display label', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    writeCodexAgents(null, scope);
    const agentsDir = join(dir, '.codex', 'agents');

    for (const [name, model, display] of [
      ['xt', 'gpt-6.1-terra', 'Terra 6.1 - Extra High'],
      ['xt1', 'gpt-5.6-terra', 'Terra 5.6 - Extra High'],
      ['xl', 'gpt-6-luna', 'Luna - Extra High'],
      ['xs', 'gpt-6.2-sol', 'Sol 6.2 - Extra High'],
      ['xl1', 'gpt-5.6-luna', 'Luna 5.6 - Extra High'],
      ['xs1', 'gpt-6.1-sol', 'Sol 6.1 - Extra High'],
      ['xs2', 'gpt-6-sol', 'Sol 6 - Extra High'],
      ['xs3', 'gpt-5.6-sol', 'Sol 5.6 - Extra High'],
      ['xa', 'gpt-6.3-astra', 'Astra 6.3 - Extra High'],
      ['xa1', 'gpt-6.2-astra', 'Astra 6.2 - Extra High'],
      ['xa2', 'gpt-6-astra', 'Astra 6 - Extra High'],
    ]) {
      const data = readFileSync(join(agentsDir, `${name}.toml`), 'utf8');
      assert.ok(data.includes(`model = "${model}"`));
      assert.ok(data.includes('model_reasoning_effort = "xhigh"'));
      assert.ok(data.includes(`(${display})`));
      assert.ok(!data.includes('model_reasoning_effort = "extra"'));
    }
  });

  it('foreign Codex agent is preserved and skipped', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const agentsDir = join(dir, '.codex', 'agents');
    mkdirSync(agentsDir, { recursive: true });

    const foreignPath = join(agentsDir, 'ha.toml');
    const foreignBody = 'someone else owns this';
    writeFileSync(foreignPath, foreignBody);

    const { written, skipped } = writeCodexAgents(null, scope);
    assert.equal(written, AllCodexAgents.length - 1);
    assert.deepEqual(skipped, ['ha.toml']);
    assert.equal(readFileSync(foreignPath, 'utf8'), foreignBody);
  });

  it('prunes orphan Codex agents whose names are no longer in the manifest', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const agentsDir = join(dir, '.codex', 'agents');
    mkdirSync(agentsDir, { recursive: true });

    const orphanMine = join(agentsDir, 'old.toml');
    writeFileSync(orphanMine, `dropped\n${SentinelCodexAgent}\n`);
    const orphanForeign = join(agentsDir, 'foreign.toml');
    writeFileSync(orphanForeign, 'not yours');

    const { pruned } = writeCodexAgents(null, scope);
    assert.equal(pruned, 1);
    assert.throws(() => statSync(orphanMine), { code: 'ENOENT' });
    assert.equal(readFileSync(orphanForeign, 'utf8'), 'not yours');
  });

  it('installs the supported Sol and Astra ultra agents and prunes a stale owned ul1 alias', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const agentsDir = join(dir, '.codex', 'agents');
    mkdirSync(agentsDir, { recursive: true });
    const stale = join(agentsDir, 'ul1.toml');
    writeFileSync(stale,
      `${SentinelCodexAgent}\nname = "ul1"\nmodel = "gpt-5.6-luna"\n` +
      'model_reasoning_effort = "ultra"\n');

    const result = writeCodexAgents(null, scope);
    assert.equal(result.pruned, 1);
    assert.throws(() => statSync(stale), { code: 'ENOENT' });
    assert.equal(
      readdirSync(agentsDir).some((name) => name === 'ul1.toml'),
      false,
      'Luna 5.6 does not accept ultra: ul1 must stay absent after install',
    );
    for (const [name, model] of [['us1', 'gpt-6.1-sol'], ['ua', 'gpt-6.3-astra'], ['ua1', 'gpt-6.2-astra'], ['ua2', 'gpt-6-astra']]) {
      const body = readFileSync(join(agentsDir, `${name}.toml`), 'utf8');
      assert.ok(body.includes(`model = "${model}"`), `${name} model`);
      assert.ok(body.includes('model_reasoning_effort = "ultra"'), `${name} effort`);
    }
    assert.deepEqual(
      AllCodexAgents.filter((agent) => agent.model === 'gpt-6.3-astra').map((agent) => agent.name),
      ['la', 'ma', 'ha', 'xa', 'xxa', 'ua', 'pa'],
    );
    assert.deepEqual(
      AllCodexAgents.filter((agent) => agent.model === 'gpt-6.2-astra').map((agent) => agent.name),
      ['la1', 'ma1', 'ha1', 'xa1', 'xxa1', 'ua1'],
    );
    assert.deepEqual(
      AllCodexAgents.filter((agent) => agent.model === 'gpt-6-astra').map((agent) => agent.name),
      ['la2', 'ma2', 'ha2', 'xa2', 'xxa2', 'ua2'],
    );
    const persistent = readFileSync(join(agentsDir, 'pa.toml'), 'utf8');
    assert.ok(persistent.includes('model = "gpt-6.3-astra"'), 'pa model');
    assert.ok(persistent.includes('model_reasoning_effort = "persistent"'), 'pa effort');
  });
});

// ---------------------------------------------------------------------------
// RemoveCodexAgents
// ---------------------------------------------------------------------------

describe('removeCodexAgents', { concurrency: false }, () => {
  it('all mine are removed', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    writeCodexAgents(null, scope);

    const { removed, skipped } = removeCodexAgents(scope);
    assert.equal(removed, AllCodexAgents.length);
    assert.deepEqual(skipped, []);

    const agentsDir = join(dir, '.codex', 'agents');
    assert.equal(readdirSync(agentsDir).length, 0);
  });

  it('mixed mine foreign missing', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const agentsDir = join(dir, '.codex', 'agents');
    mkdirSync(agentsDir, { recursive: true });

    const minePath = join(agentsDir, 'ha.toml');
    writeFileSync(minePath, `x\n${SentinelCodexAgent}\n`);
    const foreignPath = join(agentsDir, 'ma.toml');
    const foreignBody = 'not yours';
    writeFileSync(foreignPath, foreignBody);

    const { removed, skipped } = removeCodexAgents(scope);
    assert.equal(removed, 1);
    assert.deepEqual(skipped, ['ma.toml']);
    assert.throws(() => statSync(minePath), { code: 'ENOENT' });
    assert.equal(readFileSync(foreignPath, 'utf8'), foreignBody);
  });

  it('sweeps sentinel-owned orphan Codex agents while preserving foreign files', () => {
    const dir = tmpDir();
    const scope = new Scope({ cwd: dir });
    const agentsDir = join(dir, '.codex', 'agents');
    mkdirSync(agentsDir, { recursive: true });
    const orphan = join(agentsDir, 'old-agent.toml');
    const foreign = join(agentsDir, 'foreign-agent.toml');
    writeFileSync(orphan, `${SentinelCodexAgent}\n`);
    writeFileSync(foreign, 'foreign\n');
    const result = removeCodexAgents(scope);
    assert.equal(result.pruned, 1);
    assert.throws(() => statSync(orphan), { code: 'ENOENT' });
    assert.equal(readFileSync(foreign, 'utf8'), 'foreign\n');
  });
});

describe('truthful deterministic quarantine reporting', { concurrency: false }, () => {
  it('reports one preserved quarantine slot through every file consumer', () => {
    const cases = [
      {
        label: 'commands',
        dir: (root) => join(root, '.claude', 'commands'),
        leaf: 'orphan.md',
        sentinel: SentinelModelCommand,
        remove: removeModelCommands,
      },
      {
        label: 'agents',
        dir: (root) => join(root, '.claude', 'agents'),
        leaf: 'orphan.md',
        sentinel: SentinelModelAgent,
        remove: removeModelAgents,
      },
      {
        label: 'Codex agents',
        dir: (root) => join(root, '.codex', 'agents'),
        leaf: 'orphan.toml',
        sentinel: SentinelCodexAgent,
        remove: removeCodexAgents,
      },
      {
        label: 'bins',
        dir: (root) => join(root, 'bin-root', 'bin'),
        leaf: 'orphan.js',
        sentinel: SentinelBin,
        remove: removeBins,
        bin: true,
      },
    ];

    for (const entry of cases) {
      const root = tmpDir();
      const targetDir = entry.dir(root);
      mkdirSync(targetDir, { recursive: true });
      const orphan = join(targetDir, entry.leaf);
      const quarantine = `${orphan}.cah-owned-remove`;
      writeFileSync(orphan, `${entry.sentinel}\n`);
      mkdirSync(quarantine);
      writeFileSync(join(quarantine, 'payload'), `preserved ${entry.label}\n${entry.sentinel}\n`);

      const result = entry.bin
        ? entry.remove(join(root, 'bin-root'))
        : entry.remove(new Scope({ cwd: root }));
      const preserved = `${entry.leaf}.cah-owned-remove/payload`;
      const canonical = entry.bin ? 'bin/orphan.js' : entry.leaf;
      const recoveryPath = entry.bin ? 'bin/orphan.js.cah-owned-remove/payload' : preserved;
      assert.deepEqual(result.skipped.filter((value) => value === canonical), [canonical], entry.label);
      assert.deepEqual(result.recovery.filter((value) => value === recoveryPath), [recoveryPath], entry.label);
      assert.equal(readFileSync(join(quarantine, 'payload'), 'utf8'), `preserved ${entry.label}\n${entry.sentinel}\n`);
      assert.equal(readFileSync(orphan, 'utf8'), `${entry.sentinel}\n`);
      assert.equal(
        result.skipped.filter((value) => value.includes('orphan')).length,
        1,
        `${entry.label} must report the canonical survivor once`,
      );
      assert.equal(
        result.recovery.filter((value) => value.includes('orphan')).length,
        1,
        `${entry.label} must report the bounded slot once`,
      );
      assert.equal(new Set(result.skipped).size, result.skipped.length, `${entry.label} skipped dedupe`);
      assert.equal(new Set(result.recovery).size, result.recovery.length, `${entry.label} recovery dedupe`);
    }

    const skillRoot = tmpDir();
    const orphanSkill = 'orphan-quarantine';
    const orphanDir = join(skillRoot, '.claude', 'skills', orphanSkill);
    mkdirSync(orphanDir, { recursive: true });
    const manifest = join(orphanDir, SKILL_MANIFEST_LEAF);
    const quarantine = `${manifest}.cah-owned-remove`;
    writeFileSync(manifest, `${SentinelSkill}\n`);
    mkdirSync(quarantine);
    writeFileSync(join(quarantine, 'payload'), `preserved skill data\n${SentinelSkill}\n`);
    const skillResult = writeSkills(embeddedTemplates(), new Scope({ cwd: skillRoot }));
    assert.ok(skillResult.recovery.includes(`${orphanSkill}/${SKILL_MANIFEST_LEAF}.cah-owned-remove/payload`));
    assert.equal(readFileSync(join(quarantine, 'payload'), 'utf8'), `preserved skill data\n${SentinelSkill}\n`);

    const managedRoot = tmpDir();
    const managedScope = new Scope({ cwd: managedRoot });
    writeSkills(embeddedTemplates(), managedScope);
    const managedSkill = AllSkills[0];
    const managedManifest = join(
      managedRoot, '.claude', 'skills', managedSkill, SKILL_MANIFEST_LEAF,
    );
    const managedQuarantine = `${managedManifest}.cah-owned-remove`;
    mkdirSync(managedQuarantine);
    writeFileSync(join(managedQuarantine, 'payload'), `preserved managed skill data\n${SentinelSkill}\n`);
    const removeResult = removeSkills(embeddedTemplates(), managedScope, { subset: [managedSkill] });
    assert.ok(removeResult.recovery.includes(`${managedSkill}/${SKILL_MANIFEST_LEAF}.cah-owned-remove/payload`));
    assert.equal(readFileSync(join(managedQuarantine, 'payload'), 'utf8'), `preserved managed skill data\n${SentinelSkill}\n`);
  });
});

describe('shared leaf publication', { concurrency: false }, () => {
  const LEAF_KINDS = [
    ['commands', (scope) => writeModelCommands(null, scope), ['.claude', 'commands', 'fl.md']],
    ['agents', (scope) => writeModelAgents(null, scope), ['.claude', 'agents', 'fl.md']],
    ['codex', (scope) => writeCodexAgents(null, scope), ['.codex', 'agents', 'ls.toml']],
  ];

  for (const [kind, install, leaf] of LEAF_KINDS) {
    it(`${kind} refuses a foreign successor and preserves its mode`, async () => {
      const dir = tmpDir();
      const scope = new Scope({ cwd: dir });
      install(scope);
      const destination = join(dir, ...leaf);
      const interlock = join(dir, `${kind}-leaf-successor-interlock`);
      const running = runLeafWriterWorker(kind, dir, interlock);
      await waitForPath(`${interlock}.ready`);
      unlinkSync(destination);
      writeFileSync(destination, 'foreign successor\n', { mode: 0o640 });
      writeFileSync(`${interlock}.go`, 'go');
      await assert.rejects(running, /destination leaf changed concurrently|refusing operation/);
      assert.equal(readFileSync(destination, 'utf8'), 'foreign successor\n');
      if (process.platform !== 'win32') assert.equal(statSync(destination).mode & 0o777, 0o640);
    });
  }

  for (const [kind, install, leaf] of LEAF_KINDS) {
    it(`${kind} rejects an in-place same-size edit with restored mtime and mode`, async () => {
      const dir = tmpDir();
      const scope = new Scope({ cwd: dir });
      install(scope);
      const destination = join(dir, ...leaf);
      // Use an exact millisecond timestamp so restoring it is deterministic
      // on Windows as well as POSIX; only the bytes differ at the interlock.
      const restoredSeconds = 1_700_000_000;
      utimesSync(destination, restoredSeconds, restoredSeconds);
      const before = statSync(destination, { bigint: true });
      const interlock = join(dir, `${kind}-leaf-digest-interlock`);
      const running = runLeafWriterWorker(kind, dir, interlock);
      await waitForPath(`${interlock}.ready`);
      const original = readFileSync(destination);
      const mutated = Buffer.from(original);
      mutated[0] = mutated[0] === 0x58 ? 0x59 : 0x58;
      writeFileSync(destination, mutated);
      chmodSync(destination, Number(before.mode & 0o777n));
      utimesSync(destination, restoredSeconds, restoredSeconds);
      writeFileSync(`${interlock}.go`, 'go');

      await assert.rejects(running, /destination leaf changed concurrently|refusing operation/);
      assert.deepEqual(readFileSync(destination), mutated);
    });
  }
});
