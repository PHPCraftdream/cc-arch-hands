## Launch folder only

A checkpoint is written, read and committed in the folder the harness was started in, the launch folder `<root>`, and nowhere else: not in the folder the work happens in, not in another or a nested repository, not in the parent repository of a worktree, not in a folder a shell has moved to with `cd`. `<root>` is, in this order:

1. The path after `--root` in the arguments (`--root "<path>"`), when there is one. An automation that knows the launch folder passes it, as the checkpoint-watch mod does; it wins over everything below. Never take `--root` for part of a checkpoint name.
2. Otherwise the working directory the harness reported when the session started (the "Primary working directory" of the environment, the `<cwd>` of the environment context). A harness may move that directory after a shell `cd` (a note such as `working directory: X (was Y)`): then the launch folder is the one the session began in, not the current one. If you cannot tell which it was, use the reported directory and name it in your report.

It may be the folder of the work or not: never take it from the shell's current directory, and never `cd` for a checkpoint. Run every Git command as `git -C "<root>" …` and write the file by absolute path with the file tools (create the directory if missing). First check:

```bash
git -C "<root>" rev-parse --is-inside-work-tree
```

- Fails or does not print `true` → the launch folder is not inside a Git work tree: refuse and stop.
- The checkpoint directory is `<root>/docs/checkpoints/`. Never fall back to a home-directory path, another folder or any other path shared across projects/agents.
- A refused write into it → report the refusal and stop. Never work around it (no `cd`, `GIT_DIR`, `GIT_WORK_TREE`, wrapper scripts or another tool).
- The repo state is described from the launch folder: `git -C "<root>" status --short` and `git -C "<root>" log --oneline -5`; then `git -C "<root>" worktree list --porcelain` (every worktree with its branch and HEAD) and, for each other worktree, `git -C <folder> status --short` and its last commit. Say what is being done in each worktree and which one is the launch folder. A refused read of another folder → record it as "not readable from this session" and go on.

### Reading checkpoints

Read `<root>/docs/checkpoints/` only. A checkpoint kept in any other folder is not listed.
