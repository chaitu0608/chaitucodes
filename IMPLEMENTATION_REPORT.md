# ChaituCodes orchestration implementation report

## Summary

Implemented durable mission recovery, explicit interrupted-task handling, per-task workspace copies for parallel edits, and shared local-process concurrency coordination in the existing CLI. The existing terminal dashboard, provider adapters, task planner, and command entry point remain in place. No hosted inference, paid API call, deployment, or automatic merge was performed.

Repository preparation adds a comprehensive `.gitignore` for environment files, provider credentials, key/certificate material, local mission state, logs, and generated files. Key-shaped values used by three security tests are now assembled at runtime so test coverage does not require committing credential-shaped literals.

## Recovery snapshot

- Pre-change archive: `/private/tmp/chaitucodes-pre-implementation-20261102.tar.gz`
- SHA-256: `9048541c412c9b0580b0e37a8d7233ee457a4217ac34ac9d2898b086f5fd4a40`
- It was created before source edits. The source tree contained no credential-named files or symlinks during the snapshot check. The archive is outside the installed application tree.
- The installed launcher symlink remains unchanged and points to the existing `~/.chaitucodes/chaitucodes.js` entry point.

## Changed files

Modified existing files:

- `chaitucodes.js` — parses global concurrency and isolation/prompt persistence flags; adds mission listing and resume commands.
- `orchestrator/engine.js` — checkpoints mission/task lifecycle; coordinates worker and shared-workspace leases; creates/uses isolated task workspaces; resumes only eligible queued work.
- `orchestrator/scheduler.js` — restores task states and attempts, checkpoints transitions, and treats interrupted work as terminal until explicitly reassigned.
- `orchestrator/worker_runner.js` — tracks child processes against active leases so an orphan worker retains its coordination slot.
- `orchestrator/telemetry_tui.js` — renders the interrupted task state distinctly.
- `ui/help_tour.js` — documents recovery commands and prompt persistence behavior.
- `README.md` — documents mission recovery, workspace isolation, and limits.
- `test/orchestrator/scheduler.test.js` — extends scheduler regression coverage.
- `test/orchestrator/api_worker.test.js` and `test/orchestrator/routing.test.js` — build fake credential fixtures at runtime.

New files:

- `orchestrator/mission_store.js` — versioned durable mission records and atomic task checkpoints.
- `orchestrator/lease_manager.js` — cross-process worker, mission, and shared-workspace leases.
- `orchestrator/workspace_isolator.js` — filtered baseline snapshots and separate task/attempt workspaces.
- `test/orchestrator/mission_store.test.js`
- `test/orchestrator/lease_manager.test.js`
- `test/orchestrator/workspace_isolator.test.js`
- `test/orchestrator/recovery.test.js`
- `test/orchestrator/mission_cli.test.js`
- `IMPLEMENTATION_REPORT.md` — this implementation and verification record.
- `.gitignore` — excludes credentials, local mission state, logs, and generated files.

## Behavior now supported

- Mission state is written under `~/.chaitucodes/state/missions/` with owner-only directory/file permissions. Checkpoints use a temporary file, `fsync`, and atomic rename. They record task IDs/titles, dependencies, assignments, attempts, timestamps, durable statuses, and result metadata. Worker output is represented by hashes/byte counts and usage metadata rather than raw output.
- Raw objective/task prompts are omitted by default. The record stores prompt hashes. `--persist-prompts` opts into retaining prompts that pass the credential-pattern redactor; the flag does not cause detected credential-like prompts to be stored. API secrets and environment values are never copied into mission records.
- Durable states include `QUEUED`, `RUNNING`, `COMPLETED`, `FAILED`, `CANCELLED`, `INTERRUPTED`, and `BLOCKED`. A previously running task is marked `INTERRUPTED` after recovery. Resume never automatically repeats that task or its uncertain external effects.
- `chaitucodes missions` lists saved mission summaries. `chaitucodes resume MISSION_ID` resumes queued work. If prompts were not saved, the command collects missing prompts interactively before starting any task; non-interactive resume fails closed. Failed, cancelled, and interrupted work needs an explicit `R` reassignment in the mission dashboard before retry.
- `--isolated-workers` creates a private baseline copy and a separate workspace per task attempt. It skips credential-named files/directories, `.git`, `.worktrees`, and symlinks that resolve outside the project. The copy is limited to 200,000 files and 2 GiB. Independent edits can execute concurrently; results remain in their task workspaces and are not merged into the project. A dependent task inherits one unambiguous parent workspace; conflicting parent edits stop for manual resolution.
- `--global-concurrency N` (or `CHAITUCODES_GLOBAL_CONCURRENCY`) sets the shared worker cap, default 8 and range 1–32. Atomic lease files coordinate independent ChaituCodes processes using the same state directory. Stale local-process leases are reclaimed; active child processes keep their lease. In the normal shared-project mode, a workspace write lease serializes writers across processes as well as within a process.
- Existing `--budget free-only`, `--confidential`, and `--remote-workers` checks remain fail-closed. Confidential mode cannot be combined with remote workers or free hosted planning; remote workers still require explicit opt-in.

## Verification

- Full test suite: `node --test test/orchestrator/*.test.js` — **48 passed, 0 failed**. This includes the original regression coverage plus deterministic worker fakes for recovery, duplicate execution prevention, atomic checkpoint failure, two isolated concurrent edit workers, dependency handling, cancellation, failed-task propagation, global process concurrency, shared-write serialization, stale lease cleanup, and privacy/budget guards.
- Syntax check: `find . -name '*.js' -print0 | xargs -0 -n1 node --check` — passed.
- CLI smoke checks: `--budget free-only help` passed; `--confidential --remote-workers help` exited with the expected rejection; `missions` listed an empty isolated test home without contacting providers.
- No real worker provider, inference endpoint, or hosted catalog was called for this implementation verification.

## Known limitations

- Coordination is designed for independent processes on one machine that share the same local `~/.chaitucodes/state` directory. It is not a distributed lock service for multiple hosts or unreliable network filesystems.
- Workspace copies scope ordinary worker `cwd` and prevent cooperating workers from editing the same project files concurrently. They are not an OS sandbox: an agent CLI with broad filesystem permissions may still access paths outside its assigned workspace. For untrusted workers, a separately reviewed OS/container sandbox is needed.
- Secret-file filtering uses names and symlink targets; it cannot identify every secret embedded in an ordinary source/config file. Remote providers remain governed by the existing privacy and explicit opt-in guards.
- The mission store does not retain raw worker outputs by default. A task result can be audited by status, assignment, usage, and hash, but not reconstructed as full response text from the checkpoint alone.
- Conflicting dependency workspace changes are not auto-merged. The user must resolve them and reassign work. Isolated workspaces are not automatically applied back to the original project.
- Global concurrency configuration changes are rejected while active mission/worker leases use a different configured cap; wait for those leases to end before changing the cap.

## Next phase: Model Hub UI

Build the Model Hub UI on top of this foundation: show mission and task states, worker assignments and live lease capacity, recovered/interrupted work, provider capability/health and free/paid metadata, plus isolated workspace diffs and explicit review/apply controls. Keep provider calls opt-in and do not add automatic merges. The UI should surface whether a prompt is persisted and make that choice explicit.
