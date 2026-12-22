# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`cah` (cc-arch-hands) — a Node.js CLI that installs/removes/inspects Claude Code per-model slash-commands, sub-agents, and skills under `~/.claude/` (global) or `<cwd>/.claude/` (local). Zero runtime dependencies — only Node.js built-ins (`node:fs`, `node:path`, `node:os`, `node:util`, `node:test`).

The npm package also ships **four bins** on PATH: `cah` (the main CLI, also aliased as `cc-arch-hands`), `cah-checkpoint-hint` (Stop hook of the pre-mod `/checkpoint-watch`, kept for projects that still have it), `cah-status` (statusLine command used by `/clock`), and `cah-stamp` (Stop hook used by `/clock` for the chat audit trail).

## Build & test

```bash
node bin/cah.js install             # run directly
npm test                            # run the full test suite
node --test test/installer.test.js  # run a single test file
```

Dev-loop for template editing:
```bash
node bin/cah.js install --templates ./templates --only skills --cwd /tmp/sandbox
```

## Architecture

The codebase has two layers: a thin CLI (`lib/cli.js`) that does arg parsing and dispatch, and the installer modules (`lib/*.js`) that own all side effects.

**Manifest-driven generation.** The 77 current Claude model definitions live in `lib/manifest.js` as `AllModelCommands`; each renders one command body and one agent body, for 154 installed bodies total. A default install writes only the newest model of each family; the older generations (`isOlderModel`: `f1*`, `o1*`, `s1*`, `h1*`, …) come with `--old-models`, and `lib/old-models.js` decides per directory what stays, by the `replaceOldModels` key of `~/.claude/cah.json` (default true: a plain install prunes them; `cah replace-old off` keeps and refreshes ones already installed). Both Claude commands and Claude agents are rendered parametrically at install time from this single registry. The current `AllCodexAgents` registry contains 65 optional Codex agents, installed only with `--codex-agents`. Every record also carries its model's `contextWindow` (Claude and Codex) and `maxContextWindow` (Codex); the Codex windows and accepted efforts come from the generated `lib/codex-model-specs.js`.

**Skills are static trees.** Each skill is a directory under `templates/skills/<name>/`. The `AllSkills` array in `lib/manifest.js` is the registry. Adding a skill = drop a directory + append the name.

**Sentinel-based ownership.** Every file `cah` writes carries a sentinel — an HTML comment for markdown (`<!-- cah-model-command:v1 -->`, etc.) or a line comment for the copied bin files (`// cah-bin:v1`). Install/uninstall/list use `string.includes()` on file content to classify files as mine/legacy/foreign/missing. Foreign files are never touched. Legacy sentinels (`<!-- crush-model-command:v1 -->`, `<!-- crush-model-agent:v1 -->`) from the crush fork are recognized and migrated on install.

**Scope resolution.** `lib/scope.js` resolves target directories. Default is `--global` (`~/.claude/`). `--local` (strict mode) refuses to create `.claude/` if it doesn't already exist. `--cwd PATH` implies local scope at that path.

**Templates.** `lib/templates.js` resolves skill trees from either the bundled `templates/` directory (relative to package root via `import.meta.url`) or from an arbitrary disk path via `--templates <dir>`.

**Shared fragments.** Behaviour common to every harness (Claude, Codex, OpenCode, OMP) is written once in `templates/shared/<name>.md` and pulled into a Markdown template with a line holding only `{{include:<name>}}`. `Templates.skillTree` expands it, so every installer gets the same text. A missing fragment, an inline include or a nested include throws. Fragments must stay harness-neutral (no `TaskList`, `todo`, `~/.claude` …): harness-specific wording stays in the template around the include. `test/templates-include.test.js` fails on an unused or unresolved fragment.

