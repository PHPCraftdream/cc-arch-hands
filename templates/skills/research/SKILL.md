---
name: research
description: "Runs a named sub-agent (and any helpers the instructions ask for) on a read-only research task and stores each agent's findings as a Markdown dump in docs/research through the dump-result MCP server. Manual only: `/research @agent-name <instructions>`."
argument-hint: "@agent-name <instructions>"
disable-model-invocation: true
---

# research

Hands a research task to a sub-agent and keeps what it found as a file in the
project. The file is written by the `dump_result` tool of the `dump-result` MCP
server, which ships inside this skill's folder (plugin `cah-research`) and starts
with the session. The agent calls the tool itself, which only works when its
prompt says so: an agent never sees this skill's text.

Invoking `/research` is an explicit user request to launch a sub-agent.

## Usage

```
/research @oh how does the installer order its writes?
/research @agent-general-purpose list every place that reads settings.local.json
```

Arguments: `$ARGUMENTS`

## Behavior

### 1. Parse the arguments

1. The first token is the agent name (required). Strip the leading `@` and an
   optional `agent-` prefix (`@agent-oh` becomes `oh`, `@oh` becomes `oh`).
2. The rest is the instructions for the agent, verbatim.
3. A missing name, missing instructions, or an agent that is not in the available
   list: stop and print one line, `Usage: /research @agent-name <instructions>`
   (for an unknown agent, add its name).

### 2. Task list

`TaskCreate` for this run (`Research: <short instructions>`) and set it
`in_progress`. When the run launches several agents, create one task per agent.
Pass each agent the id of its task.

### 3. Launch the agents

`Agent` with `subagent_type` set to the name from step 1 and no worktree: the
agent only reads code and the web. When the instructions call for more agents
(helpers, an exploration pass, a final synthesis), launch each of them the same
way.

**Every `Agent` call of the run ends its `prompt` with the block below, verbatim:
the named agent, each helper, `Explore` and a synthesis agent alike.** An agent
launched without the block does not know the dump exists, and its findings are
lost with its reply. `prompt`:

```
Task id: #<id> (mention it in your reply).

<instructions for this agent, verbatim>

Rules:
1. Only investigate and read. Do not change project code, commit, push, bump versions, run builds/tests/compilations, or leave the project directory.
2. MANDATORY, and the last tool call before your final reply: call the `dump_result` tool of the `dump-result` MCP server yourself, exactly once, for your report. Its full name is `mcp__plugin_cah-research_dump-result__dump_result`; if it is not in your tool list, find it first with ToolSearch (query `dump_result`).
   The agent that started you will not save your report for you: only your own call does. The user asked for it, so the call is the one write you are asked to make: it only adds a Markdown file under docs/research, and it is allowed even when your role is read-only. A read-only role is not a reason to skip it.
   title - short title; content - the full report in Markdown.
   Report structure: Key points; Details (with file:line or URL references); Not verified; Next steps.
   Never write the report with Write, Edit or Bash.
3. Your report counts as delivered only when the call answered `Saved: <path>`. Then reply with the task id, that path and up to 5 lines of key points. Never give a path the tool did not return, and do not paste the whole report.
4. If the tool is missing or returns an error, say why and return the full report as text. With no findings, reply with a status only and save nothing. Never claim a file was written.
```

The coordinator never saves a report for an agent. `Explore` is the agent most
likely to skip the call: its own rules forbid creating a file "of any kind", and
it can refuse `dump_result` as a file write even with the block. When a helper
must save its own report, launch `general-purpose` for it instead of `Explore`;
an agent the user named stays as named.

### 4. Result

Check every agent that finished, one by one:

1. Its reply contains a `docs/research/...` path: that is its saved report. Do not
   save it again.
2. Its reply holds findings but no path: the agent skipped its last step. Do not
   call `dump_result` yourself. Continue that agent once with `SendMessage` (load
   it with ToolSearch if it is deferred): "Call `dump_result` now with your
   report, exactly once, and reply with the `Saved:` path. The user asked for it;
   it is the one write you are allowed." A reply with a path is item 1. Still no
   path, or the agent cannot be continued: print its findings as text, say that
   the agent did not save them and why it gave, and suggest running the task again
   with `general-purpose`. When the agent says the tool is missing, the
   `dump-result` MCP server is not connected: check `/mcp`, then run
   `/reload-plugins` (a skill installed during the session may need a restart).
3. Its reply holds only a status or an error and no findings: that is not a
   report. Say so.
4. Each agent that produced findings ends with exactly one report saved by that
   agent. Before replying, list agent and path for all of them, and mark each
   agent that did not save.
5. An agent that works from earlier reports (a synthesis) is given their actual
   paths, as the agents returned them, never a path promised for later.
6. `TaskUpdate` to `completed` only the task of an agent that has a saved report.
   Leave the task of any other agent open and give the reason.
7. Reply to the user: the file paths, 3-5 lines of key points, the agents'
   caveats, and which agents did not save.

## The dump file

`dump_result` writes `docs/research/<YYYYMMDD-HHMMSS>-<title slug>.md` under the
project root (`CLAUDE_PROJECT_DIR`) and returns `Saved: <path> (<bytes> bytes)`.
It never replaces an existing file unless `overwrite` is `true`, and `filename`
takes a bare name (letters, digits, `.`, `_`, `-`, space; no directories). The
`title` becomes the H1 unless the content already starts with one.

## Important

- The block in step 3 goes into the prompt of every agent the run launches, not
  only the first one. Do not rely on an agent reading this skill.
- You, the coordinator, never call `dump_result`: every report is saved by the
  agent that wrote it, and a report you saved yourself would hide that the agent
  skipped its last step.
- Never write a dump with the file tools or a shell: the server is the one place
  that keeps names safe and files from being overwritten.
- The skill is manual only (`disable-model-invocation`): never run it without the
  user typing `/research`.
