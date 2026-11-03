# ChaituCodes Phase 2: Real Worker Integration

**Date:** 2026-11-02
**Target:** `/Users/chaitu0608/.chaitucodes`
**Scope:** Correct real CLI invocation and status handling, live worker observability, and safe isolated result review. No CLI redesign.

## Implemented

- `orchestrator/worker_runner.js` now invokes OpenCode v2 from the task workspace working directory and no longer passes the unsupported `--dir` flag. Antigravity result envelopes now supply the final response, model and usage. Terminal states such as `ERROR`, `CANCELED`, `WAITING` and `INTERRUPTED` fail the task even when the CLI exits with code 0; an Antigravity stream without a terminal `SUCCESS` is not reported as success.
- `orchestrator/provider_registry.js` distinguishes installed tools from authenticated workers. Codex login is checked with `codex login status`; OpenCode uses its documented `auth list --format json`. Authentication output is only inspected in memory and is never included in provider records. Codex API-key login is classified as potentially metered and is blocked by `--budget no-new-api-billing`. Antigravity remains `installed-unverified` because the CLI has no documented non-inference authentication-status command.
- `orchestrator/engine.js` and `orchestrator/telemetry_tui.js` expose the spawned process ID and task workspace directory in Mission Control. Start and finish timestamps remain tied to the actual worker lifecycle.
- `orchestrator/scheduler.js` now applies a configurable per-provider task cap before dispatch. `orchestrator/lease_manager.js` enforces the same cap across separate CLI processes using atomic shared state, groups hosted models by gateway, rejects conflicting cap changes while that provider is active, and fails closed on legacy or unreadable active leases. `--provider-concurrency N` and `CHAITUCODES_PROVIDER_CONCURRENCY` configure it; the default is 2. Mission Control reports both the global slot limit and provider cap.
- Saved missions retain their provider cap on resume unless the user explicitly provides a lower CLI or environment override; the CLI does not mistake its fresh-run default for an override.
- `orchestrator/workspace_isolator.js` detects files changed differently by independent task results. `orchestrator/mission_store.js` stores only bounded changed-file names with result metadata, not worker output. The Diffs & QA view shows conflict warnings and a clear manual-only integration message.
- No apply/merge button was added: individual file replacement cannot be made transactionally atomic across an arbitrary project tree. Results stay in isolated workspaces and require manual review/integration. Nothing was applied to the project automatically.

## Changed files

- `README.md`
- `chaitucodes.js`
- `orchestrator/engine.js`
- `orchestrator/lease_manager.js`
- `orchestrator/mission_store.js`
- `orchestrator/provider_registry.js`
- `orchestrator/scheduler.js`
- `orchestrator/telemetry_tui.js`
- `orchestrator/worker_runner.js`
- `orchestrator/workspace_isolator.js`
- `test/orchestrator/engine.test.js`
- `test/orchestrator/mission_control.test.js`
- `test/orchestrator/mission_cli.test.js`
- `test/orchestrator/mission_store.test.js`
- `test/orchestrator/lease_manager.test.js`
- `test/orchestrator/provider_auth.test.js` (new)
- `test/orchestrator/recovery.test.js`
- `test/orchestrator/routing.test.js`
- `test/orchestrator/scheduler.test.js`
- `test/orchestrator/worker_runner.test.js`
- `test/orchestrator/workspace_isolator.test.js`
- `ui/help_tour.js`

## Provider checks and actual inference

Read-only preflight results from this environment:

| Provider | Installed | Login status | Inference tested |
| --- | --- | --- | --- |
| Codex CLI 0.161.0 | Yes | Authenticated with account login; account identifier omitted | No |
| OpenCode | Yes | Unverified; its auth command could not open the local log file in this sandbox | No |
| Antigravity CLI 1.4.12 | Yes | Unknown; no documented non-inference status command | No |

No live model request was sent. A signed-in account can consume included usage/quota, and the Phase 2 brief conditions a real run on usage being authorized. This pass therefore verifies the authenticated Codex session without spending it. OpenCode and Antigravity are not presented as authenticated based on installation or catalog state.

