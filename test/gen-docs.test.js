import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AllModelCommands, AllCodexAgents, AllCodexSkills } from '../lib/manifest.js';
import {
  BinFiles, deriveBinFilePublicationOrder, getBinFileImportGraph, validateBinFileOrder,
} from '../lib/binstall.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(__dirname, '..', 'scripts', 'gen-docs.js');
const README = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');
const CHANGELOG = readFileSync(join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
const CLAUDE = readFileSync(join(__dirname, '..', 'CLAUDE.md'), 'utf8');

const EXPECTED_RUNTIME_BINS = [
  'bin/cah-checkpoint-hint.js',
  'bin/cah-nobg.js',
  'bin/cah-rewake.js',
  'bin/cah-stamp.js',
  'bin/cah-status-probe.js',
  'bin/cah-status.js',
];
const EXPECTED_SHARED_LIB_LEAVES = [
  'lib/fs-atomic-identity.js',
  'lib/fs-atomic-publication.js',
  'lib/fs-atomic.js',
  'lib/fsutil.js',
  'lib/lease-clock.js',
  'lib/lease-lock.js',
  'lib/marker-capacity-ops.js',
  'lib/marker-capacity-recovery.js',
  'lib/marker-capacity-stage.js',
  'lib/marker-state.js',
  'lib/proxy-model.js',
  'lib/rate-limits-cache.js',
  'lib/sentinel.js',
  'lib/stale-temps.js',
  'lib/transcript-stats.js',
  'lib/update-check.js',
];
function sorted(values) {
  return [...values].sort();
}

const identity = ({ name, model, effort, display }) => ({ name, model, effort, display });

describe('gen-docs --check', () => {
  it('README.md is in sync with lib/manifest.js', () => {
    const res = spawnSync(process.execPath, [SCRIPT, '--check'], { encoding: 'utf8' });
    assert.equal(
      res.status,
      0,
      `README.md is out of sync with lib/manifest.js — run \`npm run gen:docs\`.\n${res.stdout}${res.stderr}`,
    );
  });

  it('keeps the current narrative counts tied to the fixed registry oracle', () => {
    assert.equal(AllModelCommands.length, 77);
    assert.equal(AllModelCommands.length * 2, 154);
    assert.equal(AllCodexAgents.length, 65);
    assert.deepEqual(AllCodexSkills, ['cli-run', 'checkpoint', 'ccheckpoint', 'resume']);

    assert.match(README, /<!--gen:count:model-commands-->77<!--\/gen-->/);
    assert.match(README, /<!--gen:count:model-bodies-->154<!--\/gen--> command\+agent bodies/);
    assert.match(README, /<!--gen:count:codex-agents-->65<!--\/gen-->/);
    assert.match(README, /<!--gen:count:codex-skills-->4<!--\/gen-->/);
    assert.match(
      README,
      /AllCodexAgents \(65\)/,
      'README layout annotation must use the manifest Codex-agent count',
    );
    assert.match(CLAUDE, /77 current Claude model definitions[\s\S]*154 installed bodies total/);
    assert.match(CLAUDE, /current `AllCodexAgents` registry contains 65 optional Codex agents/);

    for (const stale of [
      'three companion',
      'All three hook bins',
      '35 per-model',
      '70 nearly-identical',
    ]) {
      assert.doesNotMatch(`${README}\n${CLAUDE}`, new RegExp(stale, 'i'));
    }
  });

  it('documents the complete installed companion runtime closure', () => {
    const runtimeBins = sorted(
      BinFiles.filter((file) => file.dest.startsWith('bin/')).map((file) => file.dest),
    );
    const sharedLibLeaves = sorted(
      BinFiles.filter((file) => file.dest.startsWith('lib/')).map((file) => file.dest),
    );

    assert.deepEqual(runtimeBins, EXPECTED_RUNTIME_BINS);
    assert.deepEqual(sharedLibLeaves, EXPECTED_SHARED_LIB_LEAVES);
    assert.equal(runtimeBins.length, 6);

    const installSectionStart = CLAUDE.indexOf('companion runtime bins and their shared library leaves');
    const installSectionEnd = CLAUDE.indexOf('`~/.claude/cah-bin/`', installSectionStart);
    const documentedSharedLibLeaves = [...CLAUDE
      .slice(installSectionStart, installSectionEnd)
      .matchAll(/`(lib\/[^`]+\.js)`/g)]
      .map((match) => match[1]);
    assert.deepEqual(
      sorted(documentedSharedLibLeaves),
      EXPECTED_SHARED_LIB_LEAVES,
      'CLAUDE.md must list each shared companion leaf exactly once',
    );

    for (const leaf of [...EXPECTED_RUNTIME_BINS, ...EXPECTED_SHARED_LIB_LEAVES]) {
      assert.ok(README.includes(leaf) || README.includes(leaf.slice(leaf.indexOf('/') + 1)),
        `README.md must name installed runtime leaf ${leaf}`);
      assert.ok(CLAUDE.includes(leaf) || CLAUDE.includes(leaf.slice(leaf.indexOf('/') + 1)),
        `CLAUDE.md must name installed runtime leaf ${leaf}`);
    }

    const binsInstallStart = README.indexOf('npx cc-arch-hands install --only bins');
    const binsInstallEnd = README.indexOf('\n\n# One example', binsInstallStart);
    const binsInstall = README.slice(binsInstallStart, binsInstallEnd);
    for (const leaf of EXPECTED_SHARED_LIB_LEAVES) {
      assert.ok(
        binsInstall.includes(leaf.slice(leaf.indexOf('/') + 1)),
        `README.md bins inventory must name shared runtime leaf ${leaf}`,
      );
    }
  });

  it('keeps companion publication dependency-first', () => {
    assert.deepEqual(
      deriveBinFilePublicationOrder(BinFiles).map((file) => file.dest),
      BinFiles.map((file) => file.dest),
      'BinFiles must be the order derived from the local source import graph',
    );
    const validation = validateBinFileOrder(BinFiles);
    assert.deepEqual(validation.order, BinFiles.map((file) => file.dest));
    const graph = getBinFileImportGraph(BinFiles);
    for (const [importer, dependencies] of graph) {
      for (const dependency of dependencies) {
        assert.ok(
          validation.order.indexOf(dependency) < validation.order.indexOf(importer),
          `${dependency} must precede importer ${importer}`,
        );
      }
    }
    for (const file of BinFiles.filter((entry) => entry.dest.endsWith('.js'))) {
      assert.ok(graph.get(file.dest).has('package.json'),
        `${file.dest} must depend on the managed ESM boundary`);
    }
    assert.ok(
      validation.order.indexOf('lib/fs-atomic.js')
        < validation.order.indexOf('lib/fsutil.js')
        && validation.order.indexOf('lib/fsutil.js')
        < validation.order.indexOf('lib/lease-lock.js'),
      'the actual local import graph must place fs-atomic before fsutil before lease-lock',
    );
    assert.match(
      README,
      /package\.json[\s\S]*sentinel\.js[\s\S]*fs-atomic-identity\.js[\s\S]*fs-atomic-publication\.js[\s\S]*fs-atomic\.js[\s\S]*fsutil\.js[\s\S]*lease-lock\.js[\s\S]*marker-capacity-ops\.js[\s\S]*marker-capacity-stage\.js[\s\S]*marker-capacity-recovery\.js[\s\S]*marker-state\.js[\s\S]*transcript-stats\.js[\s\S]*update-check\.js[\s\S]*executable leaves/,
      'README.md must describe the dependency-first runtime closure',
    );
  });

  it('defines collision-free Astra agents: six per release, plus persistent on Astra 6.3', () => {
    assert.equal(AllCodexAgents.length, 65);
    for (const [model, suffix, label, extra] of [
      ['gpt-6.3-astra', '', 'Astra 6.3', [{ name: 'pa', model: 'gpt-6.3-astra', effort: 'persistent', display: 'Astra 6.3 - persistent' }]],
      ['gpt-6.2-astra', '1', 'Astra 6.2', []],
      ['gpt-6-astra', '2', 'Astra 6', []],
    ]) {
      assert.deepEqual(
        AllCodexAgents.filter((agent) => agent.model === model).map(identity),
        [
          { name: `la${suffix}`, model, effort: 'low', display: `${label} - low` },
          { name: `ma${suffix}`, model, effort: 'medium', display: `${label} - medium` },
          { name: `ha${suffix}`, model, effort: 'high', display: `${label} - high` },
          { name: `xa${suffix}`, model, effort: 'xhigh', display: `${label} - Extra High` },
          { name: `xxa${suffix}`, model, effort: 'max', display: `${label} - max` },
          { name: `ua${suffix}`, model, effort: 'ultra', display: `${label} - ultra` },
          ...extra,
        ],
      );
    }

    const names = AllCodexAgents.map((agent) => agent.name);
    assert.equal(new Set(names).size, names.length, 'Codex agent aliases must be unique');

    const familyCounts = new Map();
    for (const agent of AllCodexAgents) {
      familyCounts.set(agent.model, (familyCounts.get(agent.model) ?? 0) + 1);
    }
    assert.deepEqual([...familyCounts.entries()], [
      ['gpt-6.2-sol', 6],
      ['gpt-6.1-sol', 6],
      ['gpt-6-sol', 6],
      ['gpt-5.6-sol', 6],
      ['gpt-6-luna', 5],
      ['gpt-6.1-terra', 6],
      ['gpt-5.6-terra', 6],
      ['gpt-5.6-luna', 5],
      ['gpt-6.3-astra', 7],
      ['gpt-6.2-astra', 6],
      ['gpt-6-astra', 6],
    ]);
  });

  it('shifts every Sol generation and preserves the Luna aliases', () => {
    for (const [model, aliases, ultra] of [
      ['gpt-6.2-sol', ['ls', 'ms', 'hs', 'xs', 'xxs', 'us'], true],
      ['gpt-6.1-sol', ['ls1', 'ms1', 'hs1', 'xs1', 'xxs1', 'us1'], true],
      ['gpt-6-sol', ['ls2', 'ms2', 'hs2', 'xs2', 'xxs2', 'us2'], true],
      ['gpt-5.6-sol', ['ls3', 'ms3', 'hs3', 'xs3', 'xxs3', 'us3'], true],
      ['gpt-6-luna', ['ll', 'ml', 'hl', 'xl', 'xxl'], false],
      ['gpt-5.6-luna', ['ll1', 'ml1', 'hl1', 'xl1', 'xxl1'], false],
      ['gpt-6.2-astra', ['la1', 'ma1', 'ha1', 'xa1', 'xxa1', 'ua1'], true],
      ['gpt-6-astra', ['la2', 'ma2', 'ha2', 'xa2', 'xxa2', 'ua2'], true],
      ['gpt-6.1-terra', ['lt', 'mt', 'ht', 'xt', 'xxt', 'ut'], true],
      ['gpt-5.6-terra', ['lt1', 'mt1', 'ht1', 'xt1', 'xxt1', 'ut1'], true],
    ]) {
      const agents = AllCodexAgents.filter((agent) => agent.model === model);
      assert.deepEqual(agents.map((agent) => agent.name), aliases);
      assert.deepEqual(agents.map((agent) => agent.effort),
        ['low', 'medium', 'high', 'xhigh', 'max', ...(ultra ? ['ultra'] : [])]);
    }
    assert.deepEqual(
      AllCodexAgents.filter((agent) => agent.model === 'gpt-6.3-astra').map((agent) => [agent.name, agent.effort]),
      [['la', 'low'], ['ma', 'medium'], ['ha', 'high'], ['xa', 'xhigh'], ['xxa', 'max'], ['ua', 'ultra'], ['pa', 'persistent']],
    );
    assert.match(README, /\| Sol 6\.2 \| `ls` low[^\n]*`us` ultra \|/);
    assert.match(README, /\| Sol 6\.1 \| `ls1` low[^\n]*`us1` ultra \|/);
    assert.match(README, /\| Sol 6 \| `ls2` low[^\n]*`us2` ultra \|/);
    assert.match(README, /\| Sol 5\.6 \| `ls3` low[^\n]*`us3` ultra \|/);
  });

  it('uses official xhigh for every Extra High Codex tier and excludes obsolete GPT models', () => {
    assert.deepEqual(
      AllCodexAgents.filter((agent) => ['xt', 'xl', 'xs', 'xl1', 'xs1', 'xs2', 'xs3', 'xa', 'xa1', 'xa2'].includes(agent.name)).map(identity),
      [
        { name: 'xs', model: 'gpt-6.2-sol', effort: 'xhigh', display: 'Sol 6.2 - Extra High' },
        { name: 'xs1', model: 'gpt-6.1-sol', effort: 'xhigh', display: 'Sol 6.1 - Extra High' },
        { name: 'xs2', model: 'gpt-6-sol', effort: 'xhigh', display: 'Sol 6 - Extra High' },
        { name: 'xs3', model: 'gpt-5.6-sol', effort: 'xhigh', display: 'Sol 5.6 - Extra High' },
        { name: 'xl', model: 'gpt-6-luna', effort: 'xhigh', display: 'Luna - Extra High' },
        { name: 'xt', model: 'gpt-6.1-terra', effort: 'xhigh', display: 'Terra 6.1 - Extra High' },
        { name: 'xl1', model: 'gpt-5.6-luna', effort: 'xhigh', display: 'Luna 5.6 - Extra High' },
        { name: 'xa', model: 'gpt-6.3-astra', effort: 'xhigh', display: 'Astra 6.3 - Extra High' },
        { name: 'xa1', model: 'gpt-6.2-astra', effort: 'xhigh', display: 'Astra 6.2 - Extra High' },
        { name: 'xa2', model: 'gpt-6-astra', effort: 'xhigh', display: 'Astra 6 - Extra High' },
      ],
    );
    assert.deepEqual(
      AllCodexAgents.filter((agent) => agent.model === 'gpt-6.3-astra').map((agent) => agent.name),
      ['la', 'ma', 'ha', 'xa', 'xxa', 'ua', 'pa'],
    );
    assert.ok(AllCodexAgents.every((agent) => !['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini'].includes(agent.model)));
  });

  it('keeps non-generated Codex prose on xhigh and the generated Astra row aligned', () => {
    const releaseStart = CHANGELOG.indexOf('## [0.8.0]');
    const nextRelease = CHANGELOG.indexOf('\n## [', releaseStart + 1);
    const currentRelease = CHANGELOG.slice(releaseStart, nextRelease === -1 ? undefined : nextRelease);

    assert.match(
      README,
      /Astra 6\.3 \(`a`, model ID `gpt-6\.3-astra`\) uses seven: `l\/m\/h\/x\/xx\/u` plus `p`[\s\S]*`gpt-6\.2-astra`[\s\S]*`gpt-6-astra`/,
      'README prose must list only the supported Astra effort levels and exact model ids',
    );
    assert.match(currentRelease, /`gpt-6-astra` with `low`, `medium`, `high`, `xhigh`, and `max`/);
    assert.doesNotMatch(currentRelease, /`extra`/);

    assert.match(
      README,
      /\| Astra 6\.3 \| `la` low[^\n]*`ma` medium[^\n]*`ha` high[^\n]*`xa` xhigh[^\n]*`xxa` max[^\n]*`ua` ultra[^\n]*`pa` persistent \|/,
      'generated Codex table must keep the supported Astra 6.3 aliases aligned',
    );
  });
});
