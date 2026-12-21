import { existsSync, readFileSync, lstatSync } from 'node:fs';
import { embeddedTemplates } from './templates.js';
import { discoverClaudeDirs } from './ccgp-profiles.js';
import { join } from 'node:path';
import { Scope, SKILL_MANIFEST_LEAF } from './scope.js';
import { AllModelCommands, AllCodexAgents, AllSkills, AllCodexSkills, isOlderModel } from './manifest.js';
import { SetForModelCommand, SetForModelAgent, SetForCodexAgent, SetForSkill, SetForBin, Ownership, classifyContent } from './sentinel.js';
import { OmpScope, OmpAgents, SetForOmpAgent } from './omp-scope.js';
import { classifyOmpInstructions } from './omp-instructions.js';
import { OmpCommands, OmpCommandRuntimeFiles, SetForOmpCommand, SetForOmpCommandRuntime } from './omp-commands.js';
import { OpencodeAgents, SetForOpencodeAgent } from './opencode-agents.js';
import { classifyOpencodeInstructions } from './opencode-instructions.js';
import { OpencodeCommands, OpencodeCommandRuntimeFiles, SetForOpencodeCommand, SetForOpencodeRuntime } from './opencode-commands.js';
import { OpencodeSkills } from './opencode-skills.js';
import { classifyCodexInstructions } from './codex-instructions.js';
import { classifyCodexMcpConfig } from './codex-mcp-config.js';
import { BinFiles, structuralLeafRejection } from './binstall.js';

export function classifyPath(path, set, options = {}) {
  try {
    if (options.structural ? structuralLeafRejection(path) !== null : !lstatSync(path).isFile()) {
      return Ownership.foreign;
    }
    return classifyContent(true, readFileSync(path), set).toString();
  } catch (e) {
    return e.code === 'ENOENT' ? Ownership.missing : Ownership.foreign;
  }
}

function enumerateOpencode(scope) {
  const root = scope.opencodeRoot();
  return [
    ...OpencodeAgents.map((agent) => ({ name: agent.name, kind: 'opencode-agent',
      state: classifyPath(join(scope.resolveAgentsDir(), `${agent.name}.md`), SetForOpencodeAgent) })),
    { name: 'AGENTS.md', kind: 'opencode-instructions', state: classifyOpencodeInstructions(scope) },
    ...OpencodeCommands.map((name) => ({ name, kind: 'opencode-command',
      state: classifyPath(join(scope.resolveCommandsDir(), `${name}.md`), SetForOpencodeCommand) })),
    ...OpencodeCommandRuntimeFiles.map((name) => ({ name, kind: 'opencode-command-runtime',
      state: classifyPath(join(root, name), SetForOpencodeRuntime, { structural: true }) })),
    ...OpencodeSkills.map((name) => ({ name, kind: 'opencode-skill',
      state: skillState(scope.resolveSkillsDir(), name, 'opencode-skills') })),
  ];
}

// A skill whose manifest is ours but whose other owned files are gone (a
// partial copy, a deleted mod file) is `incomplete`, not healthy.
export function skillState(skillsDir, name, kind = 'skills') {
  const state = classifyPath(join(skillsDir, name, SKILL_MANIFEST_LEAF), SetForSkill);
  if (state !== Ownership.mine && state !== Ownership.legacy) return state;
  let files;
  try { files = embeddedTemplates().skillTree(name, kind); } catch { return state; }
  return files.every((file) => existsSync(join(skillsDir, name, file.relPath))) ? state : 'incomplete';
}

// The commands, agents and skills of one Claude config dir; `prefix` names it in each row.
export function enumerateClaude(scope, prefix = '') {
  const commandsDir = scope.resolveCommandsDir();
  const agentsDir = scope.resolveAgentsDir();
  const skillsDir = scope.resolveSkillsDir();
  const rows = [];
  for (const mc of AllModelCommands) {
    rows.push({ name: `${prefix}${mc.name}`, kind: 'command',
      state: classifyPath(join(commandsDir, `${mc.name}.md`), SetForModelCommand) });
  }
  for (const mc of AllModelCommands) {
    rows.push({ name: `${prefix}${mc.name}`, kind: 'agent',
      state: classifyPath(join(agentsDir, `${mc.name}.md`), SetForModelAgent) });
  }
  for (const name of AllSkills) {
    rows.push({ name: `${prefix}${name}`, kind: 'skill', state: skillState(skillsDir, name) });
  }
  return rows;
}