**The checkpoint-watch mod.** `templates/skills/checkpoint-watch/` is both a skill and a Claude Code plugin: `.claude-plugin/plugin.json` + `hooks/hooks.json` → `hooks/register.mjs` → `hooks/engine.mjs`. Claude Code loads a `~/.claude/skills/<name>/` folder holding a plugin manifest as `<name>@skills-dir` (here `cah-checkpoint-watch@skills-dir`) while its `SKILL.md` stays a skill, so the ordinary skills installer ships the mod, ccgp profiles included. The engine acts only in a project whose `.claude/settings.local.json` holds `cahCheckpointWatch.mode` (`checkpoint` | `commit`), written by `cah checkpoint-watch on [--commit]` (`lib/cli-checkpoint-watch.js` → `lib/checkpoint-watch.js`, shared settings lock + CAS); `/checkpoint-watch` and `/ccheckpoint-watch` only run that command. The cycle: at ≥90% in a main-loop tool call, phase `stopping` refuses the main turn's further tool calls (`denyFor`, `stopReason`; `$.turn.abort` only after `MAX_DENIES` refusals, because after a plugin's abort Claude Code refuses the plugin's next `$.command.run`) until the turn ends → hold (drop + record) every non-own `prompt.submit` and refuse the tool calls of stray main-loop turns → `$.command.run` `/checkpoint <name>` → `$.session.compact` → append `## Held events`, commit in `commit` mode → `$.command.run` `/resume <name>`. Checkpoints live only in the launch folder, the folder the harness was started in (`templates/shared/checkpoint-launch-folder.md`, in every harness): the engine takes it from `$.session.root()` (a shell `cd` does not move it), looks for `docs/checkpoints/<name>.md` there alone and commits there with `git -C <folder>` and a path relative to it, whatever repository the work or the shell is in.

Claude Code's idle compaction reaches mods as trigger `auto`, like the threshold one; the engine takes an `auto` `session.compact` with no main turn running and ≥30 min (`IDLE_MIN_MS`) since the last main turn ended for the idle one, answers `{ skip }` and starts the same cycle. The cycle also starts from the engine's own silence timer (`armIdle`/`idleFire`): armed when a main turn ends, disarmed by the next turn or a cycle, fired only with no turn running, ≥200k tokens (`IDLE_MIN_TOKENS`) and inside a Git repository; a failed silence cycle sets `idleBlocked` until the context shrinks. Silence beside background work is not idleness: `noteBackground` records a main-loop tool result that left work running (`backgroundTaskId` of a shell command, a `Monitor` with a deadline), `noteTaskEnd` closes it on the `task-notification` prompt that reports its end (or on `TaskStop`), and `idleFire` re-arms itself for the rest of `IDLE_MAX_MINUTES` of silence while `backgroundBusy` says a task is open or `$.agent.list()` shows a subagent at work; the list rides in the `activity` state and an entry is forgotten after `BACKGROUND_MAX_MS`.

Failure handling (`fail`, `slash`, `check`): a `$.command.run` that Claude Code refuses after a stop ("the session was stopped and nobody has sent input since") is sent as a prompt instead, and a dropped prompt fails the cycle at once; a failed threshold cycle is retried after `RETRY_MS`, up to `MAX_FAILS` failures in a row, then waits for the context to drop below the threshold (a refusal by the host is also lifted by the user's next prompt); a stray turn (a prompt queued before the hold) is recorded and its tool calls refused with `HOLD_REASON`, never aborted; held events whose prompt is refused are kept in `undelivered` and attached as `context` to the next prompt.

The cycle in flight is mirrored into `$.state` (`cah-checkpoint-watch`/`cycle`, contract in `types/index.d.ts`, named by `plugin.json` `types`); `session.start` runs `restoreCycle`, so a hot reload continues it. The host cancels the older instance's pending waits, so the new one redoes the step the phase says: `queued` asks for `/checkpoint` again unless the file exists (then it compacts), `compacting` compacts unless the context is now below `COMPACTED_RATIO` of the size saved when the compaction began (`tokens`, kept through the reload; every retry checks it again, so a refused call while the host finishes the first compaction never starts a second), `resuming` resumes, `stopping` asks for `/checkpoint` at once with `drain` set (the host runs a command once the session is idle, and the old turn's tool calls stay refused meanwhile); unknown turn ids are `null` and match the next main turn to end; a snapshot older than the cycle limit or with an unknown phase is forgotten. The watch mode read on tool calls is cached for 30 s (`watchMode`).

The mod also registers `/checkpoint-now` and `/ccheckpoint-now` (`NOW_COMMANDS`, `runNow`): the same cycle at once, trigger `manual`, name `now-…`, no settings and no token floor, Git repository required; they are mod commands, not skills.

Its switch is the separate `cahCheckpointIdle` key (`{ mode, minutes }`, 5–50 min), read through `$.settings.read` from the project's local file first and the user file second (a local `{ mode: "off" }` mutes a global one); `cah checkpoint-idle on|off|status` (`lib/cli-checkpoint-idle.js` → `lib/checkpoint-idle.js`, targets from `lib/settings-targets.js`) writes it, and the `/checkpoint-idle` and `/ccheckpoint-idle` skills only run that command. `lib/checkpoint-idle.js` mirrors the engine's `idleOf()` (the engine cannot import `lib/`); a test keeps them equal.

