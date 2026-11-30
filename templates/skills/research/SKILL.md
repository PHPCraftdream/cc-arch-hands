---
name: research
description: "Runs a named sub-agent on a read-only research task and stores its findings as a Markdown dump in docs/research through the dump-result MCP server. Manual only: `/research @agent-name <instructions>`."
argument-hint: "@agent-name <instructions>"
disable-model-invocation: true
---

# research

Hands a research task to a sub-agent and keeps what it found as a file in the
project. The file is written by the `dump_result` tool of the `dump-result` MCP
server, which ships inside this skill's folder (plugin `cah-research`) and starts
with the session.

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
`in_progress`. Pass its id to the agent.

### 3. Launch the agent

`Agent` with `subagent_type` set to the name from step 1 and no worktree: the
agent only reads code and the web. `prompt`:

```
Task id: #<id> (mention it in your reply).

<user instructions verbatim>

Rules:
1. Only investigate and read. Do not change project code, commit, push, bump versions, run builds/tests/compilations, or leave the project directory.
2. When done, call the `dump_result` tool of the `dump-result` MCP server exactly once. If its schema is not loaded, load it first with ToolSearch (query `dump_result`).
   title - short title; content - the full dump in Markdown.
   Dump structure: Key points; Details (with file:line or URL references); Not verified; Next steps.
3. Final reply: the path returned by the tool plus up to 5 lines of key points. Do not paste the whole dump.
4. If the tool is missing or returns an error, do not write the file any other way: return the full dump as text.
```

### 4. Result

1. The agent's reply contains a `docs/research/...` path: give the user that path
   and the key points.
2. No path: call `dump_result` yourself (load it with ToolSearch, query
   `dump_result`, if needed), passing the agent's reply text as `content` and a
   fitting `title`. If the tool is not there either: say the `dump-result` MCP
   server is not connected (check `/mcp`, then run `/reload-plugins`; a skill
   installed during the session may need a restart) and print the dump as text.
3. `TaskUpdate` to `completed`.
4. Reply to the user: the file path, 3-5 lines of key points, the agent's caveats.

## The dump file

`dump_result` writes `docs/research/<YYYYMMDD-HHMMSS>-<title slug>.md` under the
project root (`CLAUDE_PROJECT_DIR`) and returns `Saved: <path> (<bytes> bytes)`.
It never replaces an existing file unless `overwrite` is `true`, and `filename`
takes a bare name (letters, digits, `.`, `_`, `-`, space; no directories). The
`title` becomes the H1 unless the content already starts with one.

## Important

- The tool is deferred in some sessions: when a call fails because the tool is
  unknown, load it with ToolSearch (query `dump_result`) and call it again.
- Never write the dump with the file tools or a shell: the server is the one
  place that keeps names safe and files from being overwritten.
- The skill is manual only (`disable-model-invocation`): never run it without the
  user typing `/research`.
