# Changelog

All notable changes to `cc-arch-hands` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `cah clock on|off|status [--global|--local] [--cwd PATH]`: the statusLine and the `Stop`/`PostToolUse` chat stamps of `/clock`, written in one step under the shared settings lock. It moves older entries (a bare `cah-status`, another home, a refresh interval in milliseconds) to the current form, keeps every foreign hook, and refuses invalid JSON, an unsafe bin path and a file where `cah probe statusline` is running. `on` writes nothing to a file whose `statusLine` belongs to another tool; `on --force` replaces it and prints the old entry.

### Changed

- The `/clock` skill only runs `cah clock`; the agent no longer edits `settings.json` itself. Two behaviours change: the global scope also covers every ccgp profile and a `CLAUDE_CONFIG_DIR`, and `/clock --off` clears only the global scope (it used to clear the project too); use `/clock --off --here` for the project.

### Fixed

- `cah nobg`, `cah rewake`, `cah probe statusline`, `/clock` and the removal of the old checkpoint-watch hook did not recognise their own entries once `settings.json` had lost the `cah-sentinel` and `cah-name` keys: `status` said they were off, `off` removed nothing, and another `on` added a second copy of the hook. An entry with neither key now counts as ours when its command only runs our bin from a `cah-bin/bin` folder; a command with anything added to it stays the user's. Missing keys alone do not make an entry outdated, and `on` replaces doubled hooks with one.

## [0.21.0] - 2026-12-21

Upgrading: a plain `cah install` now writes 20 commands and 20 agents and removes the older ones a previous version installed. To keep them, run `cah replace-old off` **before** installing; to get them again, `cah install --old-models`. The names have shifted: `o1*` was Opus 5 and is now Opus 5.5, `s1*` was Sonnet 5 and is now Sonnet 5.5.

### Added

- `cah install --old-models` (and `reinstall --old-models`): install the older model generations next to the newest, in every ccgp profile too.
- `cah replace-old on|off|status`: whether a plain install removes older commands and agents (`on`, the default) or keeps and refreshes the ones already installed (`off`, `reinstall` included). Stored as `replaceOldModels` in `~/.claude/cah.json`; other keys of the file are kept, and an invalid file stops a run that writes commands or agents before it changes anything.
- `cah doctor` does not count older models that were never installed as missing.

### Changed

- **Breaking: Claude Opus 5.6 and Claude Sonnet 5.6 are the new top Opus and Sonnet.** `ol`…`oxx` and `sl`…`sxx` now target `claude-opus-5-6` and `claude-sonnet-5-6`. Every older tier shifts back one slot without dropping a generation: `o1*` is Opus 5.5, `o2*` Opus 5, `o3*` Opus 4.8, `o4*` Opus 4.7, the new `o5*` Opus 4.6; `s1*` is Sonnet 5.5, `s2*` Sonnet 5, `s3*` Sonnet 4.6, the new `s4*` Sonnet 4.5. 77 model definitions, 154 command+agent bodies.
- **Breaking: only the newest model of each family is installed by default.** The older commands and agents (`f1*`, `o1*`, `s1*`, `h1*` and further back) come with `cah install --old-models`; a plain install removes the ones an earlier version wrote.
- Checkpoints are made, read, listed, pruned and committed only in the launch folder, the folder the harness was started in, in every harness (Claude, Codex, OpenCode, OMP). This replaces the main-folder rule of 0.19.0: a checkpoint never goes to the folder the work happens in, a nested or another repository, the parent repository of a linked worktree or a folder a shell has moved to with `cd`; a session started in a linked worktree keeps its checkpoints there. The shared text is `templates/shared/checkpoint-launch-folder.md` (the old `checkpoint-main-worktree.md` is gone), the check is `git -C "<root>" rev-parse --is-inside-work-tree`, the commit commands use a path relative to the launch folder, and the commit helper `commit-checkpoint.mjs` takes `--name <file>.md [--root <launch-folder>]` (without `--root` it works in its own directory). The fallback into a worktree and the "confined to its worktree" paths are gone.

### Fixed

- The checkpoint-watch cycle (`/ccheckpoint-now`, the 90% cycle and the silence cycle) stopped with "the checkpoint … was not written" although the file existed, when the session had moved into another repository with a shell `cd` (a nested repository inside the launch folder, or the folder above it): the mod looked in the repository of the shell's current directory, and the agent followed the "Primary working directory", which Claude Code moves after a `cd`. The mod now takes the folder the session started in from `$.session.root()` (a host without it: `$.session.cwd()`), names it to the agent as `/checkpoint <name> --root "<folder>"` and `/resume <name> --root "<folder>"`, and looks and commits only there; the checkpoint and resume skills take `<root>` from `--root` first. The "was not written" message names the folder it searched.
- The settings skills (`/checkpoint-watch`, `/checkpoint-idle`, their commit variants, `/nobg`, `/rewake`, `/clock`) define `<cwd>` as the launch folder, so a shell `cd` no longer sends the setting into another project.

## [0.20.0] - 2026-12-12

### Added

- The `research` skill: `/research @agent-name <instructions>` runs the named sub-agent on a read-only research task and stores its findings as a Markdown file under `docs/research/` of the project. The file is written by the `dump-result` MCP server (tool `dump_result`) that ships in the skill's folder: `.claude-plugin/plugin.json` and `.mcp.json` make Claude Code load the folder as the plugin `cah-research@skills-dir` and start the server with the session. `cah install --only research` installs the skill and the server together, installing again updates them, `cah reinstall` restores every file, `cah uninstall` removes both (a file the user added in the folder stays), a global install repeats it in every ccgp profile, and `cah doctor` and `cah list` report a skill with a missing file as incomplete. The tool takes an `id`, a `title` and the `content`; the agent is asked only for a short identifier in kebab-case (ASCII letters and digits, for example `installer-write-order`) and hears nothing about files, and the server builds the name `<stamp>-<id>.md` from it, so a name holds only `a-z`, `0-9` and `-` (an id without an ASCII letter or digit becomes `result`; the title may be in any alphabet and never reaches the name). The server never overwrites a dump (a taken name gets `-2`, `-3`, …), takes no path from an agent, limits a dump to 2 MiB and writes under `CLAUDE_PROJECT_DIR` (else its working directory); the title becomes the H1 unless the content starts with one. A plugin server's tool is named `mcp__plugin_cah-research_dump-result__dump_result`, so the skill and the agent find it with `ToolSearch` by its short name `dump_result`. An agent never sees the skill's text, so the skill makes the coordinator end the prompt of every agent a run launches (the named one, helpers, `Explore`, a synthesis agent) with one self-contained block. The block names the full tool name and says to pass the result of the research to `dump_result` yourself, exactly once, as the last call before the reply, never to replace it with another tool, and to return the tool's answer unchanged; it avoids the words report, file and save, because an agent whose role forbids writing reports refuses a call described that way. The coordinator never calls `dump_result` itself: it checks the agents one by one (a reply with the `Saved:` line is a delivered result; findings without it make it continue the agent once, asking for the answer of the call and not for a second call, and, if that fails, print them as text, name the agent that did not deliver and suggest `general-purpose`; a bare status or error is not a result; a synthesis agent gets the real paths; a task is closed only when its agent delivered). `Explore`, whose read-only rules make it skip the call, is not the skill's example agent. Tests drive the server over stdio (`test/research-mcp.test.js`, helper `test-support/mcp-stdio-client.js`) and cover the template and the whole installer life cycle (`test/research-install.test.js`). CI validates the folder with `claude plugin validate`.

### Fixed

- Under ccgp the statusLine and the chat stamps fell back to Claude Code's own model name (for example `Fable`) for a minute after a single failed lookup of the mapped model, and the same happened right after a model switch, when the first lookup of a new model ran with a 200 ms deadline while ccgp was busy. Every failure was cached as "no mapping" for 60 seconds and replaced a label that had just been good. A lookup now tells a failure that may pass (no answer in time, a dropped connection, a 5xx, 408 or 429) from the proxy's own answer (404, a redirect, a broken or mismatching body): after a failure that may pass the last good label of that model stays on screen for up to 24 hours and the proxy is asked again after 5 seconds, while the proxy's own refusal drops the label and holds for a minute as before. The deadline is 1 second. The cache moved to `proxy-label-<n>.json` (the old `proxy-model-<n>.json` files are neither read nor touched, so an older `cah` keeps working) with up to 8 entries per file, so two models that share a file no longer push each other out, and a failed entry records its `reason` (`timeout`, `network`, `status-503`, `status-404`, `mismatch`, …) to name the cause when the label is missing.

- The silence cycle of the checkpoint-watch mod (`/checkpoint-idle`) took a session that waited for its own background work for an idle one: with a `gh run watch` on a 30-minute CI run in the background, the checkpoint and compaction started 14 seconds before the watcher's notification, which was then held instead of waking the session. The mod now records a main-loop tool result that leaves work running (a shell command sent to the background, a `Monitor` with a deadline) and closes it on the task notification that reports its end or on `TaskStop`; while such a task is open, or a subagent is still at work, the silence timer waits, at most until 50 minutes of silence. A task whose end is never reported stops counting two hours after it started. The list survives a hot reload of the mod. A timer that ran out just before a turn began and ended no longer starts a cycle for that older silence.

