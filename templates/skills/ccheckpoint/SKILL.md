---
name: ccheckpoint
description: "Same as /checkpoint (checkpoint kept in the folder the harness was started in), plus a local commit of just the checkpoint file it writes."
---

# ccheckpoint

Run `/checkpoint` with the same argument, then commit only the file it wrote,
with ordinary Git commands. Never push.

## Usage

```
/ccheckpoint
/ccheckpoint pre-refactor
```

## Behavior

1. Invoke `Skill('checkpoint', <the same argument, or none>)`. If it refused
   (not a Git work tree), relay that and stop: nothing to commit. It writes
   into the launch folder, the folder the harness was started in; never enter
   another folder or worktree for this.
2. Take the basename of the reported path, as data. It must match
   `^[a-z0-9]+(?:-[a-z0-9]+)*\.md$` and the file must be
   `<folder>/docs/checkpoints/<basename>`, with `<folder>` the launch folder
   `/checkpoint` used. Its stem is `NAME`.
3. Commit only that file in `<folder>`: separate short Bash calls, `NAME`
   replaced by the stem, `<folder>` by its absolute path (quoted). `-C` runs
   Git there whatever the shell's current directory, and the path is relative
   to `<folder>`:

   ```bash
   git -C "<folder>" status --porcelain -- docs/checkpoints/NAME.md
   git -C "<folder>" add -- docs/checkpoints/NAME.md
   git -C "<folder>" commit --only -m 'checkpoint: NAME' -- docs/checkpoints/NAME.md
   git -C "<folder>" rev-parse --short HEAD
   ```

   - Empty `git status` output → the file already matches `HEAD`: report
     "unchanged" and stop (success).
   - `git add` says the path is ignored → report "not committed:
     docs/checkpoints/ is ignored". Never use `git add -f`.
   - Add the active commit-attribution trailers with an extra `-m`.
   - The commit lands on the branch checked out in `<folder>`; say which
     branch that is in the report.
   - The harness refuses `git -C` → report "not committed: the harness
     refused Git in `<folder>`" and stop. The checkpoint is already
     written. Never work around the refusal (`cd`, `GIT_DIR`,
     `GIT_WORK_TREE`, wrapper scripts).
   - `git commit --only` commits just this path; everything else stays staged
     as it was.

## Errors

- A failure caused by how you typed the command (quoting, a wrong path, a
  missing argument) is yours to fix: correct the command and run it again.
  Don't end the turn on a failure an ordinary Git command can still fix.
- Stop and report (quoting Git) only a real blocker for the user: a merge,
  rebase, cherry-pick or revert in progress, another process holding
  `index.lock`, a failing commit hook, or a denied permission.
- Never remove a lock you did not create, never bypass hooks (`--no-verify`),
  never reset, restore or discard anything.
- Do not use `git commit-tree`, `git update-ref`, a custom `GIT_INDEX_FILE`,
  hand-made lock files or a generated multi-line script.

## Important

- Never stage or commit any other file. Never push. Never launch sub-agents.
- Finish with the checkpoint's absolute path and the commit SHA (or
  "unchanged", or the blocker). The checkpoint stays valid without a commit.
- `/checkpoint`'s Important rules still apply.