## Test and execution evidence

- Full suite after the provider-cap addition, in both staged and installed checkouts: `node --test --test-reporter=spec test/orchestrator/*.test.js` — **68 passed, 0 failed** in each.
- Syntax checks: `node --check` passed for the CLI entry point and all changed runtime JavaScript modules.
- Deterministic Codex adapter test: the real process-spawn path used a fake CLI, wrote a file only in its supplied isolated workspace, returned a structured completion event, and left the source project unchanged.
- Deterministic OpenCode adapter test: a fake CLI confirmed the process working directory is the isolated task workspace and the command no longer contains `--dir`.
- Deterministic Antigravity adapter tests: valid nested success metadata produced response/model/usage fields; a nested `ERROR` with process exit 0 remained a failure.
- Two independent fake CLI child processes wrote separate artifacts in separate task workspaces. The final installed regression recorded intervals **1793618055112–1793618055364 ms** and **1793618055112–1793618055364 ms** (Unix epoch milliseconds), for **252 ms measured overlap**. Both task results and changed-file lists were checkpointed. The original project received neither file.
- Three independent worker processes targeting one gateway were measured through shared lease state; the configured provider cap of 1 held (maximum observed provider overlap: 1). A second regression confirmed that changing a provider cap while its worker is active is rejected and that changing it after release succeeds. The in-process scheduler also allowed another provider to run while serializing work within the capped provider.
- Existing tests continue to cover DAG dependencies, cancellation, failure propagation, free-only and confidential routing, remote opt-in, durable recovery, duplicate prevention, workspace isolation, and cross-process concurrency limits.

## Mission Control steps

1. Start the existing CLI in a project with `chaitucodes --workspace /path/to/project --isolated-workers`.
2. Open Orchestrator (tab 2), inspect the paused task plan, then press `Enter` to run.
3. The Orchestrator tab shows provider, process ID, actual isolated working directory, elapsed time and sanitized output. Use the Visual DAG tab for dependencies and concurrency.
4. Select a completed task and press `V` to inspect its isolated diff. Divergent independent edits are flagged. Files remain in `~/.chaitucodes/state/isolated-workspaces/`; integrate only after reviewing each file manually.
5. For a no-provider UI check, press `2`, then `D` to run the existing clearly marked simulation. It does not call providers.

The installed launcher was smoke-tested through the unchanged `/Users/chaitu0608/.local/bin/chaitucodes` symlink with `--budget free-only --provider-concurrency 3 help`. The help now explains isolated parallel edits, provider caps, hidden auth values, and the difference between sign-in and inference access. `node --check` passed for all 10 runtime files changed in this phase; `git diff --check` passed. A non-secret pre-install rollback copy is at `/private/tmp/chaitucodes-provider-cap-installed-backup`. No commit or push occurred.

The supported Codex/OpenCode/Antigravity CLI forms were cross-checked against their local `--help` output and official CLI documentation. OpenCode `run` accepts JSON output and an agent flag but does not define `--dir`; Antigravity documents `--print`, streaming JSON, terminal status values and nested response/usage metadata. [OpenCode run/auth commands](https://dev.opencode.ai/v2/docs/cli/commands/), [OpenCode providers](https://dev.opencode.ai/v2/docs/cli/providers), [Antigravity headless mode](https://antigravity.google/docs/cli/headless/), [Antigravity CLI reference](https://antigravity.google/docs/cli/reference).

## Limitations and next steps

- Real model inference and two-provider live overlap remain unverified. One account login is confirmed, but this environment did not receive explicit approval to consume its quota. OpenCode auth inspection needs a normal writable OpenCode data/log directory; Antigravity auth needs an explicit inference check or a future documented status command.
- Diffs & QA remains a review/manual integration path; there is no automatic apply, merge, commit, or deploy operation.
- The next phase is the Model Hub UI: show installed, authenticated, inference-tested, budget class, task capability and privacy as separate states. Opening discovery must not make inference calls.

## GitHub and project state

No commit or push was performed. GitHub remains paused. Existing project changes from the Mission Control MVP were preserved.
