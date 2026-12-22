---
name: clock
description: "Install a Claude Code statusLine with model, context-window usage and, for Pro/Max, 5-hour and weekly quota use with reset times, plus a chat-stamp hook (`cah-stamp`, Stop and PostToolUse) that prints an `HH:MM:SS · model · X% · 5h N% · wk N%` audit line after every tool call. Refreshes every 60 s and on each turn. Default global (~/.claude/settings.json plus every ccgp profile); `--here` for this project, `--off` to remove, `--status` to inspect."
---

# clock

Install (or remove, or inspect) three Claude Code settings entries:

1. A **`statusLine`** entry at the bottom of the terminal showing the active
   model, context-window usage, and (for Pro/Max subscribers) the **5-hour**
   and **weekly** quota use with reset times:
   `<model> [effort] · X% (Nk/Mk) · 5h N% →1h 23m · wk N% →sat 27.06 16:19`
   (weekday names in English; `CAH_LOCALE=<BCP 47 tag>` in the environment
   Claude Code runs in switches the language). The 5h/wk
   parts only appear after the first API response of the session, and are
   omitted entirely on accounts where Claude Code does not deliver
   `rate_limits` in the statusLine envelope. If `five_hour` is briefly absent
   in a Claude session, its last percentage from that same session is reused for
   up to 5 minutes only while its reset is still in the future. Codex models and
   other sessions never inherit that 5h meter; older/expired observations are
   omitted. Refreshes every **60 seconds** (`refreshInterval: 60`) AND on each
   assistant turn boundary, so the bar
   stays live even during long, quiet stretches. The 60s default sits well
   above Windows Node cold-start (1–3s), so the harness never cancels an
   in-flight script — avoid sub-second tickers, those cause the bar to
   intermittently disappear. The clock face was dropped from this line —
   the chat audit-trail Stop/PostToolUse hook (`cah-stamp`) carries the
   timestamp instead.

   For a zero streaming placeholder the last positive measurement of the same
   model from the standard transcript is kept, without extra labels; it never
   crosses a compaction boundary. With `current_usage: null` or no suitable
   measurement the context block is hidden for the moment, never shown as a
   false `0%`; the model name and any quota stay.

   The context window for the bar and the chat stamp is
   `min(Claude Code's window, CLAUDE_CODE_AUTO_COMPACT_WINDOW)` when that
   variable holds an integer from 100000 to 1000000; without a valid variable
   the window is unchanged. With `922000` the bar shows `922k`, not `1M`. It is
   not the exact compaction threshold: the reply reserve and settings may
   compact earlier. The same limit applies to the checkpoint hint.

   The figures come from Claude Code's own data, the statusLine envelope and
   the transcript. The bar never asks a proxy and needs no special variables or
   endpoints. When `rate_limits` is absent (a custom gateway, say), quotas are
   not shown: they cannot be derived from context usage.

2. A **chat-stamp hook** (`cah-stamp`) installed on **BOTH** `Stop` AND
   `PostToolUse`. It emits an `HH:MM:SS · model · X% · 5h N% · wk N%` line as a
   `systemMessage` into the chat scrollback, both after every tool call AND at
   end of turn. This gives a fine-grained, timestamped audit trail: going back
   through the conversation you can see when each tool fired and how the
   context / 5h / weekly counters were rising at that moment. `cah-stamp` reads
   the rate_limits from a small state file that `cah-status` writes (the Stop
   and PostToolUse envelopes don't carry rate_limits themselves).

## Usage

```
/clock              # enable in ~/.claude/settings.json and every ccgp profile (recommended)
/clock --here       # enable only in <cwd>/.claude/settings.json
/clock --off        # remove (add --here for the project file)
/clock --status     # show what is enabled and where
```

## Behavior

The work is done by the `cah clock` command; run one Bash call and report its
output verbatim:

| Argument            | Command                                |
|---------------------|----------------------------------------|
| (none)              | `cah clock on`                         |
| `--here`            | `cah clock on --cwd "<cwd>"`           |
| `--off`             | `cah clock off`                        |
| `--off --here`      | `cah clock off --cwd "<cwd>"`          |
| `--status`          | `cah clock status`                     |
| `--status --here`   | `cah clock status --cwd "<cwd>"`       |

`<cwd>` is the launch folder: the working directory the harness reports for the session, never a shell's current directory after a `cd`. If `cah` is not on `PATH`, run the
same arguments through `npx -y cc-arch-hands clock …`. If the command says a
bin is missing, run `cah install --only bins` (or `npx -y cc-arch-hands install
--only bins`) once and repeat the command.

**A statusLine of another tool.** `cah clock on` writes nothing to a file whose
`statusLine` is not ours: it says so, prints that entry and exits 1. Ask the
user whether to replace it. Only after a yes, run the same command with
`--force` after `on`, and show the user the replaced entry it prints, so they
can put it back. Never use `--force` without that answer.

**A running probe.** If the command says `cah probe statusline` is running,
tell the user; run `cah probe statusline stop` only when they agree, then repeat.

`status` names three pieces per file (`statusLine`, `Stop`, `PostToolUse`):
`enabled`, `stale` (ours but outdated; `cah clock on` updates it), `disabled`,
and for `statusLine` also `foreign` (another tool's) or `probe`.

The refresh interval is 60 s; `CAH_STATUSLINE_REFRESH_MS=<milliseconds>` in the
environment of `cah clock on` changes it (rounded up to seconds, at least 5).

## Important

- Never edit `settings.json` by hand for this skill: `cah clock` takes the
  shared settings lock, writes the statusLine and both hooks in one step, keeps
  every hook that is not its own (sentinels `cah-status:v1` and `cah-hook:v1`,
  `cah-name: clock`), refuses invalid JSON, and refuses to overwrite a file that
  changed while it worked.
- A running session may keep the hooks it loaded at start: if `/hooks` does not
  list them, restart that session.
- Any other exit 1 or 2 from the command: report its message; do not retry with
  other flags.