- After `/compact` the statusLine kept no context gauge until the first answer: the envelope carries no usage then and the transcript scan stops at the compaction boundary. It now reads `[░░░░░░░░░░] 0% (0k/1M)` while a compaction is the last thing in the transcript, and measures again with the first answer. A session with no transcript yet still shows no gauge.

### Changed

- Codex agents follow GPT-6.3 Astra: Astra 6.3 (`gpt-6.3-astra`, 922k window like the other latest models, pinned in `ContextWindowOverrides`) takes the primary aliases `la`/`ma`/`ha`/`xa`/`xxa`/`ua`, plus the new `pa` for its `persistent` effort (long-running work); Astra 6.2 shifts back to suffix `1` (`la1`..`ua1`) and Astra 6 to suffix `2` (new `la2`..`ua2`). The registry now holds 65 agents, also for OMP and OpenCode, which carry `persistent` literally like `ultra`. Reinstalling rewrites the owned `la`/`la1`… files with the new models and adds the new ones; an alias such as `ha1` now means Astra 6.2, not Astra 6. The `gpt-6.3-astra` row of `lib/codex-model-specs.js` was written by hand (the Astra 6.2 window and efforts plus `persistent`, as the Codex 0.177 catalog lists them); run `npm run sync:codex` with a Codex that lists the model to replace it.
- `/checkpoint` (Claude, Codex, OpenCode and OMP) keeps absolute paths of the machine out of the file it writes: paths are relative to the main folder, the main folder is named by its branch alone, a linked worktree by its folder name and branch, and the worktree-fallback line names no path. The rule is one shared fragment, `templates/shared/checkpoint-no-machine-paths.md`, pinned by a test. Paths reported to the user in the chat stay absolute.

## [0.19.1] - 2026-11-17

### Fixed

- The context window of the latest Codex models is 922k, not what the catalog of Codex 0.169 reports: `gpt-6.2-sol` and `gpt-6.1-sol` (were 500k), `gpt-6.1-terra` (500k), `gpt-6.2-astra` (272k) and `gpt-6-luna` (272k) now carry `contextWindow` 922000 in `lib/codex-model-specs.js`, and their `maxContextWindow` is lifted to 922000 so it never sits below the window. The windows are pinned in `ContextWindowOverrides` (`scripts/codex-models.js`), so `npm run sync:codex` keeps them. The older `gpt-6-*` and `gpt-5.6-*` models are unchanged.

## [0.19.0] - 2026-11-17

### Changed

- Codex agents follow GPT-6.2: Sol 6.2 (`gpt-6.2-sol`, 500k window) takes the primary aliases `ls`/`ms`/`hs`/`xs`/`xxs`/`us`, and Astra 6.2 (`gpt-6.2-astra`, 272k window) takes `la`/`ma`/`ha`/`xa`/`xxa`/`ua`. The older releases shift back one slot each: Sol 6.1 → suffix `1`, Sol 6 → `2`, Sol 5.6 → `3` (new `ls3`..`us3`); Astra 6 → suffix `1` (new `la1`..`ua1`). Terra and Luna aliases are unchanged. The registry now holds 58 agents, also for OMP and OpenCode; windows and efforts come from `codex debug models` (Codex 0.169.0). Reinstalling rewrites the owned `ls1`/`ls2`/`la`… files with the new models and adds the new ones; an alias such as `hs1` now means the previous Sol, not the one it meant before.
- Everything the package writes or prints is English now. The agent-tag rules written into OMP `APPEND_SYSTEM.md` and OpenCode `AGENTS.md`, the prompt line of the OMP and OpenCode agents and the titles of the Codex `cli-run` MCP tools were Russian; a reinstall refreshes them. The reset times of the statusLine and the chat stamp read `→1h 23m` and `→sat 27.06 16:19` instead of Russian letters and weekday names.
- The language of the reset times is a setting: `CAH_LOCALE` holds a BCP 47 tag (`ru-RU`, `de-DE`, `fr-FR`, …) and the short weekday name follows it (the hour/minute letters are Russian under a Russian tag and `h`/`m` otherwise). English is the default, an unknown tag falls back to English, and the earlier, undocumented `CAH_WEEKDAY_LOCALE` is still read.
- The five single-file installers (model commands, model agents, Codex, OMP and OpenCode agents) share one implementation, `lib/leaf-installer.js`; behaviour is unchanged. `cah nobg` and `cah rewake` likewise share one command body, `lib/cli-hook-command.js`.
- Checkpoints are made, read and committed only in the repository's main folder, for every harness: Claude `/checkpoint`, `/ccheckpoint`, `/resume`; Codex `$checkpoint`, `$ccheckpoint`, `$resume`; OpenCode and OMP `/checkpoint`, `/ccheckpoint`, `/checkpoint-resume`. Run from a linked worktree they write, read and commit in the main folder by absolute path (the main folder is the reference point: the repo state is taken from it and lists every linked worktree with its branch, status, last commit and what is done there) and never create or enter a worktree. A session that its harness confines to its own worktree reads the other folders through `git worktree list --porcelain`, never works around a refused `git -C`, and, when even the write into the main folder is refused, writes the checkpoint into the worktree's `docs/checkpoints/` with a note to carry it into the main folder (committed on the worktree's branch). `/resume` lists checkpoints of the main folder and of every linked worktree, with the folder of each. The branch is not restricted. The shared commit helper (`commit-checkpoint.mjs`) resolves the main folder in code and commits there, also when run from a linked worktree. The Claude skill texts were also tightened without dropping rules.
- `/checkpoint-watch` is now a full automatic cycle instead of a one-time hint. Its skill folder ships a Claude Code mod (`.claude-plugin/plugin.json`, `hooks/register.mjs`, `hooks/engine.mjs`, `types/index.d.ts`) that Claude Code 2.1.287 or later loads from `~/.claude/skills/checkpoint-watch/` in every terminal session; it acts only where the project turned it on. At 90% context (checked after each main-loop tool call and at the end of each answer) it ends the running turn without aborting it: it refuses the agent's further tool calls and asks for a one-line status (an abort is the last resort after eight refusals, because after a plugin's abort Claude Code refuses the plugin's next command). Then it runs `/checkpoint watch-<date>-<time>`, compacts the session (`$.session.compact`, or the `/compact` command where the host refuses it), appends `## Held events` to the checkpoint, commits only that file in `commit` mode (`git commit --only`, never a push; an ignored `docs/checkpoints/` is reported, never force-added), and runs `/resume` on it. Between the stop and `/resume` every prompt that would wake the session (typed messages, background-task completions, scheduled and `/loop` ticks, hook wake-ups, peer and channel messages) is dropped and recorded with its time, origin and full text, and a prompt already queued that starts a turn is recorded too and its tool calls are refused. A command Claude Code refuses (after an Esc) is sent as a prompt; one it drops too fails the cycle at once. A cycle that fails or is cancelled with `/checkpoint-watch-cancel` ends the hold and sends the held events back as one prompt (kept for the next prompt if the host refuses it); after a cancel the next cycle waits until the context drops below 90%, after a failure it is retried after 60 s, up to three failures in a row, then it waits too (when the host refused the command, the user's next message lifts the wait). Claude Code's idle compaction (`idleCompaction`: a long session left idle about 54 minutes, before its one-hour prompt cache expires) gets the same cycle: an `auto` compaction that comes with no turn running and at least 30 minutes after the last answer is vetoed and replaced by checkpoint → compact → `/resume`; threshold, manual, plugin and precompute compactions pass through. The skill now runs `cah checkpoint-watch` instead of editing settings by hand, and both `on` and `off` remove the Stop hint hook earlier releases wrote into the project's `.claude/settings.json`. `checkpoint-watch` no longer auto-pulls `bins`; `cah-checkpoint-hint` is still shipped for projects that keep the old hook.
- A reload of the checkpoint-watch mod (`/reload-plugins`, any `cah install` of the skill) no longer loses its work. The cycle in flight, the running turn and the end of the last one are kept in the session's `$.state` (contract in `types/index.d.ts`). The host cancels the older instance's pending waits, so the reloaded mod redoes the step the cycle was in: it asks for `/checkpoint` again only if the file is not there yet, compacts only if the context has not already shrunk since the compaction began, then resumes; a compaction retry checks the context again, so it never compacts twice, and a reload while the turn is being stopped asks for `/checkpoint` at once (the host runs it when the session is idle; the old turn stays refused) instead of waiting for an end it may have missed. Claude Code's idle compaction is still recognised after a reload and the silence timer runs on for the rest of the silence. A saved cycle older than the cycle limit is forgotten.
- `cah doctor` and `cah list` report a skill whose manifest is ours but whose other files are gone (a lost mod engine) as `incomplete`, which doctor counts as missing; a global `cah doctor` and `cah list` also cover the commands, agents and skills of every ccgp profile and of a `CLAUDE_CONFIG_DIR`.
- `cah rewake`, `cah nobg`, `cah checkpoint-watch`, `cah checkpoint-idle` and `cah probe` read, render and lock `settings.json` through one module, `lib/settings-file.js` (a BOM is stripped on read; indent and line ends of the file are kept); its error class is `SettingsFileError`, which replaces `WatchSettingsError`, `HookSettingsError` and `RewakeSettingsError`. `removeBins(binDir, options)` lost its unused source-root argument. Behaviour is unchanged.

### Added