// The same rows for every other Claude config dir a global install writes
// (ccgp profiles, CLAUDE_CONFIG_DIR), named `<label>/<name>`.
export function enumerateClaudeDirs(discover = discoverClaudeDirs) {
  return discover().flatMap((entry) => enumerateClaude(new Scope({ claudeDir: entry.dir }), `${entry.label}/`));
}

// Older model generations are installed on request: a config dir that has none
// of a kind is not missing them. A foreign file there is still reported.
export function withoutAbsentOlderModels(rows) {
  const slot = (r) => `${r.kind}:${r.name.slice(0, r.name.lastIndexOf('/') + 1)}`;
  const older = (r) => (r.kind === 'command' || r.kind === 'agent')
    && isOlderModel({ name: r.name.slice(r.name.lastIndexOf('/') + 1) });
  const ours = (r) => r.state === Ownership.mine || r.state === Ownership.legacy;
  const installed = new Set(rows.filter((r) => older(r) && ours(r)).map(slot));
  return rows.filter((r) => !older(r) || installed.has(slot(r)) || r.state === Ownership.foreign);
}

export function enumerate(scope, ompProfile = '', ocScope = null, ocOnly = false) {
  if (ocOnly) return enumerateOpencode(ocScope);
  const codexAgentsDir = scope.resolveCodexAgentsDir();
  const codexSkillsDir = scope.resolveCodexSkillsDir();
  const claude = enumerateClaude(scope);
  const rows = claude.filter((row) => row.kind !== 'skill');
  for (const agent of AllCodexAgents) {
    rows.push({ name: agent.name, kind: 'codex-agent',
      state: classifyPath(join(codexAgentsDir, `${agent.name}.toml`), SetForCodexAgent) });
  }
  rows.push(...claude.filter((row) => row.kind === 'skill'));
  for (const name of AllCodexSkills) {
    rows.push({ name, kind: 'codex-skill', state: skillState(codexSkillsDir, name, 'codex-skills') });
  }
  rows.push({ name: 'AGENTS.md', kind: 'codex-instructions',
    state: classifyCodexInstructions(new Scope({ global: true })) });
  rows.push({ name: 'config.toml', kind: 'codex-mcp-config', state: classifyCodexMcpConfig(scope) });
  const ompScope = new OmpScope(ompProfile);
  for (const agent of OmpAgents) {
    rows.push({ name: agent.name, kind: 'omp-agent',
      state: classifyPath(join(ompScope.resolveAgentsDir(), `${agent.name}.md`), SetForOmpAgent) });
  }
  rows.push({ name: 'APPEND_SYSTEM.md', kind: 'omp-instructions', state: classifyOmpInstructions(ompScope) });
  for (const name of OmpCommands) {
    rows.push({ name, kind: 'omp-command',
      state: classifyPath(join(ompScope.agentRoot(), 'commands', `${name}.md`), SetForOmpCommand) });
  }
  for (const name of OmpCommandRuntimeFiles) {
    rows.push({ name, kind: 'omp-command-runtime',
      state: classifyPath(join(ompScope.agentRoot(), name), SetForOmpCommandRuntime) });
  }
  const binDir = scope.resolveBinDir();
  for (const f of BinFiles) {
    rows.push({ name: f.dest, kind: 'bin',
      state: classifyPath(join(binDir, f.dest), SetForBin, { structural: true }) });
  }
  if (ocScope) rows.push(...enumerateOpencode(ocScope));
  return rows;
}

export function opencodeSelection(vals) {
  const groups = [];
  if (vals['opencode-agents']) groups.push('opencode-agent', 'opencode-instructions');
  if (vals['opencode-commands']) groups.push('opencode-command', 'opencode-command-runtime');
  if (vals['opencode-skills']) groups.push('opencode-skill');
  if (vals.opencode) return { all: true };
  return groups.length > 0 ? { all: false, kinds: groups } : null;
}

export function filterOcSelection(rows, selection) {
  if (selection.all) return rows;
  const kinds = new Set(selection.kinds);
  return rows.filter((r) => kinds.has(r.kind));
}
