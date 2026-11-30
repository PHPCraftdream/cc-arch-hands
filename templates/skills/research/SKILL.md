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
/research @agent-Explore list every place that reads settings.local.json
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
2. Before your final reply, call the `dump_result` tool of the `dump-result` MCP server yourself, exactly once, for your report. Its full name is `mcp__plugin_cah-research_dump-result__dump_result`; if it is not in your tool list, find it first with ToolSearch (query `dump_result`).
   title - short title; content - the full report in Markdown.
   Report structure: Key points; Details (with file:line or URL references); Not verified; Next steps.
   Never write the report with Write, Edit or Bash.
3. On success, reply with the task id, the path from the tool's `Saved:` answer and up to 5 lines of key points. Never give a path the tool did not return, and do not paste the whole report.
4. If the tool is missing or returns an error, say why and return the full report as text so the coordinator can save it. Never claim a file was written.
```

### 4. Result

Check every agent that finished, one by one:

1. Its reply contains a `docs/research/...` path: that is its saved report. Do not
   save it again.
2. Its reply holds findings but no path: call `dump_result` yourself (load it with
   ToolSearch, query `dump_result`, if needed), passing the reply text as
   `content`, a fitting `title`, and a first line naming the author (`Prepared by
   <agent>, saved by the coordinator`). If the tool is not there either: say the
   `dump-result` MCP server is not connected (check `/mcp`, then run
   `/reload-plugins`; a skill installed during the session may need a restart) and
   print the report as text.
3. Its reply holds only a status or an error and no findings: that is not a
   report. Do not save it; say so.
4. Each agent that produced findings ends with exactly one saved report. Before
   replying, list agent and path for all of them.
5. An agent that works from earlier reports (a synthesis) is given their actual
   paths, as the tool returned them or as you saved them, never a path promised
   for later.
6. `TaskUpdate` each task to `completed`.
7. Reply to the user: the file paths, 3-5 lines of key points, the agents' caveats.

## The dump file

`dump_result` writes `docs/research/<YYYYMMDD-HHMMSS>-<title slug>.md` under the
project root (`CLAUDE_PROJECT_DIR`) and returns `Saved: <path> (<bytes> bytes)`.
It never replaces an existing file unless `overwrite` is `true`, and `filename`
takes a bare name (letters, digits, `.`, `_`, `-`, space; no directories). The
`title` becomes the H1 unless the content already starts with one.

## Important

- The block in step 3 goes into the prompt of every agent the run launches, not
  only the first one. Do not rely on an agent reading this skill.
- The tool is deferred in some sessions: when a call fails because the tool is
  unknown, load it with ToolSearch (query `dump_result`) and call it again.
- Never write a dump with the file tools or a shell: the server is the one place
  that keeps names safe and files from being overwritten.
- The skill is manual only (`disable-model-invocation`): never run it without the
  user typing `/research`.