- Shared template fragments: harness-neutral text lives once in `templates/shared/<name>.md` and is pulled into any Markdown template by a whole-line `{{include:<name>}}`. `Templates.skillTree` expands it, so every installer (Claude, Codex, OpenCode, OMP) and `--templates <dir>` get the same text; a missing fragment, an inline include or a nested include fails the install. The main-folder rule above is the first fragment.
- Explicit [ccgp (cc-go-proxy)](https://github.com/PHPCraftdream/cc-go-proxy) support. A global `install`, `reinstall` or `uninstall` now also applies its commands, agents and skills phases to every ccgp profile folder (`<ccgp home>/claude/<name>` holding ccgp's `.ccgp-mirror.ktav`, for `CCGP_HOME`, `./.ccgp` and the default `<user config dir>/cc-go-proxy`), and to a `CLAUDE_CONFIG_DIR` under the home dir that is neither `~/.claude` nor a profile, so running profiles get the change without a restart; ccgp itself copies from `~/.claude/` only when a profile starts. Same ownership rules as `~/.claude/`; bins stay shared in `~/.claude/cah-bin/`; project-local installs leave profiles alone. A default ccgp home or config dir outside the current home dir is ignored, so a sandboxed `HOME` never reaches real ones. The new README section "ccgp support" also documents that the context gauge follows ccgp's model mapping (the routed backend model label and the per-profile window passed as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) and that the measured-context cache keeps sessions of different profiles apart.
- `/rewake` skill and `cah rewake on|off|status`: wake a session whose turn an API error cut off (`API Error: Connection lost mid-response`, overloaded, server errors), which Claude Code itself leaves idle. A new companion bin `cah-rewake` runs as an async `StopFailure` hook with `asyncRewake`: it waits 60 s, 120 s, 240 s, 480 s, then 900 s (at most 6 tries in a row per session) and exits 2, which wakes the session with a request to continue the interrupted work and to check a half-applied action first. An async `Stop` hook resets the counter after a normal turn. No wake when the session moved on during the wait, nor for authentication, billing, invalid-request, unknown-model, output-cap and `rate_limit` errors. Events are logged to `~/.claude/cah-bin/cache/rewake.log`. The global target is `~/.claude/settings.json` plus every ccgp profile's and a `CLAUDE_CONFIG_DIR`'s `settings.json`; `--local`/`--cwd` target one project. Only the sentinel-tagged hooks are touched, under the shared settings lock with a compare-and-swap publish; a CRLF file stays CRLF and a hook whose matcher was edited reads as `stale` (`on` puts it back).
- `/ccheckpoint-watch` skill: the commit variant of `/checkpoint-watch` (see Changed). `--only ccheckpoint-watch` auto-adds the `checkpoint-watch` skill, whose folder carries the mod (new `SkillSkillDeps` in `lib/manifest.js`).
- `cah checkpoint-watch on [--commit] | off | status [--cwd PATH]`: turns the checkpoint-watch cycle on or off for one project by writing `{ "cahCheckpointWatch": { "mode": "checkpoint" | "commit" } }` into its `.claude/settings.local.json` under the shared settings lock with a compare-and-swap publish. It refuses a folder outside a Git repository and is never global.
- `/checkpoint-idle` and `/ccheckpoint-idle` skills and `cah checkpoint-idle on [--commit] [--minutes N] | off | status [--global|--local] [--cwd PATH]`: the checkpoint-watch cycle (checkpoint → compact → held events → commit in the `ccheckpoint-` variant → `/resume`) also starts after N minutes of silence (default 30, 5 to 50; Claude Code has no setting for its own idle-compaction delay of about 54 minutes). The mod arms a timer when a main-loop turn ends, a new turn or prompt resets it, and when it runs out with no turn running, at least 200k tokens of context (Claude Code's floor for idle compaction) and the folder inside a Git repository, it runs the cycle; a failed silence cycle blocks the next until the context shrinks. Off by default; `cahCheckpointIdle` lives in the project's `.claude/settings.local.json` or, with `--global`, in `~/.claude/settings.json` and every ccgp profile's `settings.json` (new shared `lib/settings-targets.js`, also used by `cah rewake`); the project setting wins and a project `off` mutes a global one; `status` reports the setting of the config dir the session runs from. The mod reads it after every turn, so no restart is needed. Both skills auto-add the `checkpoint-watch` skill, which carries the mod.
- `/checkpoint-now` and `/ccheckpoint-now`: commands registered by the checkpoint-watch mod that run the whole cycle (`/checkpoint`, compaction, held events, optional commit, `/resume`) at once, in any Git repository, whatever the context size and without turning the watch on; the checkpoint is named `now-<date>-<time>`, a failed run does not hold back the 90% cycle.
- `/nobg` skill and `cah nobg on|off|status`: a global (or per project) `PreToolUse` hook on Bash, run by the new companion bin `cah-nobg`, that denies a command detaching a job from the tool call: a bare `&` that no later `wait` of the same (sub)shell reaps, `nohup`, `setsid`, `disown`, `coproc`, `daemonize`, `systemd-run`, `batch`, `at <time>`, Windows `start`, `screen -dm`, `tmux new -d`, `cmd /c start`, PowerShell `Start-Process`/`Start-Job` without a wait, also quoted, as `x.exe`, behind wrappers with their options (`sudo -Eu www`, `env -u X`, `timeout -s KILL 5`, `command`, `xargs`, `find -exec`), and inside `$(…)`, backticks, `bash -c`, `env -S`, `eval` and a heredoc fed to a shell; a case pattern, a function definition, a relative script (`./bin/start`), an assignment value, `${…}`, `(( ))`, `;&`, `tmux attach -d` and `screen -dr` are not commands. The agent is told to run in the foreground or use `run_in_background: true`. Global scope also covers every ccgp profile. Hook editing moved into the shared `lib/sentinel-hooks.js`, which `cah rewake` now uses too.
- `/resume` acts on a checkpoint's `## Held events`: user messages first (they came after the snapshot), finished background tasks taken as results, stale ticks skipped.

### Fixed

- `cah probe statusline start|stop` rewrote a CRLF `settings.json` with LF line ends; it keeps CRLF now, as `cah rewake` does.
- The hook bins (`cah-stamp`, `cah-checkpoint-hint`, and the new `cah-rewake` and `cah-nobg`) did nothing when started through a symlinked or junctioned path (a linked `~/.claude`, an npm bin link): their "run only when started directly" check compared the realpath Node gives the module with the unresolved `argv[1]`. Both sides are now resolved.
- The daily cache sweep run by `cah-status` never reclaimed recovery directories (`<leaf>.json.cah-owned-remove`, `<leaf>.json.cah-owned-publish` and its `.quarantine-<uuid>` form) of the disposable caches, nor temps in the marker namespaces. They go after a week (never a file such as `probe-backup.json`), a directory that cannot be removed no longer makes the sweep rerun on every render, and an aged publication fence with no readable proof no longer makes the sweep skip every temp and the daily stamp for good. `cah-rewake` removes temp state files a killed writer left.
- `cah-status` renders from the cached update check and refreshes it after printing, so the bar never waits on the network.
- `/checkpoint-prune` (Claude, OpenCode, OMP) resolved the folder with `git rev-parse --show-toplevel`, so from a linked worktree it looked in the worktree while checkpoints live in the main folder; it now uses the main-folder rule of `/checkpoint` and `/resume`, and the Claude skill accepts only a plain slug as a name and never follows symlinks.
- `/repo-sight`: the churn and bug-cluster probes listed the whole repository whatever the directory (they now end with `-- .`) and counted the blank line between commits as the top file, the co-change probe printed only the suspect file itself, and the behaviour step ran tests and edited a file without saying it needs the user's permission.
- `npm run check:licenses` did nothing, and so passed, when started through a linked directory; it compares real paths now.
- Codex `cli-run`: a job whose log file could not be created took the whole worker down, so the other jobs never ran and no completion message was queued; that job is now reported as failed and the run finishes. Inline output skips a job that has no log.
- A transient rename or unlink failure in the atomic writer waited in a busy loop (a full core for up to 320 ms per retry); it now sleeps without spinning.
- The `/clock` skill text: stale mentions of `/checkpoint-watch` as a Stop-hook writer, a `--off` description that differed between sections, and Russian passages in an English text.
- The OMP and OpenCode command and skill texts lost a commit-helper path that holds `$&`, `$$` or `` $` `` (the placeholder was replaced with a string pattern); the path is now inserted verbatim.
- The managed Codex `AGENTS.md` and OMP `APPEND_SYSTEM.md` sections are written with the file's own line ends (a CRLF file stayed mixed before), and a file that held only the section is removed with it. One shared helper (`lib/marked-section.js`) now does this for both.
- `/babysit` and `/babygoal` no longer make agents delete and recreate the babysit cron. `/babygoal`'s closing check demanded a job "whose cron expression matches the interval", while `/babysit` stops on an existing job and must not replace it: a job with another interval (or an older saved prompt) therefore failed the check and the agent fixed it with `CronDelete` + `CronCreate`. The check now only needs one `# babysit tick` job of any interval (several → report ids and stop), the sentence "Recreate an existing babysit job to apply the new logic" is replaced by a rule that a job is created once and replaced only on the user's explicit request, and the tick prompt itself says that deleting its own job is the only cron action a tick takes. Existing cron jobs keep the old saved prompt; `/babysit` reports the difference and leaves them be.

## [0.18.0] - 2026-11-09

### Added

- License gate in CI: `npm run check:licenses` (`scripts/check-licenses.js`) checks the package license and every `package-lock.json` entry (dev included) against a permissive allowlist, evaluates SPDX expressions (`OR`/`AND`/`WITH`), and fails on copyleft, missing or unparseable licenses and on declared dependencies without a lockfile. It runs as a separate `licenses` job in `ci.yml` (which also gates `publish.yml`) and in `npm test`.

### Changed

- Fable 5.2 (`claude-fable-5-2`, 1M context) is the top Fable: `/fl` `/fm` `/fh` `/fx` `/fxx` and the matching agents now target it. The releases-behind-top tiers shift back one slot without dropping a generation: `f1*` is Fable 5.1 (`claude-fable-5-1`) and the new `f2*` tier keeps Fable 5 (`claude-fable-5`). 67 model definitions, 134 command+agent bodies.
- `/resume` (Claude Code, Codex, OpenCode, OMP) no longer asks whether to merge tasks with the live list: it restores only the tasks that are not in the list yet (matched by `subject`/content), leaves live ones untouched, and continues straight with a ready task. It stops to ask only when an open question blocks every ready task.

### Fixed

- `cah-status`: the retained last-measured-context cache is now keyed by session and transcript. Two sessions sharing one `session_id` (e.g. a ccgp mirror of a resumed session) no longer clobber each other's checkpoint, so the context gauge no longer disappears while streaming.
- `cah install`/`uninstall`: removes orphaned `.cah-tmp-<pid>-<token>` files (exact name, older than 24 h, not referenced by a publication proof) in the `cache/` root and in `rate-context`, `rate-quota`, `context-measured`, `context-trace`. Previously such temps left by killed writers accumulated without bound (up to 200k files).
- Root cause of the stranded temps: Claude Code cancels an in-flight statusLine command whenever a new update fires, and every `cah-status` render rewrote up to four cache files (`rate-limits.json`, its `rate-quota` and `rate-context` sidecars, the `context-measured` record) even when nothing but the timestamp changed; a run cancelled inside one of those writes left its temp behind. Before 0.17.0 a writer could also wait up to ~30 s on a busy publication fence with its temp already on disk, which turned almost every cancelled render into a leak. Now an unchanged rate record is rewritten at most once a minute and an unchanged measured-context record at most every 15 s (a changed value is still written at once), so a typical render performs no write at all.
- `cah-status` runs the same stale-temp sweep automatically at most once every 24 h (after the line is printed, stamp `cache/stale-temp-sweep.stamp` touched only after a complete sweep), so orphans no longer wait for the next `cah install`. New shared runtime leaf `lib/stale-temps.js`.

## [0.17.0] - 2026-10-26

### Added

- Codex agents for the new Terra 6.1 model (`gpt-6.1-terra`, Codex also accepts `ultra`): `lt`, `mt`, `ht`, `xt`, `xxt`, `ut`. The previous Terra 5.6 (`gpt-5.6-terra`) moved one slot back: `lt1`, `mt1`, `ht1`, `xt1`, `xxt1`, `ut1`. The registry holds 46 agents, also for OMP and OpenCode. The context window of `gpt-6.1-sol` in `lib/codex-model-specs.js` follows `codex debug models`: 500k instead of 272k.

### Changed

- Claude Code `/ccheckpoint` commits the file with ordinary `git add` and `git commit --only` in short separate calls instead of a 300-line shell block with hand-made lock files, a temporary index and `commit-tree`/`update-ref`, which agents broke when carrying it into a command. The agent fixes and repeats a mistyped call itself; the user hears only of a real blocker: an unfinished merge/rebase, someone else's `index.lock`, a failed hook, a denied permission. Commit hooks now run.
- The minimum supported Node.js version is now 24; CI checks Node 24 on Linux, macOS and Windows instead of the earlier 18/20/22/24 matrix.

### Fixed

- `/clock` keeps the 5h meter through a brief absence of `five_hour` in the Claude statusLine envelope: it uses the last measurement of the same session for up to 5 minutes and only until its reset. Codex models and other sessions never inherit someone else's 5h limit; a stale value is never shown as fresh.
- Writing the context and quota cache no longer waits on a busy or unsupported publication fence: it skips the best-effort write instead of blocking the statusLine for seconds. Ordinary atomic operations keep their retries and ownership checks; recovery data is not removed.
- `/clock` writes `refreshInterval: 60` in seconds instead of the erroneous `60000` (16 hours 40 minutes). Running it again migrates the managed setting; `CAH_STATUSLINE_REFRESH_MS` is converted from milliseconds to seconds, rounded up, with a 5-second minimum.
- The bar, the chat stamp and the checkpoint hint honour `CLAUDE_CODE_AUTO_COMPACT_WINDOW` without exceeding the model's window: they show `922k` instead of `1M`, for example, and compute the percentage against the same limit. Invalid values are ignored; the original window in the session cache is not overwritten by the reduced limit.
- The transcript fallback takes the last `message` / `fallback_message` measurement from `usage.iterations` instead of the total spend and joins split model/usage records only inside one `requestId`.
- With a zero or missing total context usage the bar uses the measured components of the current usage, cache included. For a zero streaming placeholder it may keep the last measurement of the same model from the standard transcript; it never crosses a compaction and uses no fallback with `current_usage: null`. No extra labels are shown; with no measurement the context block is hidden for the moment instead of a false `0%`.

## [0.16.1] - 2026-10-08

### Added

- Every Claude alias record now carries `contextWindow` and every Codex agent record
  carries `contextWindow` and `maxContextWindow` (tokens), so consumers no longer parse
  `(1M)` out of `display`.
- `cah models --json` prints the manifest as one JSON line (`schemaVersion` 1): Claude and
  Codex aliases with their windows, plus each Codex model's accepted efforts. Consumers
  such as Rush can read it instead of executing `lib/manifest.js`.
- `npm run sync:codex` (and `sync:codex:check`) rewrites the generated
  `lib/codex-model-specs.js` from `codex debug models` and exits 1 when the manifest and
  Codex disagree about efforts. `npm test` compares the manifest with the installed Codex
  and skips that check when Codex is absent.
- Codex agents `us1` (Sol 6 ultra) and `ua` (Astra ultra): Codex accepts `ultra` on
  `gpt-6-sol` and `gpt-6-astra`. The registry now holds 40 agents, also for OMP and OpenCode.

### Removed

- Codex agent `ul1` (`gpt-5.6-luna` at `ultra`): Codex does not accept `ultra` on
  `gpt-5.6-luna`. Reinstalling prunes an owned `ul1` file (Codex, OMP and OpenCode); use `ll1`..`xxl1`, or `us2` or
  `ut` when `ultra` is needed.

## [0.16.0] - 2026-10-07

### Added

- **Claude Haiku 5.5** (`claude-haiku-5-5`, 1M context, all five effort levels,
  needs Claude Code v2.1.293 or later): commands and agents `hl`, `hm`, `hh`, `hx`,
  `hxx`. Haiku 4.5 moves back one slot as `h1l`, `h1m`, `h1h`, `h1x`, `h1xx`
  (Claude Code applies no effort to Haiku 4.5, so those five run it identically).
  The status line now counts `claude-haiku-5-5` against a 1M context window.
  Haiku now uses the same releases-behind numbering as Opus, Fable and Sonnet.
- **Optional OpenCode integration** (written against OpenCode 1.18.34). Three
  opt-in classes plus a grouped flag: `--opencode-agents`, `--opencode-commands`,
  `--opencode-skills` and `--opencode`. Nothing is queried at install time:
  OpenCode, the provider connection and model availability are never checked.
  `cah list` and `cah doctor` accept the same flags to inspect only OpenCode files,
  so an OpenCode-only install can be healthy. Restart OpenCode after installing.
  - Scope: the global root is `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`,
    else `~/.config/opencode`. `--local`/`--cwd` target `<path>/.opencode` (`--local`
    requires it to exist) with no `.claude` guard.
  - Agents (`agents/`): all 39 Codex-registry aliases as `mode: subagent` files with
    `model: openai/<model>` and a literal `options.reasoningEffort` (`max` and `ultra`
    included; no capability filtering and no effort remapping). A managed exact-name
    delegation rule lives in a marked section of `AGENTS.md` (the project-root file
    for local installs): an agent name in a request means delegate to that subagent,
    a mere mention is not a launch, the parent model is never switched. Foreign bytes
    are preserved, and uninstall removes an `AGENTS.md` that held only that section.
  - Workflows (`commands/` and `skills/`): the nine workflows checkpoint, ccheckpoint,
    checkpoint-resume, checkpoint-prune, babysit, babygoal, task, triage and repo-sight,
    as slash commands and same-named skills, using OpenCode's canonical todo statuses
    and the native `todowrite`. A parity test keeps each command and its skill the same
    text. `opencode-skills` auto-adds `opencode-commands`; the runtime is published
    before the skills that need it and removed after them.
  - Runtime (`cah-opencode/` and `plugins/cah-babysit.js`): the `cah_todos` tool (a
    read-only view of the session todos, because OpenCode has no `todoread`) and the
    session-only `cah_babysit` heartbeat (`arm`, `status`, `off`): one timer per session,
    1 second to 7 day intervals, armed only with unfinished todos in a main session,
    wakes only an idle session and never queues a second wake while one is unresolved.
    It stops on completion, session deletion, an assistant error or abort, or 30 minutes
    without a resolved wake; every stop raises a TUI toast and shows up as `stopped` in
    `status`. It cannot revive a closed OpenCode process. The isolated-index checkpoint
    commit helper ships alongside. Foreign runtime files block install; owned orphans
    are pruned.
  - Checked against a real OpenCode 1.18.34 (`debug agent`, `debug skill`, `debug config`
    and direct tool calls): agent registration with model and effort, discovery of every
    skill and command, plugin loading, and `cah_todos`/`cah_babysit`. No inference ran, so
    provider support for a given effort and a model-driven babysit wake are untested.

### Changed

- Templates are pinned to LF in `.gitattributes`, so a Windows checkout with
  `core.autocrlf` no longer installs CRLF bodies followed by an LF sentinel line.
- The README model table drops its "no effort" column, which no alias uses any more.

### Removed

- **Breaking:** the Haiku aliases `h` and `h45` (commands and agents). Use `hm` for
  the top Haiku and `h1m` for Haiku 4.5; reinstalling prunes the old owned files.

## [0.15.1] - 2026-10-01

### Fixed

- `cli-run` now advertises honest MCP annotations: `status`/`logs` are read-only,
  while `run` remains a potentially destructive, open-world operation.
- Codex skill reinstall preserves an explicitly configured
  `tools.run.approval_mode` in the managed MCP server table. New installations
  do not grant trust automatically. The skill documents approval rejection,
  explicit trust, and the separate Codex filesystem/Git permission boundary.

## [0.15.0] - 2026-09-30

### Added

- Opt-in `--omp-agents` / `--only omp-agents` install, reinstall and uninstall
  support for OMP Markdown agents and a managed agent-tag rule in global
  `APPEND_SYSTEM.md`. Repeated install updates owned definitions and prunes
  obsolete ones without overwriting foreign agents or personal instructions.
- `--omp-profile NAME` selects a named OMP profile for lifecycle operations,
  list and doctor. OMP targets remain global regardless of Claude scope flags.
- All OMP aliases retain exact model and reasoning selections, including literal
  `ultra` for `us`, `us2`, `ut` and `ul1`. Installation does not filter them by
  runtime capabilities or substitute another effort.
- Opt-in `--omp-commands` lifecycle support for nine OMP-native workflow commands:
  checkpoint, ccheckpoint, checkpoint-resume, checkpoint-prune, task, triage,
  repo-sight, babysit and babygoal. The distinct checkpoint-resume name preserves
  OMP's built-in resume command. Commands use native todo semantics, not Claude tools.
- A session-only OMP babysit extension with bounded intervals, duplicate suppression,
  idle-only wakes, blocked-work protection and completion/session-change cleanup.
  The checkpoint commit runtime reuses the existing isolated-index Node helper.
  List/doctor cover command dependencies; foreign files are preserved.
- Unified `--omp` flag for install/reinstall/uninstall of both OMP classes.
  Alone it selects only OMP artifacts; combined with `--only` it adds both
  classes. Named profiles remain selectable with `--omp-profile NAME`.

### Fixed

- Listing/doctor no longer invokes OMP or creates a profile to inspect capabilities.
- Extracted CLI usage text into its own module to keep the production source-size
  contract intact as OMP options expand.
- Removed the incidental production interlock call-site counter and its scanner;
  behavior tests for rendezvous aliases and declared stages remain in place.
- CLI completion now sets `process.exitCode` instead of forcing `process.exit`,
  allowing stdout/stderr pipes to drain completely before process termination.
  Large JSON inventories and failure diagnostics are preserved for slow readers.

### Changed

- Normalized npm executable paths from `./bin/...` to `bin/...`.

## [0.14.0] - 2026-09-29

### Changed

- Sol 6.1 (`gpt-6.1-sol`) takes the primary Codex aliases
  `ls`/`ms`/`hs`/`xs`/`xxs` and adds `us` for ultra. Sol 6 moves to suffix
  `1`, and Sol 5.6 moves to suffix `2`, preserving their existing effort
  levels. Luna, Terra, and Astra aliases stay unchanged. The registry now
  contains 39 Codex agents.

## [0.13.1] - 2026-09-29

### Fixed

- Native Codex subagents can receive long-running job output through the
  `cli-run` MCP tool's inline delivery mode. It returns bounded output directly
  instead of queuing to unloaded spawned-agent threads.

### Changed

- Codex guidance now uses direct tools for quick Git, search, and file-reading
  commands; `cli-run` is reserved for potentially long-running jobs.
- `cli-run` requires a human-readable task name, returns its generated UID at
  launch, and posts one concise completion per task instead of one per job.
  `status` and `logs` accept either UID or exact name (latest run for repeats).
- Queued launches now return only the task name and UID, without command
  counts or filesystem paths.
- MCP tools expose human-readable title metadata (the current Codex UI still
  shows tool names). Codex guidance no longer repeats the launch acknowledgment
  or successful completion, and avoids redundant status and log reads after
  success.

## [0.13.0] - 2026-09-28

### Changed

- **Breaking alias shift: Claude Sonnet 5.5 is the new top Sonnet.**
  `sl`/`sm`/`sh`/`sx`/`sxx` now target `claude-sonnet-5-5` (1M context, all
  five effort levels). Every older Sonnet moves back one slot: `s1*` is now
  Sonnet 5 (gains `s1x`), `s2*` is Sonnet 4.6, and the new `s3*` tier keeps
  Sonnet 4.5, so no Sonnet generation is dropped. This adds 5 model
  definitions (54 in total, 108 command+agent bodies).

## [0.12.2] - 2026-09-27

### Changed

- `cli-run` is now a Codex MCP server. `--codex-skills` registers it in the
  selected scope's Codex `config.toml` as a marked `[mcp_servers.cli-run]`
  block. Reinstall refreshes only that block, and uninstall removes only it.
  Install refuses if an unmanaged `cli-run` server is already defined.
- The MCP tool `run` starts jobs in the existing detached worker and returns
  a `runId` immediately. Completion messages are routed to the calling
  thread, which is taken from Codex's tool-call metadata. The `status` tool
  reads a run's saved state.
- Completion messages no longer include job output by default, because it may
  contain secrets. They carry the exit code, the command, and the log path.
  The last 10 output lines are added only when `run` is called with
  `showOutput: true`.
- The Codex `AGENTS.md` section and the `cli-run` skill now direct commands
  through the MCP tools. They no longer require a Background Terminal, a PTY,
  or a launcher wait.

### Removed

- The `cli-run.mjs launch` and `status` command-line interface, together with
  its `--spec`, `--thread`, `--max-parallel`, and `--delivery` options, is
  gone because it duplicated the MCP tools. `cli-run.mjs` remains only as the
  internal worker entry that `run` starts.

### Fixed

- On Windows, completion messages whose output tail contained double quotes
  (for example JSON) or quoted text with spaces were lost: `codex queue`
  rejected them with "unexpected argument". `cli-run` ran the npm `codex.ps1`
  shim through PowerShell 5.1, which re-splits such arguments. It now starts
  `codex.exe` or the npm package's `codex.js` with Node directly and never
  goes through a shell.

## [0.12.1] - 2026-09-25

### Changed

- `cli-run` completion notifications now include the original command and a
  bounded tail of its output.
- Codex guidance clarifies that the PTY belongs to the `cli-run` launcher;
  worker jobs have no interactive stdin and write output to per-job logs.

### Fixed

- `cli-run` now records child-process spawn errors as terminal results and
  prevents duplicate completion handling.
- Replaced `fs.watch` coordination in the parallel-worker test with a local
  TCP rendezvous to avoid Windows/Node.js libuv watcher crashes.

## [0.12.0] - 2026-09-24

### Added

- Optional `--codex-skills` install/reinstall/uninstall class, initially shipping
  `cli-run`, `checkpoint`, `ccheckpoint`, and `resume`. `cli-run` runs approved
  CLI commands independently and queues one Codex notification per completion.
  The checkpoint skills save project-scoped session state, restore it, and
  optionally make a local checkpoint-only commit.
- `--codex-skills` also manages a marked section in Codex's global
  `AGENTS.md` requiring `$cli-run` for CLI commands. Reinstall refreshes it;
  uninstall removes only that section and preserves other instructions, even
  when the skill selection uses `--local` or `--cwd`.

## [0.11.0] - 2026-09-23

### Added

- **Opus 4.6 is back**, as `o4l`/`o4m`/`o4h`/`o4x`/`o4xx`. It fell out of the
  table when Opus 5.5 shifted everyone back a slot in 0.9.0 (only 3 N-back
  tiers were kept); the window is now 4 deep.

### Changed

- **BREAKING: Sonnet now uses "releases behind top" naming, same as Opus and
  Fable.** `s45*` (Sonnet 4.5) is renamed `s2*`; `s4*` (Sonnet 4.6) is renamed
  `s1*`. `sl`/`sm`/`sh`/`sx`/`sxx` (top, Sonnet 5) are unchanged. Re-run
  `cah install --commands` / `--codex-agents` as usual to pick up the
  renamed files — the old `s4*`/`s45*` files are pruned as orphans on
  install/reinstall, not left stranded.

### Fixed

- **`/checkpoint`, `/resume`, and `/checkpoint-prune` no longer fall back to
  `~/.claude/checkpoints/` when the caller isn't inside a git repository.**
  That fallback mixed checkpoint files from unrelated projects/agents into
  one shared global directory. All three now refuse and stop outside a git
  repo; checkpoints are strictly project-scoped, under
  `<repo-root>/docs/checkpoints/`.

## [0.10.0] - 2026-09-22

### Added

- Added optional Codex agents for `gpt-6-sol` and `gpt-6-luna` at `low`,
  `medium`, `high`, `xhigh`, and `max` effort.

### Changed

- Sol and Luna's unversioned aliases (`ls`/`ll`, etc.) now target GPT-6.
  Their previous GPT-5.6 agents remain available with `1` suffixes
  (`ls1`/`ll1`, etc., including `us1`/`ul1` for `ultra`).

## [0.9.0] - 2026-09-22

### Changed

- **Per-model slash-commands (`/oh`, `/fh`, ...) are back in the default
  install.** A bare `cah install`/`reinstall` writes `~/.claude/commands/`
  again, and `cah doctor` counts missing commands as unhealthy. They were
  opt-in in 0.8.0 only because Claude Code ignored their `model:`/`effort:`
  frontmatter on the interactive path
  ([anthropics/claude-code#81318](https://github.com/anthropics/claude-code/issues/81318));
  that is fixed in Claude Code v2.1.280. `--commands` / `--only commands`
  still select just the commands.
- **Opus 5.5 is the new top Opus.** `ol`/`om`/`oh`/`ox`/`oxx` now point at
  `claude-opus-5-5`; the N-back tiers shift one slot: `o1*` → `claude-opus-5`,
  `o2*` → `claude-opus-4-8`, `o3*` → `claude-opus-4-7`. Opus 4.6 drops out of
  the table. Command/agent counts are unchanged (44/44).

## [0.8.0] - 2026-09-10

### Added

- **`/ccheckpoint`**: identical to `/checkpoint`, plus a local `git commit` of
  the one checkpoint file it just wrote (skipped, not erred, when the target
  isn't inside a git repo). Never touches anything else that happens to be
  dirty or staged in the working tree.
- Added five optional Astra Codex agents: `la`, `ma`, `ha`, `xa`, and `xxa`,
  using `gpt-6-astra` with `low`, `medium`, `high`, `xhigh`, and `max`
  reasoning efforts.

### Changed

- Removed the 12 legacy GPT Codex agents (`l55`/`m55`/`h55`/`x55`,
  `l54`/`m54`/`h54`/`x54`, and `l54m`/`m54m`/`h54m`/`x54m`). The optional
  Codex registry now contains 23 agents: six each for Terra, Luna, and Sol,
  plus five for Astra. Install/reinstall prunes their sentinel-owned orphan
  TOML files while preserving foreign files.
- **BREAKING: per-model slash-commands (`/oh`, `/fh`, ...) are now opt-in.**
  A bare `cah install`/`cah reinstall` no longer writes `~/.claude/commands/`
  — install them explicitly with `--commands`, or `--only commands`. The
  per-model **sub-agents** (`@oh`, `@fh`, ...) are unaffected and still
  install by default: they're generated from the same `AllModelCommands`
  registry, but reached through a different Claude Code dispatch path.
  Reason: the slash-command path is the one hit by the interactive-TUI
  frontmatter regression below, so shipping it by default currently means
  shipping a control surface that silently doesn't do what it says. `commands`
  joins `codex-agents` as an opt-in class, sharing the
  same `--<flag>` / `--only <class>` mechanism (`lib/cli.js`'s
  `OPT_IN_FLAG_CLASSES`). Existing installs are unaffected by `cah install`
  alone — re-run with `--commands` (or `--only commands`) to keep them, or
  `cah uninstall --commands` to remove already-installed ones.

- Upgraded `actions/checkout` and `actions/setup-node` from v4 to v7 across
  CI and npm-publish workflows. Both actions now run on the Node 24 action
  runtime instead of the deprecated Node 20 runtime.

### Removed

- **Persistent `agent`/`agent-new` sub-agent tree moved to the standalone
  `agent-tree` package.** Existing users can migrate/install it with
  `npx agent-tree install` (or `node bin/agent-tree.js install` from its
  checkout); that installer accepts the former `<!-- cah-agent-tree:v1 -->`
  marker and rewrites the skills with its current ownership marker.

### Fixed

- **Hardened the shared `settings.json` lock and statusline-probe machinery
  against concurrent-access races**, closed across an extensive internal
  review of `lib/settings-lock.js`, `lib/probe.js`, `lib/lease-lock.js`, and
  `lib/fs-atomic*.js`: a stale probe operation could overwrite a live
  successor's backup and restore the wrong `statusLine` on
  `/checkpoint-watch` stop; the lock's reclaim/release rules could delete
  another process's still-live lock or data under PID reuse; a `settings.json`
  whose root was a JSON array (instead of an object) silently no-op'd
  `enableProbe()` while still reporting success and creating an orphaned
  backup; and several related fence/rollback races could strand the probe
  enabled with no backup, or destroy the last valid one. None of this is
  reachable through ordinary single-session use — it needs real concurrent
  writers racing the same `settings.json`.
- **Fixed several correctness bugs in the shared update-check cache** used by
  `cah-status`/`cah-stamp`: a future-dated or schema-less cache record could
  outrank a valid one by timestamp, a concurrent refresh could lose an update
  to a fresher writer, different projects sharing one machine could collide
  on the same cache namespace, and the bundled SemVer comparator mis-ordered
  or lost precision on some valid version strings.
- **`cah doctor` no longer reports agent/command/skill symlinks as a healthy
  install** when the real installer would not treat them that way — the
  health gate now agrees with the installer.
- Fixed a real cross-platform bug in the marker-capacity recovery path
  (`lib/marker-capacity-recovery.js`) that could abort a reconciliation pass
  on Linux while silently no-op'ing the same code path on Windows.
- Corrected stale documentation: `CONTRIBUTING.md` pointed at an outdated
  companion-bin path, and the README's one-shot `npx` examples used the bin
  alias instead of the package name.

### Notes

- **Known Claude Code regression affecting the per-model slash-commands.**
  Since Claude Code v2.1.220 the `model:`/`effort:` frontmatter override is
  silently ignored on the interactive TUI path (the turn runs on the
  session's current model/effort; the model still self-reports the
  requested one). Tracked upstream in
  [anthropics/claude-code#81318](https://github.com/anthropics/claude-code/issues/81318);
  it worked on v2.1.197 and is intermittent rather than total. This is what
  moved `commands` to opt-in above; nothing else in `cah` changed — the
  generated files are correct — but README documents the working
  alternatives: the per-model **sub-agents** (the `Agent`-tool dispatch path
  honors the frontmatter), `/model` for a session-wide switch,
  `CLAUDE_CODE_EFFORT_LEVEL` for effort, and the headless `claude -p` path
  for scripts. The `cah-stamp` line `/clock` installs shows the model that
  actually served each turn, which is the reliable way to tell whether an
  override fired.
- **Fable follows the Opus "releases behind top" naming.** `f*` commands
  and agents now point at `claude-fable-5-1` (the current top Fable); new
  `f1*` commands/agents (`f1l`, `f1m`, `f1h`, `f1x`, `f1xx`) pin the
  previous top, `claude-fable-5` — the same convention `o1*` uses for Opus.
  44 commands / 44 agents after replacing Haiku's misleading effort matrix
  with stable no-effort `/h` and `/h45` aliases; the Codex `hl` agent is
  unchanged.

- Claude agents now include their `effort:` value in frontmatter. Haiku files
  intentionally omit that field because Haiku has no Claude Code effort
  control.
- Reinstall validates scope, selection, custom template paths, and selected
  template trees before its uninstall phase. Sentinel-owned orphan commands
  and agents are swept during uninstall while foreign files remain untouched.
- Bare `cah uninstall` keeps the shared global companion bins. Remove them
  explicitly with `cah uninstall --only bins`; the command prints a warning
  because local settings in every scope may reference those bins.

## [0.7.2] - 2026-08-05

### Fixed

- Updated all optional Terra, Luna, and Sol Codex-agent definitions from the
  obsolete short model identifiers to `gpt-5.6-terra`, `gpt-5.6-luna`, and
  `gpt-5.6-sol`. Reinstalling `codex-agents` now writes model IDs accepted by
  current Codex clients.

## [0.7.1]

### Changed

- **`/resume` checkpoint-selection wording clarified.** The skill already picked the
  most recently modified checkpoint file when run with no argument, but the
  instruction text now spells out explicitly that "most recently modified"
  means filesystem `mtime`, never a timestamp parsed from the filename —
  named checkpoints (e.g. `pre-refactor.md`) carry no filename timestamp at
  all, so mtime is the only signal that works uniformly for both auto-named
  and named checkpoint files.

## [0.7.0]

### Added

- **Opus 5.** The top Opus slash-commands/agents (`ol/om/oh/ox/oxx`) now run
  `claude-opus-5` instead of `claude-opus-4-8`.
- **Doc generator (`scripts/gen-docs.js`).** The README model-commands table,
  the Codex-agents table, and every "N commands/agents" item count are now
  generated from `lib/manifest.js` instead of hand-maintained — the exact
  drift that caused README's item count to silently go stale (it said 38
  while the manifest actually held 43 entries). Marked regions:
  `<!--gen:table:KEY-->...<!--/gen:table:KEY-->` and
  `<!--gen:count:KEY-->N<!--/gen-->`.
  - `npm run gen:docs` rewrites README.md from the manifest.
  - `npm run gen:docs:check` exits 1 if README.md has drifted; wired into
    `npm test` via `test/gen-docs.test.js` so drift now fails CI instead of
    silently accumulating.

### Changed

- **Opus command/agent naming switched from a version suffix to "releases
  behind top" numbering.** `o47*` → `o2*`, `o4*` (4.6) → `o3*`, and the
  previous top (`claude-opus-4-8`, formerly bare `ol/om/oh/ox/oxx`) is now
  `o1*`. `o1*` always means "the Opus that was top before the current one" —
  when the next Opus generation ships, everything renumbers down one slot
  rather than gaining a new version-specific prefix. Sonnet and Haiku are
  unaffected and continue to encode the literal version (`s45*`, `h45*`).
  Total model commands/agents unchanged in count, just renumbered/repointed.
- Model display names no longer echo a redundant context-size annotation
  Claude Code sometimes sends (e.g. `Opus 4.8 (1M context)` → `Opus 4.8`) —
  the size is already visible in the adjacent usage bar `(Nk/1M)`.

## [0.6.2] - 2026-07-10

### Fixed

- Corrected the Sol Codex model identifier from `sun` to `sol` for `ls`, `ms`,
  `hs`, `xs`, `xxs`, and `us`.

## [0.6.1] - 2026-07-09

### Added

- Added six optional Codex custom agents for Terra and Luna: `xt`, `xxt`, `ut`,
  `xl`, `xxl`, and `ul`, using `xhigh`, `max`, and `ultra` reasoning efforts.
- Added six optional Sol agents: `ls`, `ms`, `hs`, `xs`, `xxs`, and `us`, using
  the full `low`/`medium`/`high`/`xhigh`/`max`/`ultra` effort range.
- Added the standard `low`/`medium`/`high` agents for Terra (`lt`, `mt`, `ht`)
  and Luna (`ll`, `ml`, `hl`).

## [0.6.0]

### Added

- **Optional Codex custom agents.** A new install class installs 12 TOML
  custom-agent files for Codex under `~/.codex/agents/`, covering
  `gpt-5.5`, `gpt-5.4`, and `gpt-5.4-mini` across four reasoning-effort
  levels (`low`/`medium`/`high`/`xhigh`). Codex agents are **opt-in** and
  never installed by the default `cah install`.
  - Activated via the `--codex-agents` flag, or selected as a class with
    `--only codex-agents` (combinable, e.g. `--only skills,codex-agents`).
  - New registry `AllCodexAgents` in `lib/manifest.js`, new module
    `lib/codex-agents.js` (`writeCodexAgents`/`removeCodexAgents`), new
    sentinel `# cah-codex-agent:v1`, and new scope resolver
    `resolveCodexAgentsDir()` → `~/.codex/agents/`.
  - Generated names: `l55 m55 h55 x55` · `l54 m54 h54 x54` ·
    `l54m m54m h54m x54m`.
  - Orphan pruning on install removes stale Codex TOML files whose names
    are no longer in the manifest (same pattern as commands/agents).
  - `cah list` and `cah doctor` report Codex agents; `cah doctor` excludes
    them from its health totals when none are installed (so it doesn't
    report 12 phantom "missing" files for a user who never opted in).

### Changed

- **`o46*` → `o4*` — Opus 4.6 command/agent names shortened.** The five
  Opus 4.6 entries are renamed: `o46l o46m o46h o46x o46xx` →
  `o4l o4m o4h o4x o4xx`. The underlying `model` id
  (`claude-opus-4-6`) and display strings are unchanged.
  - **Breaking for existing installs:** the `/o46l` … `/o46xx`
    slash-commands and the `ao46*` sub-agents move to their new names.
  - Running `cah install` (or `cah reinstall`) automatically prunes the
    five orphaned `o46*.md` / `ao46*.md` files and writes the new `o4*`
    ones — no manual cleanup needed.

## [0.5.3]

### Added

- **New-version check for `/clock`.** `cah-status` and `cah-stamp` now check
  whether a newer `cc-arch-hands` is published on npm, via a TTL-cached
  (24h) registry read shared between the two bins — the actual network
  call (`curl`, 1.5s timeout, fully fail-silent offline/no-curl) happens at
  most once a day, not on every render.
  - `cah-status` appends `· 🔵 vX.Y.Z` to the statusLine when a newer
    version is available.
  - `cah-stamp` emits a one-shot per-session notice in the chat, appended
    to the Stop-event stamp only (never on `PostToolUse`, which fires per
    tool call), with copy-pasteable update commands for both global and
    local installs:
    `npm install -g cc-arch-hands@latest && npx cah reinstall` /
    `npm install cc-arch-hands@latest && npx cah reinstall --local`.
  - New shared module `lib/update-check.js`, added to the `bins` install
    class's copied files (`~/.claude/cah-bin/lib/update-check.js`).

## [0.5.2]

### Changed

- **Model-command note shortened, and no longer explains itself as an
  Agent-tool disclaimer only implicitly.** Every model slash-command
  (`/ox`, `/sl`, etc.) now carries a short, static note before
  `$ARGUMENTS` clarifying that the command just switches the current
  turn's model/effort and is **not** a request to launch the `Agent`
  tool with a matching `subagent_type` — Claude Code registers a
  same-named sub-agent for every model command, and without this note
  the assistant could mistake `/ox <task>` for a delegation request.
  The note was later trimmed to drop the model/effort values it
  already duplicated from the command's frontmatter (`model:`/`effort:`),
  leaving just: `(Switches this turn's model/effort — not a request to
  launch an Agent.)`.

## [0.5.1]

### Changed

- **`cah-stamp` no longer renders an effort suffix in the chat audit trail.**
  Claude Code only exposes `effort.level` in the statusLine envelope, never
  in the transcript or the Stop/PostToolUse hook payload — the chat stamp
  could only ever echo the value `cah-status` last cached, which can lag one
  turn behind a model/effort switch (e.g. right after `/oxx`). The
  statusLine itself is unaffected and keeps rendering effort live and
  accurately on every render.

## [0.5.0]

### Changed

- **Sonnet (top) is now `claude-sonnet-5`.** `/sl /sm /sh /sx /sxx` (and the
  matching `Agent` selectors `sl/sm/sh/sx/sxx`) now point at the new
  `claude-sonnet-5` model on its full five-level effort scale (low → max,
  including `xhigh` for the first time on Sonnet) and a **1M** context
  window — display strings updated from `Sonnet (top, 200k)` to
  `Sonnet (top, 1M)`, and `modelLimit()` in `lib/transcript-stats.js` now
  special-cases `claude-sonnet-5` to report 1M tokens (affects the `/clock`
  statusLine and chat audit stamp percentage).
- **Sonnet 4.6 renamed `s46* → s4*` and gains `max`.** The old duplicate
  `/s46l /s46m /s46h` block (3 entries, no `max`) is replaced by
  `/s4l /s4m /s4h /s4xx` (4 entries). Total model commands/agents goes from
  36 → 38: +1 for Sonnet (top)'s new `xhigh` slot, +1 for Sonnet 4.6's new
  `max` slot.
- Running `cah reinstall` (or `cah install` after a prior install) cleans up
  all old `s46*`/old-mapping `sl/sm/sh/sxx` sentinel-owned files automatically
  — removal is sentinel-based, not name-list-based, so no manual cleanup is
  needed when upgrading.

## [0.4.6]

### Added

- **Sonnet (top) max — `/sxx`.** `claude-sonnet-4-6` at the `max` effort level
  is now available as a slash-command, sub-agent, and `Agent` selector
  (`/sxx`, `sxx`). Sonnet's effort scale jumps straight from `high` to `max`
  in Claude Code (no `xhigh`), so only one new entry is added — total goes
  from 35 → 36 model commands.
- **Effort code rendered next to the model name** in both the statusLine and
  the chat audit stamp:
  `Opus 4.7 [h] · 24% (240k/1M) · 5h 12% · wk 95%`. The bracketed code matches
  the slash-command suffix convention — `[l]` low, `[m]` medium, `[h]` high,
  `[x]` xhigh, `[xx]` max. Models without effort support (Haiku) render the
  bare name with no brackets.
- **Per-message dedup for `cah-stamp`.** Every assistant entry of the same
  turn shares an API `requestId`; the stamp records it and skips emission
  when the same turn would otherwise produce a second stamp (e.g. a long turn
  with many `PostToolUse` hooks crossing the throttle window). One stamp per
  assistant message, guaranteed.

### Changed

- **`CAH_STAMP_MIN_INTERVAL_MS` default lowered to 10 s** (was 60 s). The
  per-message dedup above is now the primary spam guard; the time-throttle
  is a safety net for odd hook bursts and a short value is fine.
- `readTranscriptStats` now also returns `requestId` (a third field alongside
  `usedTokens` and `modelId`). The on-disk `rate-limits.json` cache layout
  gains `effort` (string|null); old cache files without it read as
  `effort: null` and degrade gracefully.

## [0.4.5]

Hardening release addressing a third-party Node.js code review. No new
features; the focus is preventing data loss, fixing CLI contract gaps, and
improving cross-platform robustness.

### Fixed

- **Skill install/uninstall no longer destroys user files.** Previously a
  whole skill directory was deleted based only on the `SKILL.md` sentinel, so
  any file you dropped into a managed skill dir — or a `cp -r` copy of an
  installed skill carrying the sentinel — was silently wiped on the next
  `install`/`reinstall`/`uninstall`. Ownership is now decided per file: only
  files cah owns are overwritten/removed, and anything extra is preserved and
  reported (`preserved N (user data)` / `kept: <path>`).
- **Atomic writes for sentinel-bearing files.** Model command/agent `.md`
  files and skill manifests are written via a temp file + rename, so an
  interrupted or failed write can no longer strand a file in the unrecoverable
  `foreign` state (the sentinel sits at the end of the body).
- **`cah reinstall --templates DIR` no longer aborts.** The flag is documented
  but every invocation failed in the uninstall phase with
  `Unknown option '--templates'`; it now passes through cleanly.
- **`cah probe statusline` survives a UTF-8 BOM / preserves formatting.**
  A BOM-prefixed `settings.json` (some editors add one) no longer makes
  `probe stop` throw and strand the probe; existing indentation is preserved
  instead of being forced to 2-space; parse failures now print recovery
  guidance.
- **Probe command is cross-platform.** The `statusLine` command path is
  normalized to forward slashes (works under POSIX-like shells on Windows and
  across synced dotfiles) and embedded double-quotes are escaped.
- **Companion bins are installed executable** (`0o755`) and the sentinel is
  injected without producing mixed line endings when source files are checked
  out with CRLF. Added `.gitattributes` to keep `bin/`+`lib/` LF-only.
- **`cah-checkpoint-hint` cleans up after itself.** Stale one-shot marker
  files in `~/.claude/` (one per session) are pruned after 7 days; the bin is
  now strictly fail-silent (no stray stderr) and its displayed percentage is
  derived from the threshold constant.
- **Transcript stats read only the tail** of large transcripts instead of the
  whole file on every Stop/PostToolUse hook, and skip `type:"user"` entries
  entirely so a tool result echoing an upstream `usage`/`model` can't be
  mistaken for session context or mispaired with assistant usage. Guarded a
  `limit == 0` division that produced `Infinity%`.

### Changed

- **`cah doctor` now exits non-zero when unhealthy** — `2` if conflicting
  `foreign` files block a clean install, `1` if expected files are `missing`,
  `0` only when fully healthy. This makes `doctor` usable as a CI/script health
  gate (e.g. `cah doctor || cah install`). **Note:** scripts that relied on
  `doctor` always exiting `0` — including a fresh check before any install,
  which now returns `1` — must be updated.
- **`cah probe statusline <action>` rejects unknown trailing flags** (exit `2`),
  matching the strict-flag contract of every other subcommand. A typo like
  `--globl` now fails loudly instead of silently succeeding.
- **Install/uninstall now warn** when `--local`/`--cwd` is combined with the
  `bins` class, since bins always target the global `~/.claude/cah-bin/`.
- Top-level exception boundary in `bin/cah.js` turns an unexpected internal
  throw into a clean `cah: unexpected error: …` + exit 1 instead of a raw
  stack trace, and guards against a non-numeric exit code.

## [0.4.4]

### Added

- **statusLine now refreshes on a 60-second timer** (`refreshInterval: 60000`)
  in addition to turn boundaries. Keeps the bar visibly live during long, quiet
  stretches (no more frozen `5h N% (→HH:MM)` countdown). 60s sits safely above
  the Windows Node cold-start cost (1–3s) — no more harness-cancels-in-flight
  races that plagued the old sub-second tickers.
- **Env override `CAH_STATUSLINE_REFRESH_MS`** for users who want a different
  cadence (e.g. `3000` on Linux/macOS where cold-start is sub-second, or
  `300000` on a heavily-loaded machine).
- **Migration on re-install.** Re-running `/clock` on a pre-0.4.4 install
  rewrites the existing sentinel'd `statusLine` entry to include
  `refreshInterval`, reporting `statusLine: migrated`. Foreign entries are
  left untouched as always.

## [0.4.3]

### Changed

- **Chat-stamp throttle default raised from 10s to 60s.** PostToolUse + Stop
  hooks no longer produce a stamp on every tool call — at most one per
  minute. Override with `CAH_STAMP_MIN_INTERVAL_MS` (set to `10000` for
  the previous behaviour, or `300000` for a five-minute cadence).
- **Chat-stamp timestamp is now `HH:MM:SS`** (was `HH:MM`). The extra
  precision makes throttle/cadence bugs diagnosable from the chat
  scrollback alone — the original report of this fix was impossible to
  triage without per-second resolution.

### Added

- New `currentHhMmSs()` helper alongside `currentHhMm()` in
  `lib/transcript-stats.js`.

## [0.4.2]

### Added

- **Targeted install by skill name.** `--only` now accepts individual skill
  names from the embedded registry alongside install classes, e.g.
  `cah install --only clock`, `cah install --only clock,checkpoint-watch`,
  or any mix like `cah install --only commands,clock,bins`. The same
  selector is honoured by `install`, `reinstall`, and `uninstall`.
- **Auto-dependencies with notice.** When a skill is installed by name and
  it requires companion bins (currently `clock` and `checkpoint-watch`),
  the `bins` class is added automatically and the action is reported as
  `notice: auto-added 'bins' (required by: clock)`. `uninstall` is
  explicit-only and never auto-pulls.
- `cah` help (and `cah --help`) now lists every embedded skill name.

### Changed

- `parseOnly` returns `{classes, skills}` instead of a flat string array
  (internal API; the `--only` user-facing syntax is a strict superset of
  the previous one and stays backward-compatible).

## [0.4.1]

### Added

- **statusLine: 5-hour and weekly quota (Pro/Max).** `cah-status` reads
  `rate_limits.{five_hour,seven_day}.{used_percentage,resets_at}` from the
  statusLine envelope and persists them to `~/.claude/cah-bin/cache/rate-limits.json`
  so `cah-stamp` (which receives a different envelope) can include them in the
  chat audit trail.
- **Progress bars in statusLine** for context, 5h, and weekly windows.
  Limit bars use square brackets and precise 8-level subblocks `[████▍░░░░░]`;
  time-elapsed bars use round brackets and medium-shade fill `(▓▓▓▒░░░░░░)`
  so the two axes are visually distinct.
- **`cah probe statusline start|stop|status`** — installer-driven diagnostic
  for the statusLine envelope. Atomically swaps `settings.statusLine` to a
  capturing bin (`cah-status-probe`), backs up the original, dumps each tick
  as JSONL, and restores the original on `stop` while printing the parsed
  envelope. Cross-platform, no manual `settings.json` edits.
- **Throttle for chat-stamp**: `cah-stamp` skips if it already emitted within
  `CAH_STAMP_MIN_INTERVAL_MS` (default 60s, was 10s in 0.4.1). Lets the stamp safely run on
  both `Stop` and `PostToolUse` hooks without spamming the scrollback.

### Changed

- **`/clock` installs chat-stamp on BOTH `Stop` AND `PostToolUse`** so the
  audit line ticks while a long turn is still running, not only at end of
  turn.
- Percentages formatted to two decimals with trailing zeros trimmed
  (`12.34%`, `50%`, `66.4%`) — previously rounded to whole percents.
- Reset times for 5h and weekly windows shown as `DD.MM HH:MM` (was
  `HH:MM` / `wd HH:MM`) — explicit date even when reset is on another day.
- Chat-stamp output stays **bar-free** (compact text); progress bars live
  only in the statusLine.

## [0.4.0]

### Added

- **`bins` install class.** `cah install` now copies the three companion bins
  (`cah-status`, `cah-stamp`, `cah-checkpoint-hint`) **and** their lone shared
  dependency `lib/transcript-stats.js` into the global `~/.claude/cah-bin/`,
  mirroring the package's `bin/` + `lib/` layout so the bins' relative import
  resolves unchanged. Drive it alone with `cah install --only bins`.
- New `// cah-bin:v1` sentinel on every copied bin file (rides the line after
  the shebang) — install does a sentinel-gated wipe-and-prune of orphans;
  foreign files are never touched.
- `Scope.resolveBinDir()` — always resolves to the global `~/.claude/cah-bin/`,
  ignoring `--local`/`--cwd`. There is one stable copy of the bins.
- `lib/binstall.js` (`writeBins` / `removeBins` / `BinFiles`) and matching test
  coverage (`test/binstall.test.js`, plus CLI-level integration tests in
  `test/cli.test.js`).

### Changed

- **`/clock` and `/checkpoint-watch` now reference the bins by absolute path**
  (`node "<HOME>/.claude/cah-bin/bin/<name>.js"`) in `settings.json` instead of
  a bare PATH name. This decouples them from where the `cc-arch-hands` npm
  package lives — moving, relinking (`npm link`), or uninstalling the package no
  longer breaks the statusLine or the Stop hooks.
- Both skills migrate a pre-0.4.0 bare-name `command` (e.g. `cah-status`) to the
  new absolute path automatically on re-run, preserving the ownership sentinel.
- `list` / `doctor` now enumerate the bin files alongside commands, agents, and
  skills (`kind: "bin"`).

### Notes

- The npm package still declares the companion bins in `package.json` `bin` for
  backward compatibility, but the skills no longer depend on PATH resolution.

## [0.3.x]

- `/clock` chat audit-trail, shared `transcript-stats`, cache-aware token sum.
- `/checkpoint-watch` Stop hook, `/babysit` / `/babygoal` task-list machinery,
  expanded skill surface.