Mod code has no Node built-ins and Claude Code's validator follows `$` only into top-level functions, so engine state is passed explicitly (`w`); `claude plugin validate <installed folder>` must pass (the CI job `mod` runs it on the source folder). `test/checkpoint-watch.test.js` drives the engine with a fake `$`.

**The research skill and its MCP server.** `templates/skills/research/` is a skill and a plugin, like checkpoint-watch: `.claude-plugin/plugin.json` (`cah-research`) and `.mcp.json` declare the stdio server `dump-result` (`node ${CLAUDE_PLUGIN_ROOT}/scripts/mcp-server.mjs`), which Claude Code starts with the session when it loads the folder as `cah-research@skills-dir`. Nothing is written into a settings file or `~/.claude.json`: the ordinary skills installer ships, updates, reinstalls and removes the server with the skill (a file the user added in the folder stays), a global install repeats it in every ccgp profile, and `cah doctor`/`cah list` call a skill with a missing file `incomplete`; there is no `cah research` command and no `SkillDeps` entry. The server is one zero-dependency ESM file that writes `docs/research/<stamp>-<id>.md` under `CLAUDE_PROJECT_DIR` (else its working directory) and never overwrites; the tool takes an `id` (kebab-case, ASCII), a `title` and the `content`, and the agent is told nothing about files: the name is built from the id alone and holds only `a-z`, `0-9` and `-`; `test/research-mcp.test.js` drives it over stdio through `test-support/mcp-stdio-client.js`, `test/research-install.test.js` pins the template and the install life cycle, and the CI job `mod` runs `claude plugin validate` on the folder. The skill text (like every template) names no language.

