# cc-arch-hands (`cah`)

Installer for the artifacts that turn Claude Code into an architect's
workshop: per-model slash-commands, per-model delegated sub-agents, and
skills. Requires Node.js >=24 and has zero runtime dependencies — only
Node.js built-ins.

```
npx cc-arch-hands install        # that's it — installs commands, agents & skills into ~/.claude/
```

> Other ways to run: [npm global install](#quick-start), [from source](#from-source). Full command reference in [Use](#use).

## What it installs

Three kinds of Claude Code artifacts under `~/.claude/` (commands, agents,
skills), all generated from a single model registry so they stay in
lockstep — plus the six companion runtime bins that skills use as hooks,
statusLine commands, or diagnostics, copied into `~/.claude/cah-bin/` at
install time.

The artifacts:
- **per-model slash-commands** (<!--gen:count:model-commands-->77<!--/gen-->) under `~/.claude/commands/`,
- **per-model sub-agents** (<!--gen:count:model-commands-->77<!--/gen-->) under `~/.claude/agents/`,
  — by default only those of the newest Fable, Opus, Sonnet and Haiku (20 of
  each); the older generations come with [`--old-models`](#older-model-generations),
- **skills** (17) under `~/.claude/skills/`,
- **companion bins** under `~/.claude/cah-bin/` (since 0.4.0).

Optional artifacts are installed only when requested:
- **Codex custom agents** (<!--gen:count:codex-agents-->65<!--/gen-->) under `~/.codex/agents/`, via `--codex-agents`.
- **Codex skills** (<!--gen:count:codex-skills-->4<!--/gen-->) under `~/.codex/skills/`, via `--codex-skills`.
- **OMP agents** and the agent-tag rule in global `APPEND_SYSTEM.md`, via `--omp-agents`. OMP uses Markdown definitions, not Codex TOML.

### ccgp support

`cah` explicitly supports [ccgp (cc-go-proxy)](https://github.com/PHPCraftdream/cc-go-proxy), the launcher that runs
Claude Code through other providers (Codex, z.ai, …) and as separate Claude Code profiles, each with its own
`CLAUDE_CONFIG_DIR`:

- **Installs go straight into every ccgp profile folder.** A global `cah install`, `reinstall` or `uninstall` repeats
  its commands, agents and skills phases in each ccgp profile folder it finds, so a running profile sees the change
  at once, without a restart (ccgp itself copies from `~/.claude/` only when a profile starts). Profiles are the
  folders `<ccgp home>/claude/<name>` that hold ccgp's copy manifest (`.ccgp-mirror.ktav`), for each ccgp home in
  use: `CCGP_HOME`, a `.ccgp` folder in the current directory, and the default `<user config dir>/cc-go-proxy`
  (`%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `$XDG_CONFIG_HOME` or `~/.config` on Linux).
  Ownership rules are the same as in `~/.claude/`: foreign files are never touched. ccgp's own copy at the next
  start stays compatible: it re-copies the same files and prunes only what it copied. The companion bins stay in
  the one shared `~/.claude/cah-bin/`, which profiles call by absolute path, and `/clock`, `/rewake` and
  `/nobg` (`cah clock on`, `cah rewake on`, `cah nobg on`) write every profile's `settings.json` at once. Project-local installs
  (`--local`, `--cwd`) do not touch ccgp profiles. A global `cah doctor` checks every profile too. A
  `CLAUDE_CONFIG_DIR` under your home dir that is neither `~/.claude` nor a ccgp profile is covered the same way.
- **The context gauge follows ccgp's model mapping.** In a ccgp session the statusLine and chat stamps show the
  backend model an alias is routed to (see *Optional ccgp model labels* below), and the gauge uses the per-profile
  context window ccgp passes as `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (e.g. `90.13% (831k/922k)`).
- **Sessions of different profiles stay apart.** The measured-context cache is keyed by session and transcript, so
  a ccgp copy of a resumed session never overwrites the original session's gauge.

> **Since 0.4.0:** `cah install` copies the companion bins into
> `~/.claude/cah-bin/` and `settings.json` references them by absolute path
> (`node "<HOME>/.claude/cah-bin/bin/cah-status.js"`) rather than a bare PATH
> name. This means `/clock` keeps working even if the
> `cc-arch-hands` npm package is moved, relinked, or uninstalled. Re-running
> `/clock` migrates a pre-0.4.0 bare-name command to
> the new absolute path automatically.

The installed companion tree also contains a managed `package.json` with
`"type": "module"`. This explicit ESM boundary keeps the copied `.js` files
working on the package's supported Node >=24 runtime. A pre-existing foreign
`~/.claude/cah-bin/package.json` is preserved and reported as foreign.
Updates publish that package boundary first, then `sentinel.js`,
`fs-atomic-identity.js`, `lease-clock.js`, `fs-atomic-publication.js`, `stale-temps.js`,
`fs-atomic.js`, `fsutil.js`, `lease-lock.js`, `marker-capacity-ops.js`,
`marker-capacity-stage.js`, `marker-capacity-recovery.js`, `marker-state.js`,
`rate-limits-cache.js`, `transcript-stats.js`, `update-check.js`, and `proxy-model.js`,
and only then replace executable leaves. This dependency-first closure keeps a new
executable from becoming visible before its complete sibling dependency chain.

The companion runtime bins:
- **`cah-checkpoint-hint`** — Stop hook bin of the pre-mod `/checkpoint-watch` (one `[hint] Context at 90%…` per session). Still shipped for projects that keep the old hook; `cah checkpoint-watch on|off` removes that hook.
- **`cah-status`** — statusLine command invoked by `/clock`. Renders `<model> [effort] · X.XX% (Nk/Mk)` with a usage bar and, for Pro/Max accounts, the 5-hour and weekly quota use with reset info (`5h N% →48m · wk N% →sat 27.06 16:19`). The bracketed effort code matches the slash-command suffix convention — `[l]/[m]/[h]/[x]/[xx]` for low/medium/high/xhigh/max; omitted for models without effort support (Haiku). Refreshes every 60 s (`refreshInterval: 60`, in seconds) and on every turn boundary.
- **`cah-stamp`** — Stop hook bin invoked by `/clock` on both `Stop` AND `PostToolUse`. Emits an `HH:MM:SS · model · X.XX% · 5h N% · wk N%` line as a `systemMessage` (no effort suffix or bars; compact text). Two safeguards prevent scrollback spam: **per-message dedup** (every assistant entry of the same turn shares an API `requestId` — if we already stamped this turn, the next hook of the same turn is suppressed) and a **session-scoped time-throttle safety net** (default 10 s, configurable via `CAH_STAMP_MIN_INTERVAL_MS`). A newer-version notice is Stop-only, even when PostToolUse already deduped the turn.
- **`cah-rewake`** — `StopFailure` + `Stop` hook bin wired by `/rewake` (`cah rewake on`). Wakes a session whose turn an API error cut off; see [Wake after a dropped connection](#wake-after-a-dropped-connection-rewake).
- **`cah-nobg`** — `PreToolUse` hook bin for the Bash tool wired by `/nobg` (`cah nobg on`). Denies a command that detaches a job; see [No detached shell jobs](#no-detached-shell-jobs-nobg).
- **`cah-status-probe`** — diagnostic statusLine bin armed by `cah probe statusline start`. Captures the raw stdin envelope to a JSONL log so you can inspect exactly which fields Claude Code delivers on your account (added in 0.4.1).

**`/clock` quotas.** The statusLine shows quota use and the reset time: `wk 67% →sat 27.06 16:19`; the reset time is local. If `five_hour` is briefly absent in a Claude session, the bar reuses the last measurement of the same session for up to 5 minutes and only while its reset is still ahead; Codex models and other sessions never inherit someone else's 5h meter. Old and expired measurements are not shown. Reset times use English letters and weekday names by default (`→1h 23m`, `→sat`); set `CAH_LOCALE` to a BCP 47 tag (`ru-RU`, `de-DE`, `fr-FR`, …) in the environment Claude Code runs in, for example in the `env` block of `settings.json`, for another language (the weekday name follows it; the letters stay `h`/`m` outside Russian). An unknown tag falls back to English; the earlier name `CAH_WEEKDAY_LOCALE` is still read.

Context and quotas use standard Claude Code statusLine/transcript data, not proxy configuration or credentials files. Missing quota fields are not treated as zero, and context support does not imply subscription quota support.

**Optional ccgp model labels.** Sessions launched through `ccgp` or `ccgpy` can show the configured backend model instead of Claude Code's request alias. Both the statusLine and Stop/PostToolUse chat-stamps use the local proxy's authenticated `/call/<token>/model?requested=<alias>` endpoint, which uses ccgp's own routing resolver. They share the same metadata cache. Only the display label changes; context identity, model checks and quota rules still use the original envelope/transcript model. Stamp deduplication and throttling are unchanged, suppressed stamps do not request metadata, and stamps still omit effort. This is the configured route, not proof of the model ultimately selected by an upstream provider. An answer is cached for 60 seconds by authenticated endpoint and requested model; hot routing edits may therefore take up to 60 seconds to appear, and a refusal by the proxy itself (404, a redirect, a broken or mismatching body) drops the label for as long. A failure that may pass (no answer within the 1 second deadline, a dropped connection, a 5xx, 408 or 429) does not: the last good label of that model stays for up to 24 hours and the proxy is asked again after 5 seconds, so a busy or restarting ccgp, or a model switch, does not bring back the original name. A model with no good label yet shows the original name until the first answer. Local metadata requests have a 4 KiB response cap and never follow redirects. The cache (`proxy-label-<n>.json`, 64 files of up to 8 entries) contains only labels, times, an outcome with a short `reason` for a failed lookup (`timeout`, `network`, `status-404`, `mismatch`, …) and an endpoint hash, never its token or URL. Outside an explicit ccgp launcher environment, no request or cache access occurs. Missing ccgp executables, older proxy versions and invalid metadata leave the original label intact; a stopped or unreachable server keeps the last good label of the model (up to 24 hours), else the original one. No CLI dependency, proxy config parser, or API key is added. Remote proxy URLs are not queried for labels.

The context comes from `total_input_tokens`, falling back to the sum of the input/cache components of `current_usage`. When a zero placeholder arrives during a stream, the bar may keep the last positive measurement of the same model from the standard `transcript_path`, with no extra labels. It is the last measurement, not an estimate of a request not counted yet. The bounded reverse scan never crosses a `compact_boundary`; with `current_usage: null` (start/compaction) no fallback is used. With no suitable measurement the context block is hidden for the moment; the model name and any quotas stay. The display limit is the smaller of Claude Code's window and a valid `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (an integer number of tokens from 100000 to 1000000). For example, with `context_window_size: 1000000`, the variable at `922000` and an input of 831000 the bar shows `90.13% (831k/922k)`. Without the variable or with an invalid value the regular window is used; a smaller model window is never enlarged. The same calculation applies to the chat stamp and the 90% checkpoint hint. This is how full the effective window is, not the exact percentage left before compaction: the reply reserve and `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` can move the compaction point. The session cache keeps Claude Code's original window, not the reduced display limit.

The checkpoint, status, and stamp bins share `lib/transcript-stats.js` for transcript
parsing — including the **cache-aware** token sum (`input_tokens +
cache_creation_input_tokens + cache_read_input_tokens`) that matches
Claude Code's own `used_percentage` formula. Without this, raw
`input_tokens` after the first turn is ~1 token (everything else is
served from the prompt cache) and a naive percentage would always read 0%.

### 1. Per-model slash-commands (<!--gen:count:model-commands-->77<!--/gen-->)

Part of the default install. To manage only the commands, use `--commands`,
or select them as a class via `--only commands` (also combinable, e.g.
`--only skills,commands`):

```bash
npx cc-arch-hands install --commands
npx cc-arch-hands reinstall --commands
npx cc-arch-hands uninstall --commands
```

#### Older model generations

**Only the newest model of each family is installed** (`/f*`, `/o*`, `/s*`,
`/h*`). The older generations (`/f1*`, `/o1*`, `/s1*`, `/h1*` and further
back) are added by `--old-models`, for commands and agents alike:

```bash
npx cc-arch-hands install --old-models   # newest and older models
npx cc-arch-hands replace-old off        # keep installed older ones on later installs
npx cc-arch-hands replace-old on         # default: a plain install removes them
npx cc-arch-hands replace-old status
```

The setting is `replaceOldModels` in `~/.claude/cah.json` (per user, for
every scope; other keys of the file are kept).

| Setting | plain `install` / `reinstall` | with `--old-models` |
|---|---|---|
| `on` (default) | newest only; removes older ones `cah` wrote | adds the older ones until the next plain install |
| `off` | newest, plus older ones where some are already installed | adds the older ones, and later installs keep them |

It is decided per directory (commands and agents apart, each ccgp profile by
itself). Files that are not `cah`'s own are never touched, `uninstall` removes
every generation under either setting, and `cah doctor` counts an older model
as missing only where some older ones are installed.

**Upgrading from 0.20 or earlier:** run `cah replace-old off` before the first
`cah install` if you use the older commands. Their names have also shifted:
`/o1*` is now Opus 5.5 (it was Opus 5), `/s1*` Sonnet 5.5 (it was Sonnet 5).

A short slash-command for every supported `{model, effort}` pair. The
command name encodes model letter + version + effort suffix:

```
/oh   run this turn on Opus (top) at high effort
/o2x  run this turn on Opus 5 (2 releases behind top) at xhigh effort
/sm   Sonnet (top), medium effort
/fxx  Fable 5.2, max effort
/hm   Haiku 5.5 (top), medium effort
/h1x  Haiku 4.5 (1 release behind top), xhigh
```

Haiku follows the same numbering: `/hl` … `/hxx` are Haiku 5.5, which needs
Claude Code v2.1.293 or later, and `/h1l` … `/h1xx` are Haiku 4.5. Claude Code
applies no effort to Haiku 4.5, so the five `/h1*` commands all run it the
same way. The former `/h` and `/h45` aliases are gone (`/hm` and `/h1m`
replace them); reinstalling removes the old files.

Suffixes: `l` low · `m` medium · `h` high · `x` xhigh · `xx` max.
Whatever you type after the command becomes the prompt for that turn.

> **Note.** Claude Code v2.1.220–v2.1.27x silently ignored these commands'
> `model:`/`effort:` frontmatter on the interactive path
> ([anthropics/claude-code#81318](https://github.com/anthropics/claude-code/issues/81318)).
> Fixed in v2.1.280 — update Claude Code if a command runs on the session's
> model instead of the requested one. The `cah-stamp` line `/clock` installs
> shows the model that actually served each turn.

### 2. Per-model sub-agents (<!--gen:count:model-commands-->77<!--/gen-->)

The same supported effort matrix as the commands — but as **delegated sub-agents** instead of inline commands. Use them to hand a self-contained task to a fresh
context window on a chosen model/effort; the agent runs autonomously and
returns only the result. Each agent body carries two hardcoded safety
clauses: a **git-safety** rule (no mutating git commands in a shared
worktree) and a **test-scope** rule (run only scoped tests, not the whole
suite).

**v0.2.0 dropped the `a` prefix on agent names.** Old `aoh`, `ao2x`,
`afxx` are now plain `oh`, `o2x`, `fxx` — the same string as the command
and the model selector. Slash commands and the `Agent` tool use separate
lookup tables, so there is no namespace collision. Upgrade is automatic:
`cah install` 0.2.0 deletes the old `a*.md` files (sentinel-gated) and
writes the new ones; `cah uninstall` cleans both layouts.

### Naming matrix

Command name = **model letter** (+ version) + **effort suffix**. The
agent name is the same string (no prefix). Effort suffixes:
`l` low · `m` medium · `h` high · `x` xhigh · `xx` max.

Rows are sorted by tier (strongest first). Bold rows are **top** shortcuts
that always point at the freshest version of each family — use them when
you don't care about pinning an exact version.

**Opus, Fable, and Sonnet use "releases behind top" numbering, not a
version number.** `o1*` is whichever Opus was top before the current one,
`o2*` the one before that, and so on — so `o1x` today means Opus 5.5, but
after the next Opus release `o1x` will mean today's `ox` (the model, not
the number, shifts). Fable, Sonnet and Haiku follow the same convention:
`f1*` is whichever Fable was top before the current one, `s1*` whichever
Sonnet was, `h1*` whichever Haiku was.

**Slash-commands**

<!--gen:table:model-commands (run `npm run gen:docs` after editing lib/manifest.js) -->
| Model | model id | low | medium | high | xhigh | max |
|---|---|---|---|---|---|---|
| **Fable** (top, 1M) | `claude-fable-5-2` | `/fl` | `/fm` | `/fh` | `/fx` | `/fxx` |
| Fable 5.1 (1M) | `claude-fable-5-1` | `/f1l` | `/f1m` | `/f1h` | `/f1x` | `/f1xx` |
| Fable 5 (1M) | `claude-fable-5` | `/f2l` | `/f2m` | `/f2h` | `/f2x` | `/f2xx` |
| **Opus** (top, 1M) | `claude-opus-5-6` | `/ol` | `/om` | `/oh` | `/ox` | `/oxx` |
| Opus 5.5 (1M) | `claude-opus-5-5` | `/o1l` | `/o1m` | `/o1h` | `/o1x` | `/o1xx` |
| Opus 5 (1M) | `claude-opus-5` | `/o2l` | `/o2m` | `/o2h` | `/o2x` | `/o2xx` |
| Opus 4.8 (1M) | `claude-opus-4-8` | `/o3l` | `/o3m` | `/o3h` | `/o3x` | `/o3xx` |
| Opus 4.7 (1M) | `claude-opus-4-7` | `/o4l` | `/o4m` | `/o4h` | `/o4x` | `/o4xx` |
| Opus 4.6 (1M) | `claude-opus-4-6` | `/o5l` | `/o5m` | `/o5h` | `/o5x` | `/o5xx` |
| **Sonnet** (top, 1M) | `claude-sonnet-5-6` | `/sl` | `/sm` | `/sh` | `/sx` | `/sxx` |
| Sonnet 5.5 (1M) | `claude-sonnet-5-5` | `/s1l` | `/s1m` | `/s1h` | `/s1x` | `/s1xx` |
| Sonnet 5 (1M) | `claude-sonnet-5` | `/s2l` | `/s2m` | `/s2h` | `/s2x` | `/s2xx` |
| Sonnet 4.6 (200k) | `claude-sonnet-4-6` | `/s3l` | `/s3m` | `/s3h` | — | `/s3xx` |
| Sonnet 4.5 (200k) | `claude-sonnet-4-5` | `/s4l` | `/s4m` | `/s4h` | — | — |
| **Haiku** (top, 1M) | `claude-haiku-5-5` | `/hl` | `/hm` | `/hh` | `/hx` | `/hxx` |
| Haiku 4.5 (200k) | `claude-haiku-4-5` | `/h1l` | `/h1m` | `/h1h` | `/h1x` | `/h1xx` |
<!--/gen:table:model-commands-->

**Sub-agents** share the same names as the commands above. `/oh` is the
slash-command body; `oh` (no prefix) is the agent invoked by the `Agent`
tool with `subagent_type: "oh"`. The two live in separate lookup tables
inside Claude Code, so identical names do not collide.

<!--gen:count:model-commands-->77<!--/gen--> commands, <!--gen:count:model-commands-->77<!--/gen--> agents — one line per row-cell in
[`lib/manifest.js`](lib/manifest.js).

### 3. Optional Codex custom agents (<!--gen:count:codex-agents-->65<!--/gen-->)

Codex agents are not part of the default install. Install them explicitly with `--codex-agents`, or select them as a class via `--only codex-agents` (also combinable, e.g. `--only skills,codex-agents`):

```bash
npx cc-arch-hands install --codex-agents
npx cc-arch-hands reinstall --codex-agents
npx cc-arch-hands uninstall --codex-agents
```

Generated agent names use an effort prefix plus a model suffix. Current Sol 6.2 (`s`, model ID `gpt-6.2-sol`) uses `l/m/h/x/xx/u` for `low/medium/high/xhigh/max/ultra`. Older Sol releases shift back one slot each: Sol 6.1 uses suffix `1` (`ls1`, etc.), Sol 6 suffix `2` and Sol 5.6 suffix `3`, all with six levels. Luna (`l`, model ID `gpt-6-luna`) has five levels and its 5.6 predecessor keeps suffix `1` with the same five (neither Luna accepts `ultra`). Terra 6.1 (`t`, model ID `gpt-6.1-terra`) uses all six levels and its 5.6 predecessor (`gpt-5.6-terra`) keeps suffix `1` (`lt1`, etc.) with six levels; Astra 6.3 (`a`, model ID `gpt-6.3-astra`) uses seven: `l/m/h/x/xx/u` plus `p` for `persistent`; Astra 6.2 (`gpt-6.2-astra`) shifts back to suffix `1` (`la1`, etc.) and Astra 6 (`gpt-6-astra`) to suffix `2`, each with six levels. These aliases write TOML custom-agent files for Codex under `~/.codex/agents/`.

<!--gen:table:codex-agents (run `npm run gen:docs` after editing lib/manifest.js) -->
| Model | Agents by effort |
|---|---|
| Sol 6.2 | `ls` low · `ms` medium · `hs` high · `xs` xhigh · `xxs` max · `us` ultra |
| Sol 6.1 | `ls1` low · `ms1` medium · `hs1` high · `xs1` xhigh · `xxs1` max · `us1` ultra |
| Sol 6 | `ls2` low · `ms2` medium · `hs2` high · `xs2` xhigh · `xxs2` max · `us2` ultra |
| Sol 5.6 | `ls3` low · `ms3` medium · `hs3` high · `xs3` xhigh · `xxs3` max · `us3` ultra |
| Luna | `ll` low · `ml` medium · `hl` high · `xl` xhigh · `xxl` max |
| Terra 6.1 | `lt` low · `mt` medium · `ht` high · `xt` xhigh · `xxt` max · `ut` ultra |
| Terra 5.6 | `lt1` low · `mt1` medium · `ht1` high · `xt1` xhigh · `xxt1` max · `ut1` ultra |
| Luna 5.6 | `ll1` low · `ml1` medium · `hl1` high · `xl1` xhigh · `xxl1` max |
| Astra 6.3 | `la` low · `ma` medium · `ha` high · `xa` xhigh · `xxa` max · `ua` ultra · `pa` persistent |
| Astra 6.2 | `la1` low · `ma1` medium · `ha1` high · `xa1` xhigh · `xxa1` max · `ua1` ultra |
| Astra 6 | `la2` low · `ma2` medium · `ha2` high · `xa2` xhigh · `xxa2` max · `ua2` ultra |
<!--/gen:table:codex-agents-->

Every alias also records the model's `contextWindow` and `maxContextWindow` (tokens), and each model's accepted efforts are kept alongside them in `lib/codex-model-specs.js`, so `ultra` exists only where Codex accepts it (Sol, Terra and Astra, not either Luna), and `persistent` only on Astra 6.3. Read the same data without executing the manifest through `cah models --json`.

Install the optional Codex skills with `--codex-skills`. They are Codex-only
and are never installed for Claude Code.

- `cli-run` is a stdio MCP server with three tools. `run` requires a task name
  and starts an array of CLI commands in a detached Node.js worker. It returns
  the task name and generated UID immediately. When all jobs finish, one brief
  `codex queue` message reports the task name, UID, and success/failure count
  without command output. `status` and `logs` accept the UID or exact task name;
  repeated names select the most recent run. Native spawned agents can use
  inline delivery to receive results without `codex queue`.
- `checkpoint` saves project-scoped session state under `docs/checkpoints/`,
  `resume` restores it, and `ccheckpoint` additionally commits only that file
  locally. Invoke them in Codex as `$checkpoint`, `$ccheckpoint`, and
  `$resume`.

Existing foreign skills at the destination are preserved. The same flag
manages two marked blocks outside the skill directory:

- **`config.toml`** of the selected Codex scope (`~/.codex/config.toml`, or
  `<cwd>/.codex/config.toml` with `--local`/`--cwd`) gets a block that
  registers the MCP server as `[mcp_servers.cli-run]`. Installation refuses
  if an unmanaged `cli-run` server is already defined there. Restart Codex
  after installing so it loads the server.
- **The global `~/.codex/AGENTS.md`** gets a section routing potentially
  long-running CLI commands through `cli-run`; quick Git, search, and file
  reads run directly. This global change also applies with
  `--local`/`--cwd`. An active global `AGENTS.override.md` masks the main
  file, so installation refuses until the override is resolved.

Reinstall refreshes only these blocks, and uninstall removes only them. Other
text in both files is preserved.

#### cli-run: temporary completion workaround

`cli-run` is a **temporary workaround for Codex's background-command completion
and wakeup gaps**, not an upstream Codex fix. It applies only to commands
submitted through its MCP `run` tool; it does not patch native `exec_command`,
`write_stdin`, subagent delivery, or terminal UI state.

With `delivery: "queue"`, the detached worker waits without model-driven polling,
persists results, and sends one brief `codex queue` completion message to the
calling thread after all jobs finish. Successful delivery can wake an idle
parent so it can inspect the result and continue. With `delivery: "inline"`,
results return in the still-open MCP call instead; this is not an asynchronous
wakeup.

The following upstream reports describe the gaps and related symptoms.
“Workaround” means coverage for jobs launched through `cli-run`, not that the
upstream issue is fixed or should be closed.

| Codex issue | Reported problem | cli-run coverage |
|---|---|---|
| [#42908](https://github.com/openai/codex/issues/42908) | Desktop parent does not resume after a background exec session completes. | Queue-delivery workaround for our jobs. [Our Windows reproduction and workaround](https://github.com/openai/codex/issues/42908#issuecomment-5808801833). |
| [#32188](https://github.com/openai/codex/issues/32188) | Missing event-driven wakeup when a background exec session completes. | Queue-delivery workaround; no native `ExecCommandEnd` / `on_exit` integration. |
| [#33542](https://github.com/openai/codex/issues/33542) | Background task callbacks should resume the original thread without polling. | Queue-delivery workaround for task completion. |
| [#33712](https://github.com/openai/codex/issues/33712) | Background terminal exit while idle never starts a follow-up turn. | Same completion workaround; [consolidated into #32188](https://github.com/openai/codex/issues/33712#issuecomment-4998088037), not closed because a native fix landed. |
| [#22003](https://github.com/openai/codex/issues/22003) | Inject background-command output into an active session without polling. | Partial: completion message and persisted logs, not automatic stdout/stderr streaming into the conversation. |
| [#29865](https://github.com/openai/codex/issues/29865) | Wake Codex when a background command emits new output. | Partial: wakes on task completion, not each output update; [closed as a duplicate of #22003](https://github.com/openai/codex/issues/29865#issuecomment-4791371300). |
| [#15723](https://github.com/openai/codex/issues/15723) | Background subprocesses and subagents do not wake the calling agent. | CLI-process workaround only; native subagent completion delivery is unchanged. |
| [#13733](https://github.com/openai/codex/issues/13733) | Empty `write_stdin` polls trigger full model turns and waste tokens. | Avoids polling our jobs; does not change polling of other processes. |
| [#45974](https://github.com/openai/codex/issues/45974) | Repeated high-effort polling of long jobs exhausts usage limits. | Avoids polling our jobs; does not suppress unrelated goal/subagent continuation loops. |
| [#14314](https://github.com/openai/codex/issues/14314) | Agent keeps waiting for a background terminal after its command finishes. | Uses a separate worker/result path; does not fix native terminal waiting. |
| [#22957](https://github.com/openai/codex/issues/22957) | Codex hangs on “Waited for background terminal”. | Uses a separate worker/result path; does not fix native terminal waiting. |
| [#12033](https://github.com/openai/codex/issues/12033) | Waiting indicator remains after background terminals terminate. | Not covered: native terminal UI state is unchanged. |
| [#23603](https://github.com/openai/codex/issues/23603) | Requests command-completion feedback instead of continuous polling. | Provides external task-completion feedback, not a native Codex hook or timeout/self-check mechanism. |
| [#45081](https://github.com/openai/codex/issues/45081) | Requests user-facing terminal completion notifications and active-terminal indicators across chats. | Not covered: our agent-thread message is not a desktop notification or UI indicator. |

Limits: queue delivery depends on `codex queue` reaching the target thread;
unloaded threads, access restrictions, or delivery errors can prevent wakeup.
The notification is a queued message, not a typed terminal/tool completion
event. `status` and `logs` expose saved results when delivery fails; they are
not a reason to poll running jobs. Output remains in logs unless requested.

`run` still needs Codex approval or explicit user trust. MCP jobs do not inherit
Codex's per-turn filesystem sandbox; granting trust does not repair
`apply_patch` or native Git permissions. See the installed `$cli-run` skill's
Permissions section before enabling `tools.run.approval_mode = "approve"`.


### Install everything for OMP

`--omp` selects both optional OMP classes: model agents and their global tag
rule, plus every supported workflow command and its runtime helpers. Used
alone it installs only OMP artifacts, not the default Claude set. Combined
with `--only`, it adds the OMP classes to that selection.

```bash
npx cc-arch-hands install --omp
npx cc-arch-hands reinstall --omp
npx cc-arch-hands uninstall --omp
npx cc-arch-hands install --omp --omp-profile work
```

After updating the package, repeat `install --omp` to refresh all owned OMP
artifacts. Restart OMP after changes. The ordinary profile is the default;
named profiles must be selected explicitly. Every registered agent is installed,
including all nine Ultra aliases, without querying OMP capabilities.

### Optional OMP agents

OMP agents are opt-in and reuse the complete Codex model/alias registry.
`us`, `us1`, `us2`, `us3`, `ut`, `ut1`, `ua`, `ua1` and `ua2` all carry the literal `thinking-level: ultra`,
even when the installed OMP or the provider does not advertise support.
Install/reinstall/list/doctor do not invoke OMP to filter those definitions.

The local OMP build forwards explicit Ultra as `reasoning.effort: "ultra"`.
It does not map it to `max`, `xhigh`, a model-native delegation preset or another
model. This intentionally differs from current native Codex orchestration
semantics. Unsupported use may fail; those failures remain visible rather than
being hidden behind a compatible effort. Automatic/coarse hints do not choose
Ultra, and explicit lower resource ceilings reject it instead of downgrading it.

The local implementation is based on v18.4.4 and is installed from regular
package tarballs, not a source-directory link. Upstream feedback is tracked in
[OMP #13809](https://github.com/can1357/oh-my-pi/issues/13809). Registration of
an Ultra alias is not a claim that the provider implements that literal tier.

```bash
npx cc-arch-hands install --omp-agents
npx cc-arch-hands reinstall --omp-agents
npx cc-arch-hands uninstall --omp-agents
```

The ordinary profile uses `~/.omp/agent/agents/<name>.md` and
`~/.omp/agent/APPEND_SYSTEM.md`. OMP destinations are always global, even with
`--local` or `--cwd`; those flags still select the Claude/Codex destinations
when classes are combined. Named profiles are separate; select each explicitly:

```bash
npx cc-arch-hands install --omp-agents --omp-profile work
npx cc-arch-hands reinstall --omp-agents --omp-profile work
npx cc-arch-hands uninstall --omp-agents --omp-profile work
npx cc-arch-hands list --json --omp-profile work
npx cc-arch-hands doctor --omp-profile work
```

`--omp-profile default` selects the ordinary profile. The installer does not
implicitly follow `OMP_PROFILE` or install into every profile.

Repeated `install` updates owned definitions and prunes obsolete owned files;
after updating the npm package, run `cah install --omp-agents` again (with the
same `--omp-profile` if applicable). `reinstall` performs uninstall then install.
Foreign definitions are preserved and reported, including unmarked definitions
installed manually. The agent-tag rule is maintained inside
`<!-- cah-omp-agent-tags:start -->` / `<!-- cah-omp-agent-tags:end -->`; bytes
outside that block are preserved. Broken or duplicate markers abort before
reinstall removes definitions. `uninstall` removes only owned definitions and
that block, not personal instructions. `SYSTEM.md` is never written.

Restart OMP after changes. The rule interprets agent names in ordinary chat
only as delegation requests when the user explicitly asks to launch them; it
does not switch the main model. Project agents with matching names take
precedence. Highlighting and autocomplete are separate OMP UI features.
`list` reports OMP files; `doctor` includes the optional class once an agent
or the managed rule is present, with its existing missing/foreign exit codes.

### Optional OMP workflow commands

Install all nine OMP-native workflow commands with `--omp-commands` (or
`--only omp-commands`). They are separate from Claude skills and model-switch
commands and are not included in the default install:

| Command | Behavior |
|---|---|
| `/checkpoint [name]` | Save session context and the actual OMP `todo` plan under `docs/checkpoints/` of the folder OMP was started in |
| `/ccheckpoint [name]` | Save a checkpoint and commit only that file through the shared Node helper, preserving unrelated staged changes |
| `/checkpoint-resume [name\|--list]` | Restore/list saved checkpoint context; does not replace OMP's built-in `/resume` session switcher |
| `/checkpoint-prune [--dry] [selection]` | Preview or delete selected project checkpoints; batch deletion requires confirmation |
| `/task <request>` | Register an ordered leaf-level todo plan without executing the work |
| `/triage [--dry]` | Inspect the live todo plan and propose cleanup, with consent before mutations |
| `/repo-sight [target]` | Evidence-based repository map and prioritized reading list |
| `/babysit [interval\|--status\|--off]` | Arm, inspect or stop the session-only todo heartbeat |
| `/babygoal [interval] <request>` | Investigate, register leaf tasks, confirm the heartbeat and begin the first ready task |

```bash
npx cc-arch-hands install --omp-commands
npx cc-arch-hands reinstall --omp-commands
npx cc-arch-hands uninstall --omp-commands

# Agents and workflow commands together:
npx cc-arch-hands install --only omp-agents,omp-commands

# Named profiles must be selected explicitly:
npx cc-arch-hands install --omp-commands --omp-profile work
```

Commands live in `~/.omp/agent/commands/<name>.md`, the heartbeat extension in
`~/.omp/agent/extensions/cah-babysit.js`, and the checkpoint commit helper in
`~/.omp/agent/cah/commit-checkpoint.mjs`. `--omp-profile NAME` changes the root
to `~/.omp/profiles/NAME/agent/`; Claude scope flags do not change OMP targets.
Restart OMP after installation or updating. Re-run `install` after updating the
package to refresh owned commands/runtime; `reinstall` is uninstall then install.
Runtime dependencies are published before commands. Foreign commands are
preserved and reported; a foreign runtime at either managed helper path blocks
install/reinstall rather than exposing commands with an unknown runtime.
Missing custom templates are also rejected before reinstall removes anything.
`--templates DIR` requires `omp-commands/<name>/command.md`,
`omp-commands/runtime/babysit.js` and the existing
`codex-skills/ccheckpoint/scripts/commit-checkpoint.mjs` under that directory.
`list` and `doctor` track commands and runtime dependencies independently of
the optional OMP agent class. Uninstall preserves personal files and agents.

OMP has `todo`, not Claude `TaskCreate`/`TaskList` or `CronCreate`. These command
bodies use OMP's verbatim task contents, phase order, blockers and single-active
task semantics. They do not automatically launch agents or change the main model.
`babysit` uses the installed `cah_babysit` extension tool and a real managed timer:
default `15m`, positive integer `s`/`m`/`h` intervals from one second to seven days.
Repeated arming does not create duplicates; use `--off` before changing intervals.
Ticks wake only idle sessions with actionable todo work, skip active turns and
queued messages, and do not unblock external waits. Completion stops the timer;
an all-blocked plan remains waiting without model calls.

The heartbeat is session-only, expires after seven days, and stops on session
switching, branch navigation or shutdown. It cannot revive a closed OMP process
or promise recovery from provider connectivity failures. Checkpoint restoration
does not automatically re-arm it. `/clock` and `/checkpoint-watch` are not
installed for OMP: their statusLine, hook and mod implementations are Claude-only.


### Optional OpenCode artifacts

`--opencode` groups three opt-in classes for OpenCode v1.18.34. Used alone it
installs only OpenCode artifacts; combined with `--only` it adds all three
classes. Nothing is queried at install time: OpenCode, the provider connection
and model availability are never checked.

- **`--opencode-agents`** — all <!--gen:count:codex-agents-->65<!--/gen--> subagents from the Codex model/alias
  registry (see the Codex-agents table above). Each `<name>.md` lands in
  `<root>/agents/` with `mode: subagent`, `model: openai/<manifest model>`
  and a literal `options.reasoningEffort` (including `max` and `ultra`; no
  `variant` is written, nothing is remapped). A managed delegation rule lives
  in a `<!-- cah-opencode-agent-tags:start -->`/`:end -->` section of
  `<root>/AGENTS.md` — for `--local`/`--cwd` the **project-root**
  `AGENTS.md`, because `.opencode/AGENTS.md` is not loaded globally. The rule
  says: an agent name in a request means "delegate to that subagent", a mere
  mention is not a launch, the parent model is never switched, `ultra` stays
  literal. Foreign bytes around the section are preserved; uninstall removes
  an `AGENTS.md` that held only our section.
- **`--opencode-commands`** — nine workflow slash commands (checkpoint,
  ccheckpoint, checkpoint-resume, checkpoint-prune, babysit, babygoal, task,
  triage, repo-sight) under `<root>/commands/<name>.md`, plus runtime files:
  the babysit scheduler and the isolated-index checkpoint commit helper in
  `<root>/cah-opencode/`, and the plugin `<root>/plugins/cah-babysit.js`.
- **`--opencode-skills`** — the same nine workflows as skills under
  `<root>/skills/<name>/SKILL.md`. The slash command wins slash UX; the skill
  stays reachable through the `skill` tool. Installing this class auto-adds
  `opencode-commands`, because babysit and babygoal need the plugin.

The plugin registers two tools. OpenCode has no `todoread`, so the workflows
read the plan with **`cah_todos`** (a read-only view of `session.todo`) and
write it with the native `todowrite`. **`cah_babysit`** (`arm`/`status`/`off`)
is a session-only heartbeat: one timer per session, 1 s–7 d intervals, 7-day
expiry, armed only with unfinished todos in a main (not child) session. It
wakes only an idle session, never queues a second wake while one is unresolved
and reuses the last user message's agent and model (it stops visibly if they
are missing). It stops on completion, session deletion, an assistant error or
abort (including Esc), and after 30 minutes without a resolved wake. A stop
raises a TUI toast and is reported by `status` as `stopped`. It cannot revive
a closed OpenCode process or retract a prompt OpenCode already accepted.

Scope: the global root is `$OPENCODE_CONFIG_DIR`, else
`$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`; `--local`/`--cwd`
target `<path>/.opencode` instead (`--local` requires it to exist; there is no
`.claude` guard for OpenCode-only selections). Restart OpenCode after
installation: agents and plugins are not hot-reloaded. Unsupported model or
effort values may fail upstream. `list --json --opencode` and
`doctor --opencode` check only OpenCode files, so an OpenCode-only install can
be healthy; this is file health, not provider availability.

```bash
npx cc-arch-hands install --opencode            # all OpenCode artifacts
npx cc-arch-hands install --opencode-agents     # 46 subagents + AGENTS.md tag rule
npx cc-arch-hands install --opencode-skills     # nine skills (auto-adds opencode-commands)
npx cc-arch-hands install --opencode-commands   # nine commands + plugin runtime
npx cc-arch-hands list --json --opencode        # or per-class: --opencode-agents / -commands / -skills
npx cc-arch-hands doctor --opencode
```

Checked against a real OpenCode 1.18.34 (`debug agent`, `debug skill`,
`debug config` and direct `cah_todos`/`cah_babysit` calls): agent
registration with model and effort, discovery of all skills and commands, and
plugin loading. No inference ran, so provider support for a given effort and a
model-driven babysit wake are untested.


### 4. Skills (17)

Reusable capability packs Claude Code loads on demand. Each is invoked as
`/skill-name` from a chat. Grouped by purpose:

**Onboarding**

| Skill | Purpose |
|---|---|
| `/repo-sight` | Diagnose an unfamiliar repository from its git history, structure and behavior *before* reading code, and return a ranked reading list with explicit caveats. |

**Planning & execution**

| Skill | Purpose |
|---|---|
| `/task` | Analyze a free-form request, decompose it into prioritized sub-tasks with dependencies, and register them in the session via TaskCreate. Plans only — does not execute. Usage: `/task <description>`. |
| `/babygoal` | Investigate the problem domain first (skipped if already covered by the session — uses `/repo-sight` or focused reads when needed), choose an execution strategy, decompose the work into tasks via TaskCreate with the strategy and key findings recorded in each `description`, mark the first ready task `in_progress`, and hand off to `/babysit`. TaskList-driven — does NOT use `/goal`. Usage: `/babygoal [interval] <description>`. |
| `/babysit` | Install a recurring cron job (default `15m`) that monitors the TaskList: resumes stalled `in_progress` tasks, picks the next ready `pending` when nothing is in flight, and stops itself when the list has no open tasks. Usage: `/babysit [interval]`. |

**Session memory**

| Skill | Purpose |
|---|---|
| `/checkpoint` | Persist current session state (active `/goal`, TaskList with `blockedBy`, recent decisions, open questions, repo state of the launch folder and of every other worktree) to a markdown file under `docs/checkpoints/` of the folder the harness was started in (never the shell's current directory or the folder the work happens in). Usage: `/checkpoint` (auto-timestamped) or `/checkpoint <name>` (named, re-runs overwrite). |
| `/ccheckpoint` | Same as `/checkpoint`, plus a local `git commit` of the checkpoint file it writes (skipped wherever `/checkpoint` refuses; never a push). Usage: same as `/checkpoint`. |
| `/resume` | Reload a checkpoint (launch folder only, like `/checkpoint`), rebuild the TaskList via TaskCreate, restate the goal as a copy-paste line, surface open questions. Usage: `/resume` (most recent), `/resume <name>` (exact or prefix), `/resume --list` (browse without restoring). |
| `/checkpoint-prune` | Delete checkpoints. Arg auto-detected: `<name>` (one file), `14d`/`48h` (older than), bare number (keep last N), no arg (all). Confirms before batch deletes; `--dry` reports only. Usage: `/checkpoint-prune`, `/checkpoint-prune 14d`, `/checkpoint-prune 10`, `/checkpoint-prune <name>`. |
| `/triage` | TaskList hygiene — flag stale `in_progress`, orphan blockers, dead-end chains, trivial sibling clusters, completed clutter, duplicate subjects. Advisory by default; asks before mutating. Usage: `/triage` or `/triage --dry`. |
| `/checkpoint-watch` | Turns on, for this project only, the automatic cycle: at 90% context the checkpoint-watch mod stops the agent, runs `/checkpoint`, compacts and runs `/resume`; prompts that arrive meanwhile are held and written into the checkpoint. `--off` to turn it off, `--status` to inspect. See [below](#automatic-checkpoint-compact-and-resume-checkpoint-watch). |
| `/ccheckpoint-watch` | Same cycle, plus a local commit of each checkpoint file (only that file; never a push). |
| `/checkpoint-idle` | Turns on the same cycle for silence: after N minutes (default 30; 5–50) with no turn and 200k+ tokens of context the checkpoint-watch mod runs `/checkpoint`, compacts and runs `/resume`. This project by default, `--global` for every project (and every ccgp profile), `--off`, `--status`. See [below](#checkpoint-compact-and-resume-after-silence-checkpoint-idle). |
| `/ccheckpoint-idle` | Same, plus a local commit of each checkpoint file (only that file; never a push). |
| `/nobg` | Forbids detached shell jobs: a `PreToolUse` hook on Bash denies a command with a bare `&`, `nohup`, `setsid`, `disown`, `coproc`, `screen -dm`, Windows `start` or `Start-Process`, also inside `$(…)`, `bash -c '…'`, `eval` and a heredoc fed to a shell, and tells the agent to use `run_in_background: true`. Global by default (plus every ccgp profile); `--here` for one project, `--off` to remove, `--status` to inspect. See [below](#no-detached-shell-jobs-nobg). |
| `/rewake` | Wakes a session whose turn an API error cut off (`Connection lost mid-response`, overloaded, server errors) and asks Claude to continue: waits 60 s, then up to 900 s, at most 6 tries. Global by default (plus every ccgp profile); `--here` for one project, `--off` to remove, `--status` to inspect. See [below](#wake-after-a-dropped-connection-rewake). |

**Research**

| Skill | Purpose |
|---|---|
| `/research` | Runs a named sub-agent on a read-only research task and stores its findings as a Markdown file under `docs/research/` of the project, through the `dump-result` MCP server that ships in the skill's folder. Manual only. Usage: `/research @agent-name <instructions>`. See [below](#research-dumps-research). |

**Workspace HUD**

| Skill | Purpose |
|---|---|
| `/clock` | Per-scope Claude Code statusLine showing `<model> [effort] · X% (Nk/Mk)` at the bottom of the terminal, plus a Stop+PostToolUse hook that emits an `HH:MM:SS · <model> · X%` line as a `systemMessage` once per assistant turn (per-message dedup) for a timestamped chat audit trail. statusLine refreshes every 60 s and on every turn boundary. Does not consume LLM context. The work is done by `cah clock on\|off\|status`. Usage: `/clock` (global, plus every ccgp profile), `/clock --here` (project-local), `/clock --off`, `/clock --status` (each with `--here` for the project). |

#### Workspace HUD in detail

`/clock` installs two complementary signals into the same `settings.json`:

- **statusLine** (`cah-status` process): a persistent one-line bar at the bottom
  of the terminal that refreshes every 60 s (and on every turn boundary) and shows
  `<model> [effort] · X% (Nk/Mk)` plus, for Pro/Max accounts, the 5-hour and weekly
  quota use. It runs as a separate process and never enters LLM context.
- **chat turn-stamp** (`cah-stamp` on Stop AND PostToolUse): once per assistant turn,
  the hook reads the session transcript JSONL to find the latest `usage.input_tokens`,
  `model`, and per-turn API `requestId`, then emits an `HH:MM:SS · model · X%`
  line as a `systemMessage` that lands in the chat scrollback. Per-message dedup
  (via `requestId`) guarantees one stamp per assistant message — even a long turn with
  many tool calls produces exactly one stamp. The `systemMessage` is user-facing only
  and does not add any tokens to the LLM context.

Both pieces are installed together by `/clock`, removed together by `/clock --off`,
and reported together by `/clock --status`; the skill only runs `cah clock on`, `off` or
`status`. The default covers `~/.claude/settings.json` and every ccgp profile, `--here`
(`--cwd PATH`, `--local`) one project; `off` clears only the place it is pointed at. Foreign
hooks are never touched. When `statusLine` belongs to another tool, `cah clock on` writes
nothing to that file and exits 1; `cah clock on --force` replaces it and prints the old entry,
so you can put it back. While `cah probe statusline` is running in a file, `on` and `off`
refuse it until `cah probe statusline stop`. `CAH_STATUSLINE_REFRESH_MS=<ms>` in the environment
of `cah clock on` sets another refresh interval (at least 5 s).

#### Session memory in detail

`/checkpoint` and `/resume` pair up to survive auto-compaction, machine
switches, and long pauses. The flow:

```bash
# In a session, before a context compact or before stepping away:
/checkpoint pre-refactor       # writes docs/checkpoints/pre-refactor.md
                               # (always in the folder the harness was started
                               #  in; refuses outside a git repo)

# Iteratively update the same named checkpoint as work progresses:
/checkpoint pre-refactor       # overwrites the same file

# Later — same session after compact, or a brand-new session:
/resume --list                 # see what's available
/resume pre-refactor           # restore TaskList + goal + decisions + open questions

# Housekeeping when the directory fills up:
/checkpoint-prune 14d            # drop anything older than two weeks
/checkpoint-prune 5              # keep the 5 most recent, delete the rest
/checkpoint-prune pre-refactor   # remove one specific checkpoint
/checkpoint-prune                # delete ALL (asks to confirm)
# (or just `rm docs/checkpoints/<name>.md` — it's a plain file)
```

What goes into a checkpoint:

- **Session summary** — a 5–15 sentence narrative recap in the agent's
  own words: what's being worked on, what's done, what's in flight,
  what hypotheses are alive, what files/URLs were inspected, what
  timers are running. **This is the part that survives auto-compact** —
  the structured fields below stay accurate by themselves, but
  qualitative context only survives if it's written down here.
- **Active goal** — the current `/goal` Stop-hook condition, verbatim.
- **TaskList snapshot** — every task with `id`, `status`, `subject`,
  `blockedBy`, grouped by status.
- **Decision log** — up to 5 recent material decisions (chose X over Y
  because Z) extracted from conversation context.
- **Open questions** — anything flagged as needing user input.
- **Repo state** — `git status --short` and `git log --oneline -5`.

Empty sections stay empty with a one-line reason — the skill never
invents content to look complete. Checkpoints are not added to git
automatically; that decision stays with you — unless you use
`/ccheckpoint` instead of `/checkpoint`, which commits only that checkpoint
with ordinary `git add` + `git commit --only` (unrelated staged changes stay
staged; never a push).

What `/resume` does:

1. Locates `docs/checkpoints/` of the folder the harness was started in (no
   `~/.claude/` fallback, no other folder).
2. With `--list`: prints a table (name, size, mtime, title) and stops.
3. Otherwise resolves the target file by exact-match or prefix-match
   (ambiguous prefix → asks, never silently picks).
4. Re-creates pending/in_progress tasks via TaskCreate, re-wires
   `blockedBy` by `subject` matching (IDs will differ from the snapshot).
5. Prints the prior goal as a copy-paste `/goal <text>` block — `/goal`
   is a user-side command, so you re-arm the Stop hook yourself.
6. Warns if the checkpoint is older than 7 days, since repo state may
   have drifted.

### Automatic checkpoint, compact and resume (`/checkpoint-watch`)

Claude Code hooks cannot start a compaction; a Claude Code mod (a plugin hooks
module) can. The `checkpoint-watch` skill folder ships one
(`.claude-plugin/plugin.json` + `hooks/`), which Claude Code 2.1.287 or later
loads from `~/.claude/skills/checkpoint-watch/` as `cah-checkpoint-watch@skills-dir`
in every terminal session (the session's `$.state`, which carries a cycle across a
reload of the mod, was checked on 2.1.322; a host without it still runs the cycle). It acts only in a project that turned it on:
`/checkpoint-watch` (or `cah checkpoint-watch on --cwd <project>`) writes
`{ "cahCheckpointWatch": { "mode": "checkpoint" } }` into that project's
`.claude/settings.local.json` (personal, not committed), `/ccheckpoint-watch`
(`on --commit`) the mode `commit`. It refuses a folder outside a Git repository
and is never global.

Every checkpoint of the cycle lives in the launch folder, the folder the
session started in: the mod takes it from Claude Code, passes it as
`/checkpoint <name> --root "<folder>"` and `/resume <name> --root "<folder>"`,
and looks and commits only there, wherever a shell `cd` has moved.

Once the main loop's context reaches 90% (checked after each of its tool calls
and at the end of each answer) the mod:

1. stops the running turn: it refuses the agent's further tool calls and asks it
   to end the turn with a one-line status, and runs step 3 once the turn ends
   (it aborts the turn only if the agent keeps calling tools: after a mod's
   abort Claude Code refuses the mod's next command until someone types);
2. holds every prompt that would wake the session — messages you type, finished
   background tasks, scheduled and `/loop` ticks, hook wake-ups, peer and
   channel messages: each is dropped and recorded with its time, origin and full
   text; a prompt already queued that starts a turn is recorded too, and its
   tool calls are refused so it ends at once;
3. runs `/checkpoint watch-<date>-<time>`;
4. compacts the session (`$.session.compact`; where the host refuses it, the
   `/compact` command);
5. appends the held events to the checkpoint as `## Held events` and, in
   `commit` mode, commits only that file (`git commit --only`; Claude Code runs
   the mod's Git with repository hooks off; an ignored `docs/checkpoints/` is
   reported, never force-added);
6. runs `/resume watch-<date>-<time>`: user messages among the held events are
   acted on first, finished tasks are taken as results, stale ticks are skipped.

Claude Code's idle compaction (`idleCompaction`, on by default: a 200k+ token
session left idle about 54 minutes is compacted before its one-hour prompt cache
expires) gets the same cycle. It reaches mods as an `auto` compaction, like the
threshold one, so the mod takes an `auto` compaction that comes with no turn
running and at least 30 minutes after the last answer for the idle one: it
vetoes it (`{ skip }`) and runs steps 3–6, the checkpoint first while the cache
is still warm, then its own compaction. Threshold, manual, plugin and
precompute compactions pass through untouched.

The mod also registers `/checkpoint-now` and `/ccheckpoint-now`, which run steps
3–6 at once: whatever the context size, with the watch off, inside a Git
repository, no argument (the checkpoint is `now-<date>-<time>`). The second one
adds the commit step. They are commands of the mod, not skills, so they come with
the `checkpoint-watch` skill; a failed run does not hold back the 90% cycle.

A cycle that fails (no checkpoint written, the checkpoint turn interrupted, the
compaction skipped, 20 minutes without a result) or is cancelled with
`/checkpoint-watch-cancel` ends the hold and sends what it held back as one
prompt. After a failure the mod tries again at the next check 60 s later (three
failures in a row at most); after a cancel, or the third failure, the next cycle
waits until the context is below 90% again. A command Claude Code refuses (after
an Esc, say) is sent as a prompt instead; when that is refused too, your next
message lifts the wait, and held events that could not be delivered go with it.
The cycle in flight is kept in the session's `$.state`, so a reload of the mod
(`/reload-plugins`, a reinstall) picks it up where it was.
`cah checkpoint-watch on|off` also removes the Stop hint hook that earlier
releases wrote into the project's `.claude/settings.json`.

### Checkpoint, compact and resume after silence (`/checkpoint-idle`)

The same mod can run the cycle when you walk away. When a main-loop turn ends it
starts a timer of N minutes (default 30, 5 to 50); a new turn or prompt resets
it. When it runs out with no turn running, the context holds at least 200k
tokens (Claude Code's own floor for idle compaction) and the folder is inside a
Git repository, the mod runs steps 3–6 above: `/checkpoint`, compaction, held
events, the commit (`/ccheckpoint-idle`) and `/resume`. A failed silence cycle
blocks the next one until the context shrinks.

Silence beside background work is not idleness: while a background command or
monitor the session started has not reported its end (a `gh run watch` on a CI
run, a build), or a subagent is still at work, the timer waits. The task's
notification starts a turn and the timer starts over after it. The wait ends at
50 minutes of silence, where the cycle runs anyway; a task whose end is never
reported stops counting two hours after it started.

Claude Code's own idle compaction (`idleCompaction`) fires about 54 minutes into
the silence, only with the one-hour prompt cache, and has no setting for that
delay; the silence timer comes first (at most 50 minutes), so the checkpoint is
saved before anything is compacted. A project that turned on `/checkpoint-watch`
or this cycle also gets Claude Code's idle compaction replaced by the same cycle
if it still arrives.

```
/checkpoint-idle                  # this project, after 30 minutes
/checkpoint-idle 20               # after 20 minutes
/checkpoint-idle --global         # every project (a Git repository only) and every ccgp profile
/checkpoint-idle --off            # off in this project; mutes a global setting here
/checkpoint-idle --global --off   # remove the global setting
/checkpoint-idle --status         # global, ccgp profiles, project, and what applies here
/ccheckpoint-idle …               # the same, and each checkpoint is committed
```

The skills only run `cah checkpoint-idle on [--commit] [--minutes N] | off | status
[--global|--local] [--cwd PATH]`, which writes `{ "cahCheckpointIdle": { "mode":
"checkpoint" | "commit", "minutes": 30 } }` into the project's
`.claude/settings.local.json` (personal, not committed) or, with `--global`, into
`~/.claude/settings.json` and every ccgp profile's `settings.json`, under the
shared settings lock. The project setting wins over the global one, and a project
`off` (`{ "mode": "off" }`) mutes a global one. The mod reads it after every
turn, so no restart is needed. With `--global` it applies to every folder; the
mod still acts only inside a Git repository.

### No detached shell jobs (`/nobg`)

A command that ends in `&` (`server &`) starts a job that outlives the tool call: it ignores SIGINT, nothing
tracks it, it survives a timeout or a closed session as an orphan, and the next call often starts a second copy.
Claude Code has no setting against it (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` only turns off its own
`run_in_background`), so `/nobg` (or `cah nobg on`) adds one `PreToolUse` hook on `Bash` that runs the
`cah-nobg` bin and denies the call, telling the agent to run the command in the foreground or use the Bash tool's
`run_in_background: true`. It catches, with one quote-aware scan and no shell grammar:

- a bare `&` (`a &`, `a & b`, `( a; b ) &`, `a &> log &`) unless a later `wait` of the same (sub)shell reaps it;
  a `wait` in a comment, in quotes or after the subshell ended does not count;
- `nohup`, `setsid`, `disown`, `coproc`, `daemonize`, `systemd-run`, `at`, `batch`, Windows `start`, `screen -dm`
  and `tmux new … -d` in command position, also quoted, as `name.exe`, and behind `sudo -u user`, `env -u VAR`,
  `timeout -s SIG 5`, `nice -n 5`, `command`, `xargs -n 1`, `VAR=x`, `if`/`do`/`{`;
- `cmd /c start …` and PowerShell `Start-Process`/`Start-Job` without `-Wait`;
- the same inside `$(…)`, backticks, double-quoted substitutions, `bash -c '…'`, `sh -c "…"`, `env -S '…'`,
  `eval …` and a heredoc fed to a shell (`bash <<EOF`).

Left alone: `&&`, `||`, `|&`, `&>`, `2>&1`, `;&` in `case`, an `&` in quotes, a comment, a plain heredoc body,
`$(( ))`, `(( ))`, `tmux attach -d`, `screen -dr`. A word that only looks like a detacher is not a command: a case
pattern (`start)`), a function definition, a relative script (`./bin/start`), an assignment value
(`MODE="batch" x`), a variable (`$batch`) or an argument (`echo start`). Anything the bin cannot read allows the call.

Global by default (`~/.claude/settings.json` plus every ccgp profile); `--local`/`--cwd` (`/nobg --here`) target one
project. Only our own hook (tagged `cah-hook:v1`, `cah-name: nobg`, or running `cah-nobg` from `cah-bin`) is added or removed, under the shared
settings lock. It runs for subagents too; a running session may keep the hooks it loaded at start.

### Research dumps (`/research`)

`/research @agent-name <instructions>` hands a read-only research task to the named sub-agent and keeps its result as a
Markdown dump. The agent ends by passing the description of its research results (key points, details with `path:line`
or URL references, what was not verified, next steps) to `dump_result` once and returns the tool's answer unchanged; the
main session gives you the path from that answer and the key points. An agent never sees the skill's text, so the skill
makes the main session end the `prompt` of every agent the run launches (the named one, helpers, `Explore`, a synthesis
agent) with the same self-contained block: the full tool name, a `ToolSearch` fallback, "this call is mandatory, the last
one before your reply, and nobody else can make it for you", "call it yourself, once, and never replace it with `Write`,
`Edit` or `Bash`", "your reply is the task id and the tool's answer exactly as given, never an altered or invented
string" and "if the tool fails, give the results as text". The block avoids the words report, file and save on purpose:
an agent whose role forbids writing reports refuses a call described that way. The main session never calls
`dump_result` itself: each result is delivered by the agent that produced it. Afterwards the main session checks the
agents one by one: a reply with the `Saved:` line is a delivered result; findings without it make the main session
continue the agent once (asking for the answer of the call, not for a second call), and if that fails it prints the
findings as text, names the agent that did not deliver and suggests running the task again with `general-purpose`; a bare
status or error is not a result; a synthesis agent gets the real paths of the earlier results; a task is closed only when
its agent delivered. `Explore` often skips the call because of its read-only rules, so name `general-purpose` or another
agent when the result must be stored. The skill is manual only: nothing launches an agent unless you type `/research`.

The file is written by the `dump-result` MCP server in `scripts/mcp-server.mjs` of the skill's folder (Node built-ins
only). The folder also holds `.claude-plugin/plugin.json` and `.mcp.json`, so Claude Code loads it from
`~/.claude/skills/research/` as the plugin `cah-research@skills-dir`, starts the server with the session and offers it as
the tool `dump_result` (a plugin server's tools are named `mcp__plugin_cah-research_dump-result__dump_result`; the skill
finds the tool by its short name with `ToolSearch`). No `claude mcp add` and no settings edit is involved, so the
ordinary skills installer is the whole lifecycle: `cah install --only research` installs it, running it again updates
it, `cah reinstall --only research` restores every file, and `cah uninstall --only research` removes the skill and the
server together (a file you added inside the folder stays). A global install repeats it in every ccgp profile, and
`cah doctor` reports the skill as incomplete when any of its files is missing. A session started before the install
needs `/reload-plugins` or a restart; an administrator who locks customization to plugins
(`strictPluginOnlyCustomization`) also blocks the folder.

`dump_result` takes an `id`, a `title` and the `content`, writes `docs/research/<YYYYMMDD-HHMMSS>-<id>.md` under the
project root (`CLAUDE_PROJECT_DIR`, else the working directory) and answers `Saved: <path> (<bytes> bytes)`. The agent
is only asked for a short identifier in kebab-case (ASCII letters and digits, lowercase words joined by hyphens, for
example `installer-write-order`) and is told nothing about files or names; the server turns the id into the name, so a
name holds only `a-z`, `0-9` and `-` (any other character is a separator, an id longer than 60 characters is cut, and an
id without an ASCII letter or digit becomes `result`). The title may be in any alphabet and never reaches the name; it
becomes the H1 unless the content starts with one. The server never replaces an existing file: a second dump of the same
id and second gets `-2`, `-3`, … (up to 99), and nothing an agent passes can choose a directory. A dump is limited to
2 MiB.

### Wake after a dropped connection (`/rewake`)

When the connection drops while a response is already streaming, Claude Code ends the turn with
`API Error: Connection lost mid-response. The response above may be incomplete.` and does not retry it (a retry
could repeat actions that already ran); the session then sits idle until you type. `/rewake` (or `cah rewake on`)
adds two hooks running the `cah-rewake` bin:

- **`StopFailure`**, with `async` and `asyncRewake`: after a turn ends on an API error the bin waits 60 s, 120 s,
  240 s, 480 s, then 900 s, and exits 2. Claude Code then wakes the idle session with a message asking Claude to
  continue the interrupted work and to check a half-applied action before repeating it. At most 6 tries in a row
  per session.
- **`Stop`**, with `async`: a turn that completes normally resets the counter.

No wake happens when the session moved on during the wait (you typed, a turn ran), and none for errors a wake
cannot fix: authentication, billing, invalid request, unknown model, the output-token cap, and `rate_limit` (Claude
Code resumes usage limits itself). Every event goes to `~/.claude/cah-bin/cache/rewake.log`; `cah rewake status`
shows where the hooks are enabled and the last events, including the error type Claude Code reported.

The default target is `~/.claude/settings.json` plus the `settings.json` of every ccgp profile, so profiles get the
hooks at once instead of only at their next start (when ccgp copies `settings.json`); `--local`/`--cwd`
(`/rewake --here`) target one project.
Only our own hooks (tagged `cah-hook:v1`, `cah-name: rewake`, or running `cah-rewake` from `cah-bin`) are added or removed, under the shared
settings lock, and a `settings.json` that changed meanwhile is never overwritten. A session that is already running
may keep the hooks it loaded at start: if `/hooks` does not list them, restart it.

`StopFailure` output is documented as ignored; waking through `asyncRewake` with exit code 2 works in practice
(verified by others on Claude Code 2.1.308) but is not documented, so a future Claude Code may change it.

### Where it goes

| Artifact | Count | Destination |
|---|---|---|
| Slash-commands | 20 (<!--gen:count:model-commands-->77<!--/gen--> with `--old-models`) | `<scope>/.claude/commands/<name>.md` (default install; `--commands` selects them alone) |
| Sub-agents | 20 (<!--gen:count:model-commands-->77<!--/gen--> with `--old-models`) | `<scope>/.claude/agents/<name>.md` |
| Skills | 17 | `<scope>/.claude/skills/<name>/` |
| Codex custom agents | <!--gen:count:codex-agents-->65<!--/gen--> | `<scope>/.codex/agents/<name>.toml` (only with `--codex-agents`) |
| Codex skills | <!--gen:count:codex-skills-->4<!--/gen--> | `<scope>/.codex/skills/<name>/` (only with `--codex-skills`) |
| OMP agents and tag rule | Full registry + rule | `~/.omp/agent/agents/<name>.md` and `~/.omp/agent/APPEND_SYSTEM.md` (only with `--omp-agents`; `--omp-profile NAME` selects `~/.omp/profiles/NAME/agent/`) |
| OMP workflow commands | 9 commands + 2 runtime files | `~/.omp/agent/commands/`, `extensions/cah-babysit.js` and `cah/commit-checkpoint.mjs` (only with `--omp-commands`; supports `--omp-profile NAME`) |
| OpenCode subagents + tag rule | <!--gen:count:codex-agents-->65<!--/gen--> | `<cfg>/agents/<name>.md` and a marked section in `<cfg>/AGENTS.md` (only with `--opencode-agents`; `<cfg>` = `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`) |
| OpenCode skills | 9 | `<cfg>/skills/<name>/SKILL.md` (only with `--opencode-skills`) |
| OpenCode commands + runtime | 9 commands + 3 runtime files | `<cfg>/commands/<name>.md`, `<cfg>/cah-opencode/` (scheduler + helper) and `<cfg>/plugins/cah-babysit.js` (only with `--opencode-commands`) |

`<scope>` is `~/` by default (global install). Use `--local` or `--cwd`
to target a specific project directory instead.

The `/crush` slash-command is **intentionally NOT installed by `cah`** —
it belongs to the [crush](https://github.com/PHPCraftdream/crush) fork
and is owned by its own `claude-init` command.

## Quick start

No install needed — run directly with `npx`:

Use the package name `cc-arch-hands` with `npx`. The shorter `cah` name is an
executable alias available after an npm installation, not the package name.

```bash
npx cc-arch-hands install                # install globally into ~/.claude/
npx cc-arch-hands uninstall              # remove our Claude files; keep shared bins
npx cc-arch-hands list                   # show what's installed
npx cc-arch-hands doctor                 # health check
```

Or install globally for repeated use:

```bash
npm install -g cc-arch-hands
cah install                              # same as npx, but faster (no download)
```

### From source

```bash
git clone https://github.com/PHPCraftdream/cc-arch-hands
cd cc-arch-hands

# Install globally into ~/.claude/ (idempotent — safe to re-run):
./install.sh                    # Linux/macOS/BSD
install.bat                     # Windows

# Reinstall (clean uninstall + install):
./reinstall.sh
reinstall.bat

# Uninstall:
./uninstall.sh
uninstall.bat
```

All wrapper scripts forward flags, e.g. `./install.sh --only skills` or
`install.bat --local`.

## Use

Via npx (no install):

```bash
npx cc-arch-hands install                          # global (default): ~/.claude/{commands,agents,skills,cah-bin}
npx cc-arch-hands install --local                  # local: <cwd>/.claude/... (must already exist); bins still go global
npx cc-arch-hands install --cwd /path/to/project   # local at a specific path; bins still go global
npx cc-arch-hands install --commands               # install only the per-model slash-commands
npx cc-arch-hands install --old-models             # default set, plus the older model generations
npx cc-arch-hands replace-old off                  # later installs keep the older ones (on: remove them)
npx cc-arch-hands install --codex-agents           # optional: install only Codex agents into ~/.codex/agents
npx cc-arch-hands install --codex-skills           # optional: install Codex skills into ~/.codex/skills
npx cc-arch-hands install --omp-agents             # optional: global OMP agents + agent-tag rule
npx cc-arch-hands install --omp-commands           # optional: all OMP workflow commands + runtime
npx cc-arch-hands install --omp                    # optional: all supported OMP agents, rule, commands and runtime
npx cc-arch-hands install --opencode-agents        # optional: 46 OpenCode subagents + AGENTS.md tag rule
npx cc-arch-hands install --opencode-skills        # optional: nine OpenCode skills (auto-adds the plugin runtime class)
npx cc-arch-hands install --opencode-commands      # optional: nine OpenCode commands + babysit plugin runtime
npx cc-arch-hands install --opencode               # optional: all OpenCode artifacts

# --only takes install classes, individual skill names, or any mix.
npx cc-arch-hands install --only skills                       # all 17 skills
npx cc-arch-hands install --only commands                     # all per-model slash-commands
npx cc-arch-hands install --only codex-agents                 # all Codex agents into ~/.codex/agents (opt-in)
npx cc-arch-hands install --only codex-skills                 # Codex skills into ~/.codex/skills (opt-in)
npx cc-arch-hands install --only omp-agents                   # OMP agents + APPEND_SYSTEM.md rule (opt-in)
npx cc-arch-hands install --only omp-commands                 # nine OMP workflow commands + runtime (opt-in)
npx cc-arch-hands install --only bins                         # companion bins (cah-status, cah-stamp,
                                                    #   cah-checkpoint-hint (legacy), cah-status-probe, cah-rewake, cah-nobg,
                                                    #   + shared lib leaves: transcript-stats.js,
                                                    #     update-check.js, proxy-model.js, rate-limits-cache.js,
                                                    #     lease-lock.js, marker-capacity-ops.js,
                                                    #     fs-atomic-publication.js, marker-capacity-stage.js,
                                                    #     marker-capacity-recovery.js,
                                                    #     marker-state.js, fsutil.js,
                                                    #     fs-atomic-identity.js, lease-clock.js, stale-temps.js, fs-atomic.js,
                                                    #     sentinel.js)

# One example per skill (every installable artefact has its own line).
# clock, rewake and nobg auto-pull `bins` with a notice; ccheckpoint-watch and the two
# idle skills auto-pull the checkpoint-watch skill, whose folder carries the mod.
npx cc-arch-hands install --only repo-sight
npx cc-arch-hands install --only babysit
npx cc-arch-hands install --only babygoal
npx cc-arch-hands install --only task
npx cc-arch-hands install --only checkpoint
npx cc-arch-hands install --only ccheckpoint
npx cc-arch-hands install --only checkpoint-prune
npx cc-arch-hands install --only resume
npx cc-arch-hands install --only triage
npx cc-arch-hands install --only checkpoint-watch             # skill + the checkpoint-watch mod
npx cc-arch-hands install --only ccheckpoint-watch            # auto-pulls checkpoint-watch
npx cc-arch-hands install --only checkpoint-idle              # auto-pulls checkpoint-watch
npx cc-arch-hands install --only ccheckpoint-idle             # auto-pulls checkpoint-watch
npx cc-arch-hands install --only nobg                         # auto-pulls bins
npx cc-arch-hands install --only clock                        # auto-pulls bins
npx cc-arch-hands install --only rewake                       # auto-pulls bins
npx cc-arch-hands install --only research                     # skill + the dump-result MCP server

# Comma-separated combos work as expected.
npx cc-arch-hands install --only clock,rewake                 # two skills (auto-pulls bins once)
npx cc-arch-hands install --only babysit,babygoal,task        # task-list trio
npx cc-arch-hands install --only commands,clock               # mix class + skill name

# reinstall and uninstall accept the same --only selector.
# reinstall does uninstall + install with the same args, so subset is honoured.
# uninstall is explicit-only — it never auto-pulls deps (so you can drop
# clock without losing the bins that rewake needs).
npx cc-arch-hands reinstall --only clock                      # uninstall + install of just the clock skill
npx cc-arch-hands reinstall --commands                        # reinstall only the per-model slash-commands
npx cc-arch-hands reinstall --codex-agents                    # reinstall only Codex agents
npx cc-arch-hands reinstall --codex-skills                    # reinstall only Codex skills
npx cc-arch-hands uninstall                                   # remove Claude files; keeps shared bins
npx cc-arch-hands uninstall --only bins                       # remove shared bins globally (warning shown)
npx cc-arch-hands uninstall --only agents                     # remove only Claude agents
npx cc-arch-hands uninstall --commands                        # remove only the per-model slash-commands
npx cc-arch-hands uninstall --codex-agents                    # remove only Codex agents
npx cc-arch-hands uninstall --codex-skills                    # remove only Codex skills
npx cc-arch-hands uninstall --only clock                      # remove only the clock skill, keep bins
npx cc-arch-hands uninstall --opencode                        # remove all OpenCode artifacts
npx cc-arch-hands list --json --opencode                      # only OpenCode kinds (agents, rule, commands, skills, runtime)
npx cc-arch-hands doctor --opencode                           # health gate over OpenCode artifacts only

npx cc-arch-hands list                             # tabular: NAME | KIND | STATE (mine, legacy, foreign, missing, incomplete)
npx cc-arch-hands list --json                      # NDJSON for scripting
npx cc-arch-hands doctor                           # condensed health verdict (incomplete counts as missing)
npx cc-arch-hands version                          # version + counts
npx cc-arch-hands models --json                    # manifest as one JSON line: Claude and Codex aliases, context windows, Codex efforts

npx cc-arch-hands probe statusline start           # diagnostic: capture raw statusLine envelope
npx cc-arch-hands probe statusline stop            # restore + print captured envelope
npx cc-arch-hands probe statusline status          # is the probe armed?

npx cc-arch-hands rewake on                         # wake sessions an API error cut off (global + ccgp profiles)
npx cc-arch-hands clock on                          # statusLine + chat stamps (global + ccgp profiles)
npx cc-arch-hands clock on --force                  # replace another tool's statusLine (the old one is printed)
npx cc-arch-hands clock on --cwd .                  # only this project
npx cc-arch-hands clock status                      # what is on, and where
npx cc-arch-hands clock off                         # remove our statusLine and hooks only
npx cc-arch-hands nobg on                           # deny detached shell jobs (global + ccgp profiles)
npx cc-arch-hands nobg on --cwd .                   # only this project
npx cc-arch-hands nobg status                       # where it is on
npx cc-arch-hands nobg off                          # remove our hook only
npx cc-arch-hands rewake on --cwd .                 # only this project
npx cc-arch-hands rewake status                     # where it is on, last logged events
npx cc-arch-hands rewake off                        # remove our hooks only
```

`cah probe statusline` atomically rewires `settings.statusLine` to a
capturing bin and backs up the original. `stop` restores the original and
prints the parsed envelope so you can see exactly which fields Claude Code
delivers on your account (e.g. whether `rate_limits.five_hour.resets_at` is
populated). No manual `settings.json` edits. It rewires only `~/.claude/settings.json`,
not a ccgp profile's: probe from a session that runs there.

For intermittent context-meter gaps, the normal renderer also supports an
opt-in, allowlisted `CAH_CONTEXT_TRACE_DIR` capture without replacing the panel
or storing raw envelopes. See [context meter diagnostics](docs/status-context-trace.md)
for activation, recorded fields, bounds, and limitations.

From source (same commands, prefix with `node bin/cah.js`):

```bash
node bin/cah.js install
node bin/cah.js install --templates ./templates  # dev: load from disk instead of embedded
node bin/cah.js list --json
```

## Ownership and safety

Every file `cah` writes carries a sentinel. Claude commands, agents and skills
end with one of three HTML comments (the companion bins carry `// cah-bin:v1`;
the Codex, OMP and OpenCode files have markers of their own):

```
<!-- cah-model-command:v1 -->
<!-- cah-model-agent:v1 -->
<!-- cah-skill:v1 -->
```

A file under `.claude/{commands,agents,skills}/` is recognised as
**ours** if it contains any of these. Files without a recognised marker
are foreign — `cah` never overwrites or deletes them, only logs a
warning.

Managed skill writes and removals also reject malformed paths, links, and
changed parent-directory identities. This is a portable same-user concurrency
check, not a security boundary against another same-UID process: because Node
core has no portable `openat`-style anchored operation, callers must not
replace managed ancestors while an install or uninstall is running.

### Orphan sweep

When a `{model, effort}` pair or a skill is dropped from `lib/manifest.js`,
the previously installed file would otherwise sit forever in
`~/.claude/`. To prevent that, `cah install` finishes each class with a
**prune** step: any file (or skill directory) that carries our sentinel
but is no longer in the manifest is deleted, and the count is reported
on a `pruned N (orphan)` tail. Foreign files are never touched by the
prune step.

### Migration from `crush claude-init`

Per-model commands and agents used to ship inside the crush fork under
the older `crush-*` sentinels:

```
<!-- crush-model-command:v1 -->
<!-- crush-model-agent:v1 -->
```

`cah` recognises both families as "ours" and migrates legacy files on
the next `cah install` (overwritten and re-stamped with the new
sentinel). `cah uninstall` removes either family.

The legacy `<!-- crush-slash-command:v1 -->` marker (the `/crush`
slash-command body) is intentionally **not** in this set — `cah` neither
installs nor removes `/crush`. That's still owned by the crush fork's
`claude-init` command.

## Layout

```
cc-arch-hands/
├── bin/cah.js                   # CLI entry point (#!/usr/bin/env node)
├── bin/cah-checkpoint-hint.js   # Stop-hook bin: emits the 90% [hint] (#!/usr/bin/env node)
├── bin/cah-status.js            # statusLine bin: model · ctx% + 5h/wk on Pro/Max (#!/usr/bin/env node)
├── bin/cah-stamp.js             # Stop+PostToolUse bin: chat audit-trail line (#!/usr/bin/env node)
├── bin/cah-status-probe.js      # diagnostic statusLine bin used by `cah probe statusline`
├── bin/cah-rewake.js            # StopFailure/Stop hook bin: wake a session an API error cut off
├── bin/cah-nobg.js              # PreToolUse Bash hook bin: deny a command that detaches a job
├── lib/
│   ├── cli.js                   # dispatch, arg parsing (node:util parseArgs), --only resolver
│   ├── old-models.js            # which generations a directory gets; `replaceOldModels` in ~/.claude/cah.json
│   ├── cli-replace-old.js       # `cah replace-old on|off|status`
│   ├── manifest.js              # AllModelCommands (77 definitions), AllCodexAgents (65), AllSkills (17), SkillDeps, SkillSkillDeps
│   ├── codex-model-specs.js     # generated by `npm run sync:codex`: Codex context windows + accepted efforts
│   ├── cli-info.js              # `cah version` and `cah models --json`
│   ├── sentinel.js              # new + legacy markers, ownership classifier
│   ├── scope.js                 # global vs local target dir resolution
│   ├── templates.js             # bundled / disk template abstraction + shared includes
│   ├── fsutil.js                # readFileMaybe + orphan-prune helpers
│   ├── fs-atomic-identity.js    # exact filesystem identity and snapshot helpers
│   ├── fs-atomic-publication.js # generation-fenced no-overwrite publication
│   ├── marker-capacity-ops.js    # durable capacity transitions and victim CAS
│   ├── marker-capacity-stage.js  # bounded marker transaction staging/recovery
│   ├── marker-capacity-recovery.js # generation-aware transaction retirement/recovery
│   ├── fs-atomic.js             # atomic publication, identity, quarantine helpers
│   ├── settings-file.js         # read, render and lock-edit one settings.json (keeps indent and line ends)
│   ├── sentinel-hooks.js        # add/update/remove a sentinel-tagged hook set in a settings.json (lock + CAS)
│   ├── nobg.js                  # the cah-nobg PreToolUse hook in a settings.json
│   ├── cli-hook-command.js      # shared body of `cah nobg`, `cah rewake` and `cah clock`
│   ├── clock.js, cli-clock.js   # `cah clock on|off|status`: statusLine + stamp hooks in one write
│   ├── cli-nobg.js              # `cah nobg on|off|status` (global + ccgp profiles, or one project)
│   ├── transcript-stats.js      # shared: stats, formatStatusLine, makeBar, reset formatters
│   ├── leaf-installer.js        # flat-directory installer shared by the single-file artefacts below and the Codex/OMP/OpenCode agents
│   ├── commands.js              # render + install + remove (67 .md bodies)
│   ├── agents.js                # render + install + remove (67 .md bodies)
│   ├── skills.js                # mirror templates/skills/<n>/ tree, optional subset
│   ├── codex-skills.js          # optional Codex skill installation
│   ├── codex-mcp-config.js      # marked [mcp_servers.cli-run] block in Codex config.toml
│   ├── binstall.js              # copy companion bins into ~/.claude/cah-bin/ (// cah-bin:v1)
│   ├── probe.js                 # enable/disable cah-status-probe via settings.json edits
│   ├── rewake.js                # add/remove the cah-rewake hooks in a settings.json
│   ├── cli-rewake.js            # `cah rewake on|off|status` (global + ccgp profiles, or one project)
│   ├── checkpoint-watch.js      # turn the checkpoint-watch mod on/off in one project's settings.local.json
│   ├── cli-checkpoint-watch.js  # `cah checkpoint-watch on [--commit]|off|status`
│   ├── checkpoint-idle.js, cli-checkpoint-idle.js  # the silence cycle: `cah checkpoint-idle on|off|status`
│   ├── ccgp-profiles.js         # ccgp profile folders and CLAUDE_CONFIG_DIR that a global install also covers
│   ├── marked-section.js        # one marker-delimited block in a user file (Codex AGENTS.md, OMP APPEND_SYSTEM.md)
│   ├── lease-lock.js, settings-lock.js  # directory leases and the shared settings.json lock
│   └── …                        # CLAUDE.md lists every file
├── templates/
│   ├── skills/                  # Claude Code skill templates
│   │   ├── <name>/SKILL.md
│   │   ├── checkpoint-watch/hooks/  # the checkpoint-watch mod (engine.mjs + register.mjs)
│   │   └── research/scripts/        # the dump-result MCP server (mcp-server.mjs) beside .mcp.json
│   ├── shared/                  # harness-neutral fragments pulled in by {{include:<name>}}
│   ├── codex-skills/            # cli-run, checkpoint, ccheckpoint, resume
│   ├── omp-commands/ opencode-commands/ opencode-skills/ opencode-runtime/  # OMP and OpenCode workflow texts and runtime
├── test/
│   ├── installer.test.js        # installer tests (node:test + node:assert)
│   ├── cli.test.js              # CLI layer tests (scope, parseOnly, resolveDeps, --only subset)
│   ├── binstall.test.js         # bin-copy / prune / sentinel / resolveBinDir tests
│   ├── clock.test.js            # cah-status bin tests
│   ├── clock-settings.test.js   # `cah clock` settings wiring
│   ├── unmarked-entries.test.js # our settings entries are recognised without their marker keys
│   ├── stamp.test.js            # cah-stamp bin tests (incl. throttle, rate_limits cache)
│   ├── transcript-stats.test.js # transcript-stats helper unit tests (incl. makeBar)
│   ├── checkpoint-hint.test.js  # cah-checkpoint-hint bin tests
│   ├── probe.test.js            # lib/probe.js enable/disable/readLog tests
│   ├── rewake.test.js           # cah-rewake bin + `cah rewake` settings wiring
│   ├── nobg.test.js             # cah-nobg detection + `cah nobg` settings wiring
│   ├── research-mcp.test.js     # the dump-result MCP server driven over stdio
│   ├── research-install.test.js # the research skill tree and its install/update/reinstall/uninstall life cycle
│   ├── checkpoint-watch.test.js # checkpoint-watch mod engine (fake $), settings wiring, `cah checkpoint-watch`
│   └── …                        # one file per feature; `npm test` runs them all
├── .github/workflows/ci.yml    # CI: licenses, mod validation, npm test on 3 OS (Node 24)
├── install.sh / install.bat     # quick install wrappers
├── reinstall.sh / reinstall.bat # uninstall + install
├── uninstall.sh / uninstall.bat # quick uninstall wrappers
├── LICENSE-MIT                  # MIT license
├── LICENSE-APACHE               # Apache 2.0 license
└── package.json
```

The <!--gen:count:model-commands-->77<!--/gen--> model definitions render
<!--gen:count:model-bodies-->154<!--/gen--> command+agent bodies, which are
**rendered parametrically** at install time from `AllModelCommands`, not stored
as nearly-identical files. Adding a new `{model, effort}` pair = one object in
`lib/manifest.js`.

Skills are static directory trees, mirrored verbatim, so authoring a
new skill = drop a directory under `templates/skills/` and append its
name to `AllSkills`.

## Development

```bash
# Edit a template without rebuilding:
node bin/cah.js install --templates ./templates --only skills --cwd /tmp/sandbox

# Run the test suite:
npm test

# Before a release, regenerate what derives from the manifest:
npm run gen:docs      # README tables and counts
npm run sync:codex    # lib/codex-model-specs.js from `codex debug models` (needs Codex installed)
```

`sync:codex` rewrites the Codex context windows and accepted efforts, then exits 1 if an agent in `lib/manifest.js` uses an effort the model rejects or a model accepts an effort no agent covers. Alias names are not invented: add or remove that entry by hand. `npm run sync:codex:check` only compares. `npm test` runs the same comparison when Codex is installed and skips it otherwise.

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE), at your option.