**Companion bins.** Six companion runtime bins are installed under the shared bin root:
the legacy `/checkpoint-watch` hook → `cah-checkpoint-hint`, `/clock` → `cah-status`
(statusLine) + `cah-stamp` (Stop+PostToolUse hook), written by `cah clock on|off|status`, the opt-in probe →
`cah-status-probe`, `/nobg` → `cah-nobg` (a `PreToolUse` hook on `Bash` that denies a command detaching a job; the catch list is the header of `bin/cah-nobg.js`; one quote-aware scan, no shell grammar, fail-open; written by `cah nobg on|off|status` → `lib/cli-nobg.js` → `lib/nobg.js`, global scope covers every ccgp profile), and `/rewake` → `cah-rewake` (async `StopFailure` hook with
`asyncRewake` that backs off and exits 2 to wake a session an API error cut
off, plus an async `Stop` hook that resets its per-session counter). `cah-rewake`
imports no local module. Its hooks are written by `cah rewake on|off|status`
(`lib/cli-rewake.js` → `lib/rewake.js`, under the shared settings lock; global
scope also covers every ccgp profile's `settings.json`); the `/rewake` skill only
runs that command. The checkpoint, status, and stamp bins share
`lib/transcript-stats.js` for transcript JSONL walking, cache-aware token sum
(`input_tokens + cache_creation_input_tokens + cache_read_input_tokens`),
model→limit mapping, per-turn `requestId` extraction (used by `cah-stamp` for
per-message dedup so a long turn produces one chat stamp, not many), and the
`HH:MM · <model> [effort] · X% (Nk/Mk)` formatter. The language of the reset times (`→1h 23m`, `→sat 27.06 16:19`) is English unless `CAH_LOCALE` holds a BCP 47 tag (`resetLocale()` in that module; `CAH_WEEKDAY_LOCALE` is the older name); nothing the package writes or prints is in another language. **Don't recompute these
values inline in any new bin — extend `transcript-stats.js`.** The `effort`
level (`low/medium/high/xhigh/max`) is rendered as a one-letter bracketed
suffix matching the slash-command convention (`/sl /sm /sh /sx /sxx` →
`[l] [m] [h] [x] [xx]`); models without effort support render the bare name.
The statusLine envelope carries `effort.level` directly, so `cah-status`
renders it live and accurately every render. **`cah-stamp` never renders
effort** — Claude Code exposes `effort.level` only in the statusLine envelope,
never in the transcript or the Stop/PostToolUse hook payload, so the only way to
get it into the chat stamp would be to echo the cached value `cah-status` last
wrote, which can lag one turn behind a model/effort switch (e.g. right after
`/oxx`). Omitting it in the stamp avoids showing a misleading effort for the
wrong turn.

**Update check (`lib/update-check.js`, since 0.5.3).** Both `cah-status` and `cah-stamp` check whether a newer `cc-arch-hands` is published on npm, sharing a TTL-cached (`24h`) registry read at `~/.claude/cah-bin/cache/update-check.json` — whichever bin runs first populates it, so the actual network call (`curl` against `registry.npmjs.org`, 1.5s timeout, fully fail-silent) happens at most once a day, never on every render. `cah-status` appends `· 🔵 vX.Y.Z` to the statusLine when a newer version is cached. `cah-stamp` emits a one-shot **per-session** notice (marker file, same pattern as `cah-checkpoint-hint`) appended to the chat stamp — but **only on a real `Stop` event** (`payload.hook_event_name === 'Stop'`), never on `PostToolUse`, since that fires once per tool call and would spam the chat. `CURRENT_VERSION` in `lib/update-check.js` is a hardcoded literal kept in sync with `package.json`'s `version` by `test/update-check.test.js` — bump both together on release.

**The `bins` install class (since 0.4.0).** `cah install` copies the six
companion runtime bins and their shared library leaves
(`lib/sentinel.js`, `lib/fs-atomic-identity.js`, `lib/lease-clock.js`,
`lib/fs-atomic-publication.js`, `lib/stale-temps.js`,
`lib/fs-atomic.js`, `lib/fsutil.js`, `lib/lease-lock.js`,
`lib/marker-capacity-ops.js`, `lib/marker-capacity-stage.js`,
`lib/marker-capacity-recovery.js`, `lib/marker-state.js`, `lib/rate-limits-cache.js`,
`lib/transcript-stats.js`, `lib/update-check.js`, and `lib/proxy-model.js`) into
`~/.claude/cah-bin/`, mirroring the package's `bin/` + `lib/` layout so
the bins' relative imports resolve unchanged. `settings.json` then references
them by absolute path (`node "<HOME>/.claude/cah-bin/bin/cah-status.js"`)
instead of a bare PATH name. This decouples `/clock` and
`/rewake` from where the npm package lives — moving, relinking, or
uninstalling the package no longer breaks the statusLine/hooks. Each copied file
carries the `// cah-bin:v1` sentinel (rides the line after the shebang); install
does a wipe-and-prune of orphans, foreign files are never touched. The bins are
**always written to the global `~/.claude/cah-bin/`** regardless of scope flags
(`Scope.resolveBinDir()` ignores `--local`/`--cwd`) — there is one stable
copy, and even project-local `settings.json` points at it. The npm package still
declares the bins in `package.json` `bin` for backward compat, but the skills
no longer rely on PATH resolution. **`cah clock on`
migrates a pre-0.4.0 bare-name `command` to the absolute path on
re-run.**

Publication is dependency-first: the managed package boundary and the library
leaves listed above are replaced before any executable bin, so a new executable
is never exposed before its complete mirrored dependency chain is present.

## Key files

| File | Role |
|---|---|
| `bin/cah.js` | Main CLI entry point (`#!/usr/bin/env node`) |
| `bin/cah-checkpoint-hint.js` | Legacy Stop hook bin of the pre-mod `/checkpoint-watch`: one-shot 90% hint via systemMessage |
| `bin/cah-status.js` | statusLine bin: renders rich JSON envelope to one line |
| `bin/cah-stamp.js` | Stop hook bin: per-turn audit-trail systemMessage |
| `bin/cah-status-probe.js` | diagnostic statusLine bin: captures raw envelopes for `cah probe` |
| `bin/cah-rewake.js` | `StopFailure` (`wait`: back off 60→900 s, at most 6 tries, exit 2 wakes the session) and `Stop` (`reset`) hook bin; logs to `cah-bin/cache/rewake.log` |
| `lib/cli.js` | CLI dispatch, arg parsing (`node:util parseArgs`), presentation |
| `lib/manifest.js` | `AllModelCommands` registry + `AllCodexAgents` registry + `AllSkills` and `AllCodexSkills` lists + `SkillDeps` (skill → class) and `SkillSkillDeps` (skill → skill) |
| `lib/codex-model-specs.js` | Generated by `npm run sync:codex`: per Codex model `contextWindow`, `maxContextWindow` and accepted `efforts`; never hand-edit |
| `lib/cli-info.js` | `cah version` and `cah models --json` (the manifest as data, `schemaVersion` 1) |
| `lib/sentinel.js` | Sentinel constants, `classifyContent` |
| `lib/scope.js` | `Scope` class, `resolve*Dir()`, strict-mode guard; `claudeDir` pins the Claude root (ccgp profiles) |
| `lib/ccgp-profiles.js` | `discoverCcgpProfiles` / `discoverClaudeDirs` / `syncCcgpProfiles` — a global install/uninstall repeats its commands/agents/skills phases in every ccgp profile dir (`<ccgp home>/claude/<name>` with `.ccgp-mirror.ktav`) and in a `CLAUDE_CONFIG_DIR` under the home dir that no other entry covers (`discoverClaudeDirs`, also used by `settings-targets.js` and global `cah doctor`); a default ccgp home or config dir outside the current home dir is ignored so sandboxed tests never reach real ones |
| `lib/templates.js` | Bundled / disk template abstraction, `skillTree` walker, `{{include:<name>}}` expansion from `templates/shared/` |
| `templates/shared/` | Harness-neutral fragments included by templates of every harness (e.g. `checkpoint-launch-folder.md`) |
| `lib/fsutil.js` | Read/list/prune helpers plus compatibility re-exports for filesystem primitives |
| `lib/fs-atomic-identity.js` | Exact BigInt identities and stable file snapshots |
| `lib/fs-atomic-publication.js` | Generation-fenced no-overwrite publication transaction |
| `lib/stale-temps.js` | `sweepStaleAtomicTemps` / `sweepStaleCacheTemps` (aged exact-name `.cah-tmp-<pid>-<token>` orphans, never recursive; week-old ones in the marker namespaces), `sweepStaleRecoveryDirs` (week-old `<leaf>.json.cah-owned-remove|publish[.quarantine-<uuid>]` dirs of the sidecar caches) and `sweepStaleTempsDaily` (once-a-day sweep driven by `cah-status`; also run by `cah install`/`uninstall`) |
| `lib/lease-clock.js` | Shared lease heartbeat/expiry rule (`LEASE_MAX_MS`, `ownerTimestamp`, `leaseExpired`) used by both lease-lock and fs-atomic-publication |
| `lib/settings-lock.js` | Shared cross-process settings.json lock — acquire/release with ownership-verified reclaim and release, built on lease-lock; used by lib/probe.js and the skills' published protocol |
| `lib/fs-atomic.js` | Atomic publication, quarantine, and conditional removal |
| `lib/transcript-stats.js` | Shared transcript walker + status-line formatter for all hook bins; re-exports cache helpers |
| `lib/rate-limits-cache.js` | Session-scoped quota/context-window sidecars, freshness, migration and bounded cleanup |
| `lib/proxy-model.js` | Optional local ccgp backend-label metadata: 1 s lookups, answers cached 60 s in `proxy-label-<n>.json` (up to 8 entries per file), the last good label kept up to 24 h through failures that may pass (retry after 5 s), the proxy's own refusal drops it, fail-silent |
| `lib/marker-capacity-ops.js` | Durable marker-capacity transitions, exact victim CAS, and surfaced mismatch recovery |
| `lib/marker-capacity-stage.js` | Deterministic bounded staging and recovery for marker capacity transactions |
| `lib/marker-capacity-recovery.js` | Generation-aware transaction retirement, publication recovery, and victim restoration |
| `lib/marker-state.js` | Shared marker migration, claims, and bounded capacity transactions for hook bins |
| `lib/update-check.js` | `CURRENT_VERSION`, `isNewerVersion`, `getLatestVersion` — TTL-cached npm registry check shared by `cah-status`/`cah-stamp` |
| `lib/leaf-installer.js` | `writeLeaves` / `removeLeaves` — the one flat-directory installer behind model commands, model agents and the Codex, OMP and OpenCode agents: writes owned or missing leaves, never a foreign one, prunes owned orphans |
| `lib/old-models.js` | `modelsFor` / `hasOldModels` and the `replaceOldModels` setting in `~/.claude/cah.json`; `lib/cli-replace-old.js` is `cah replace-old on\|off\|status` |
| `lib/commands.js` | `writeModelCommands` / `removeModelCommands` |
| `lib/agents.js` | `writeModelAgents` / `removeModelAgents`, git-safety & test-scope clauses |
| `lib/codex-agents.js` | `writeCodexAgents` / `removeCodexAgents` for optional Codex TOML custom agents |
| `lib/codex-skills.js` | Reuses the owned skill-tree installer for optional Codex skills under `.codex/skills/` |
| `lib/codex-instructions.js` | Manages only the marked `cli-run` section in global Codex `AGENTS.md`; refuses masked or malformed state |
| `lib/codex-mcp-config.js` | Manages only the marked `[mcp_servers.cli-run]` block in the scope's Codex `config.toml`; refuses an unmanaged `cli-run` server or malformed markers |
| `templates/codex-skills/cli-run/scripts/mcp-server.mjs` | Zero-dependency stdio MCP server (`run`/`status`); takes the target thread from `tools/call` `_meta.threadId` because Codex does not set `CODEX_THREAD_ID` for MCP servers |
| `lib/skills.js` | `writeSkills` / `removeSkills` — overwrite owned files in place (atomic), never wipe the whole dir; user-added files inside a managed skill are preserved and reported |
| `lib/binstall.js` | `writeBins` / `removeBins` + `BinFiles` registry — copies companion bins into `~/.claude/cah-bin/` with `// cah-bin:v1` sentinel |
| `lib/binstall/runtime.js` | `BinFileDefinitions` — frozen data description of the companion runtime files, plus the derived local import graph and publication order used by install/repair |
| `lib/binstall-repair.js` | `sameRollbackState` / `republishConnectedGeneration` — rollback repair that re-publishes the connected runtime generation after an interrupted bin install |
| `lib/lease-lock.js` | portable directory leases — acquire/renew/release with reclaim fences, owned-file fence recovery/quarantine, and the shared bounded directory-scan primitives used by the hook bins |
| `templates/skills/research/scripts/mcp-server.mjs` | the `dump-result` MCP stdio server of `/research`: one tool, `dump_result`, saves a Markdown dump under `<project>/docs/research`; declared by the skill folder's `.mcp.json` |
| `templates/skills/checkpoint-watch/hooks/engine.mjs` | checkpoint-watch mod engine: threshold check, hold/record, checkpoint → compact → Held events → commit → resume |
| `lib/checkpoint-watch.js` | `updateWatch` / `readWatchState` — the `cahCheckpointWatch` key in a project's `settings.local.json`, plus removal of the legacy Stop hint hook from its `settings.json` |
| `lib/cli-checkpoint-watch.js` | `cah checkpoint-watch on [--commit]` / `off` / `status` `[--cwd PATH]`; refuses a folder outside a Git repository |
| `lib/checkpoint-idle.js` | `updateIdle` / `readIdleState` / `idleIn` — the `cahCheckpointIdle` key (`enable` with mode and minutes, `mute`, `disable`) in one settings file, via the shared `editSettings` of `lib/checkpoint-watch.js` |
| `lib/cli-checkpoint-idle.js` | `cah checkpoint-idle on [--commit] [--minutes N]` / `off` / `status` `[--global\|--local] [--cwd PATH]`: project default, `--global` = `~/.claude` + every ccgp profile |
| `lib/cli-settings-commands.js` | `SettingsCommands` — `rewake`, `checkpoint-watch`, `checkpoint-idle`, `nobg`, `clock` and `replace-old` keyed by subcommand name; `lib/cli.js` dispatches to it from its `default` branch (keeps `cli.js` under the 1000-line limit) |
| `lib/settings-targets.js` | `settingsTargets` — the settings.json files for `--global` (user + ccgp profiles) or `--local`/`--cwd`; shared by `cah rewake`, `cah nobg`, `cah clock` and `cah checkpoint-idle` |
| `lib/sentinel-hooks.js` | `createHookEditor` — add/update/remove a sentinel-tagged (`cah-hook:v1`, `cah-name`) hook set in one settings.json under the shared lock with CAS publish; `isOwnEntry` is the one ownership rule for hooks and statusLine entries: the marker keys, or, when both are missing (a rewrite of the file can drop them), a command that only runs our bin from `cah-bin/bin`; `rewake.js` and `nobg.js` are thin wrappers around it; `clock.js` uses its `state`/`addOurs`/`stripOurs` on a parsed object |
| `lib/settings-file.js` | `parseSettings` / `settingsText` / `editSettings` and `SettingsFileError` — the one settings.json reader, renderer (keeps indent, BOM-free, CRLF-aware) and lock + CAS edit behind `sentinel-hooks.js`, `clock.js`, `checkpoint-watch.js` and `checkpoint-idle.js` |
| `bin/cah-nobg.js` | `PreToolUse` Bash hook: `findDetached(command)` returns the deny reason (the catch list is in its header comment), the hook answers `permissionDecision: deny`; any error allows |
| `lib/cli-probe.js` | `cah probe statusline start\|stop\|status` (kept out of `cli.js`, which has a 1000-line limit) |
| `lib/marked-section.js` | `createMarkedSection` — add, refresh and remove one marker-delimited block in a user file (Codex `AGENTS.md`, OMP `APPEND_SYSTEM.md`): CRLF-aware, a file that held only the block is removed with it |
| `lib/nobg.js` | `updateNobg` / `readNobgState` — the one `PreToolUse` `Bash` hook of `cah-nobg` (`cah-name: nobg`) |
| `lib/cli-hook-command.js` | `createHookCommand` — the body of `cah <name> on` / `off` / `status` for one companion bin's hook set in settings.json; `cli-nobg.js`, `cli-rewake.js` and `cli-clock.js` are thin wrappers (rewake adds its log tail to `status`, clock names two `bins` and takes `on --force`) |
| `lib/clock.js` | `updateClock` / `readClockState` — the `statusLine` entry (`cah-status:v1`, `cah-name: clock`) and the `Stop`/`PostToolUse` stamp hooks in one lock + CAS edit; a foreign statusLine needs `force`, an armed probe is refused |
| `lib/cli-clock.js` | `cah clock on [--force]` / `off` / `status`, with `--global` (user + ccgp profiles), `--local` or `--cwd PATH`; the `/clock` skill only runs it |
| `lib/cli-nobg.js` | `cah nobg on` / `off` / `status`, with `--global` (user + ccgp profiles), `--local` or `--cwd PATH` |
| `lib/rewake.js` | `updateRewake` / `readRewakeState` — add/remove the sentinel-tagged (`cah-hook:v1`, `cah-name: rewake`) StopFailure/Stop hooks in one settings.json with lock + CAS publish |
| `lib/cli-rewake.js` | `cah rewake on` / `off` / `status`, with `--global`, `--local` or `--cwd PATH`: global = `~/.claude/settings.json` + every ccgp profile |
| `lib/probe.js` | `enableProbe` / `disableProbe` / `readProbeLog` / `probeStatus` — atomic settings.json swap to wire `cah-status-probe` as the statusLine bin, with a sidecar backup file |
| `test/*.test.js` | Full test suite (`node:test` + `node:assert/strict`) — installer, cli, binstall, checkpoint-hint, clock, stamp, transcript-stats, probe, gen-docs |
| `scripts/sync-codex-models.js` | `npm run sync:codex` — rewrites `lib/codex-model-specs.js` from `codex debug models` (`--check`, `--from FILE`, `--out FILE`); exits 1 on effort drift between the manifest and Codex. Logic lives in `scripts/codex-models.js` |
| `scripts/gen-docs.js` | Regenerates README.md's model-commands table, Codex-agents table, and item counts from `lib/manifest.js` — run `npm run gen:docs` after editing the manifest; `npm run gen:docs:check` (also wired into `npm test` via `test/gen-docs.test.js`) fails if README.md has drifted |

## Conventions

- The `/crush` slash-command (`<!-- crush-slash-command:v1 -->`) is intentionally NOT managed by `cah`. Never add install/remove logic for it.
- Tests use `node:test` (describe/it) + `node:assert/strict`. No external test dependencies.
- Tests that mutate `AllSkills` go through `withSkills(names, fn)` (`test-support/installer-test-helpers.js`), which restores the module-level array in a `finally`. Other shared test helpers: `withEnv`/`withHome` (`test-support/env.js`, environment variables put back after the test), `tempDir(t, prefix)` and `cliCaller()` (`test-support/cli-sandbox.js`, a temp folder removed with the test and `cah` run with a sandboxed `HOME`), `startMcpServer` (`test-support/mcp-stdio-client.js`, an MCP stdio server driven line by line: `call`, `notify`, `tool`, `close`), `markerEnv`/`sessionHash`/`writeTranscript` (`test-support/marker-fixtures.js`) and `markerChildConfig` (`test-support/marker-child.js`, the marker config spliced into child-process scripts). Do not write env save/restore blocks or loose `mkdtempSync` calls by hand.
- Agent bodies include two hardcoded clauses (git-safety, test-scope) — these are contract text, not templates. Edit with care.
- **README install examples must cover every installable artefact.** The `Use` section must contain a one-line `npx cc-arch-hands install --only <name>` example for **every** skill in `AllSkills`, for `bins`, and for the class-flag classes (`commands`, `codex-agents`, `codex-skills`). Class `agents` is exempt — it has no point-install story. Document any new `AllCodexSkills` entry in the Codex skills section; Codex skills are selected as a class, not by individual name.
- **Codex windows and efforts are synced, not typed.** Run `npm run sync:codex` before a release (and after adding a Codex model entry). Each model needs exactly one agent per accepted effort: `test/manifest-windows.test.js` enforces that offline, and `test/codex-model-sync.test.js` compares against the live `codex debug models` when Codex is installed (skipped otherwise). A window the catalog reports too low is pinned in `ContextWindowOverrides` (`scripts/codex-models.js`), not edited in the generated file. Claude windows live in `ClaudeWindows` in `lib/manifest.js` and must match the `(1M)`/`(200k)` display label and `modelLimit()`.
- **The model-commands table, the Codex-agents table, and every generated count in README.md are generated, not hand-written.** They live between `<!--gen:table:KEY-->`/`<!--/gen:table:KEY-->` and `<!--gen:count:KEY-->N<!--/gen-->` markers. After editing `AllModelCommands` or `AllCodexAgents`, run `npm run gen:docs` — never hand-edit the content between those markers, it will just be overwritten. `test/gen-docs.test.js` runs `npm run gen:docs:check` and fails the suite if README.md has drifted from the manifest.
- **Opus, Fable, and Sonnet use "releases behind top" command/agent naming, not a version number.** `o1*` means "whichever Opus was top before the current one", `o2*` the one before that, etc. — `lib/manifest.js`'s Opus block must be renumbered (not the model ids) every time a new Opus generation ships and everyone shifts back one slot. Fable, Sonnet and Haiku follow the identical convention (`f1*`/`s1*`/`h1*` = previous top), renumbered the same way when a new generation ships. Claude Code applies no effort to Haiku 4.5, so the `h1*` commands differ only by name; the retired bare `h` and literal `h45` aliases must not come back.
- **Skill ⇄ dependency map is centralised in `lib/manifest.js` `SkillDeps`.** When a new skill needs companion bins or any other class, register it there — `lib/cli.js resolveDeps()` reads from that map and prints the `notice: auto-added 'bins' (required by: …)` line on install. A skill that needs another skill goes into `SkillSkillDeps` (`ccheckpoint-watch` → `checkpoint-watch`, which carries the mod); `resolveDeps()` adds it with `auto-added skill '…'`. Uninstall is explicit-only and never consults either map.
- **`parseOnly` returns `{classes, skills}`, not a flat array.** When wiring a new subcommand that takes `--only`, use `resolveDeps(parseOnly(vals.only))` and pass `skillsSubset` into `writeSkills` / `removeSkills` so subset installs/uninstalls leave foreign skills untouched.
- **Skills, scripts, commands and mods never leave the launch folder.** The launch folder is the directory the harness was started in (Claude Code: the "Primary working directory" of the environment, `$.session.root()` in a mod). Whatever they read or write on a project (checkpoints, `.claude/settings*.json`, research dumps) lives there and nowhere else: not in the shell's current directory after a `cd`, not in a nested or parent repository, not in the main folder of a worktree. Never `cd`, never derive a folder from `git rev-parse --show-toplevel` or `--git-common-dir`; run Git as `git -C "<root>"` and name paths relative to it. A skill text that needs the folder says `<root>`/`<cwd>` is the launch folder, never "the caller's directory".
- **Never recursively delete a skill directory based only on the `SKILL.md` sentinel.** `writeSkills`/`removeSkills`/`pruneOrphanDirs` must classify per-file: anything beyond the owned template tree is user data — preserve it and report via the `preserved` list. All file writes that carry an end-of-body sentinel go through `writeFileAtomic` (tmp + rename) so a torn write can't strand a file in `foreign` state.
- **`cah doctor` exits non-zero when unhealthy** (a skill with a missing owned file is `incomplete`, counted as missing; global doctor also checks ccgp profiles and `CLAUDE_CONFIG_DIR`; older-generation commands and agents count only in a dir that holds some of them, `withoutAbsentOlderModels`) — 2 if any `foreign` files block a clean install, 1 if expected files are `missing`, 0 only when fully healthy. It is a CI/script health gate; don't regress it back to always-0.
- **Class flags (`--codex-agents`, `--codex-skills`, `--commands`) share one flag-handling path.**
  `lib/cli.js`'s `OPT_IN_FLAG_CLASSES` + `applyOptInFlags()` is the single
  place that implements "`--<flag>` alone replaces the default class set;
  `--<flag>` combined with `--only` adds to it." Add a new flag-selectable
  class here rather than hand-rolling another `applyXFlag` function. A class
  is opt-in only if it is absent from `SELECTOR_CLASSES` (the default-install
  set) — today those are `codex-agents` and `codex-skills`. `cmdDoctor()` gates
  each opt-in class with zero installed items out of the health count.
  `commands` was opt-in in 0.8.0 because of
  [anthropics/claude-code#81318](https://github.com/anthropics/claude-code/issues/81318);
  it is back in the default set since that was fixed in Claude Code v2.1.280.
