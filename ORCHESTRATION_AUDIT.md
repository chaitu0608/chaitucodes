# ChaituCodes Orchestration Foundation Audit

**Date:** 2026-11-02  
**Scope:** Installed project at `/Users/chaitu0608/.chaitucodes`  
**Constraint honored:** No Model Hub implementation, no live inference, and no source-code changes.

## Executive summary

The existing DAG foundation is functional for a single in-process run. Deterministic tests prove a fake API model can complete work through its restricted file tools. The scheduler correctly overlaps independent read-only tasks, waits for dependencies, cancels workers, blocks dependents after failure, and enforces a per-run concurrency ceiling.

The foundation is not yet ready for broad autonomous multi-provider execution. Runs are not durable, workers do not receive isolated worktrees, provider readiness is mostly an installation/version check, no provider authentication or real model execution was verified, and concurrency is not coordinated across multiple CLI processes. The configured local Ollama service is offline. No hosted model API credential was present in this shell, and Kilo’s metadata catalog request failed. No live inference call was made.

No code fix was needed for this audit. This report is the only file created.

## Evidence and test results

### Deterministic model-worker execution

- Ran `node --test test/orchestrator/engine_remote.test.js`: **2/2 passed**.
- The fake OpenRouter endpoint supplied a model catalog and chat-completion responses. The test exercised a model worker through planning, task routing, restricted `write_file`, and final completion; it verified the resulting file and model identity.
- The fake worker is not evidence that a real provider account, endpoint, model, or billing route works.

### Measured parallel execution

An in-memory scheduler harness ran two independent read-only fake workers with a concurrency limit of two. Their measured events were:

| Worker | Start (ms) | End (ms) | Result |
| --- | ---: | ---: | --- |
| alpha | 82.769 | 204.265 | `alpha-done`, SUCCEEDED |
| beta | 82.789 | 204.541 | `beta-done`, SUCCEEDED |

The intervals overlapped by **121.476 ms**. A separate five-task harness measured **maximum active workers = 2** at a configured limit of two; all five tasks succeeded.

This limit is enforced by one `DAGScheduler` instance. There is no cross-process or cross-run semaphore.

### Scheduler behavior and isolation checks

The full suite exercises:

- Dependency validation: missing IDs and cycles are rejected before workers launch.
- Dependency ordering and failure propagation: failed tasks block dependents; reassignment resets blocked descendants and permits a retry.
- Cancellation: running worker cancellation, timeout distinction, and cancel-all preventing queued work from starting.
- Write safety: independent read-only work overlaps; writes are serialized against active tasks.
- API worker confinement: workspace-relative paths only, traversal and symlinks rejected, credential paths/content withheld, read-only tasks lack write tools, existing files must be read before replacement, and hosted requests are skipped when prompts contain credential-like material.

The API model adapter has a restricted file-tool boundary and no shell/test/deploy tools. CLI workers run in the same workspace directory; write serialization reduces collisions but is not worker isolation. The legacy `orchestrator/worktree.js` is not imported by the running engine. It interpolates values into shell commands, can delete named branches, force-removes worktrees, and suppresses merge errors; it should not be enabled as-is.

### Budget and privacy guards

- Routing tests verify `free-only` accepts only local providers or catalog entries explicitly marked free, and rejects paid/account providers even when manually requested.
- `--confidential` filters to local-cost providers, disables hosted planning, and suppresses remote model workers. An in-memory run with deliberately conflicting internal flags still made zero hosted requests and returned only local providers.
- The CLI parser rejects `--confidential` combined with `--remote-workers` or `--free-api`.
- `--remote-workers` is false by default. Tests verify hosted model catalogs are not requested until that opt-in is supplied.
- API model workers only receive bounded workspace tools. Their prompts and requested file contents can still leave the machine when remote mode is enabled.
- `free-only` is a provider-classification guard, not a general monetary spending cap. Catalog price and free-tier status can change.

### Free endpoint and installed CLI discovery

Only names and boolean presence were inspected; no credential values were printed.

- The checked gateway variables (OpenRouter, Kilo, Groq, Google, Cloudflare, Hugging Face, Mistral, NVIDIA, and local vLLM URL) were absent in this process environment.
- Ollama is installed, but its local service did not respond and no local models were found.
- Kilo is discoverable without a key because its gateway permits optional authentication. Its catalog-only request returned `fetch failed`, so endpoint availability and free-route access were **not confirmed**.
- OpenRouter’s API-key route is unconfigured. No legitimately reachable free hosted inference endpoint is confirmed by this audit.
- Codex CLI `0.161.0` and Antigravity `1.4.12` passed version probes; authentication/account quota were not verified.
- OpenCode is installed but its probe returned an OpenCode log-file `PlatformError`, so the adapter was not considered ready.
- Cursor is interactive-only, Clinqy is a browser-context utility, and the Grokbot daemon was offline.
- These are provider readiness probes only. No provider task was sent to a real model.

### Regression suite and installed CLI

- Ran `node --test test/orchestrator/*.test.js`: **32 passed, 0 failed**.
- Node version: **v25.8.1**.
- `/Users/chaitu0608/.local/bin/chaitucodes` resolves to `/Users/chaitu0608/.chaitucodes/chaitucodes.js`.
- The installed `chaitucodes help` and `chaitucodes status` commands rendered successfully.
- This installed directory has no Git metadata, so Git could not establish a dirty/clean baseline or show pre-existing uncommitted changes. No existing source file was edited.

## Foundation gaps

1. **No durable run state:** task status, plans, retries, and outputs live in memory. `AI_USAGE.md` logging, when that file exists in the target workspace, is a disclosure log rather than a recoverable execution journal.
2. **No worker workspace isolation:** all CLI workers share the project directory. Writes are serialized. The dormant worktree module needs a safe redesign and dedicated tests before use.
3. **Provider readiness is shallow:** executable/version success is treated as ready for routing even though login, model access, quota, and write behavior are unverified. OpenCode currently fails its probe.
4. **No actual provider execution evidence:** the model adapter has deterministic fake-endpoint coverage, but no live endpoint was available and none was called.
5. **Concurrency is per run:** multiple ChaituCodes processes can exceed the intended machine/account-wide limit.
6. **Context is task-local and bounded, not managed:** planning sees project topology and scripts rather than a durable shared project context. API workers fetch files on demand, with per-file and total-read limits, but the planner does not budget each provider’s context window or maintain shared findings across task boundaries.
7. **Routing is basic:** compatibility, budget class, preference, model priority, and planned task load inform selection. Provider health/latency, observed success rate, context fit, and automatic safe failover are not established.
8. **Budget enforcement is coarse:** free/account classifications gate routing, but there is no actual currency/token ceiling or cross-process accounting.
9. **Reassignment boundary:** the scheduler accepts a provider ID string; the TUI filters choices, while execution resolves the provider later. Keep validation at the engine boundary so other callers cannot assign an unsupported or out-of-policy provider.

## Prioritized next steps

### P0 — before expanding autonomous execution

1. Add a durable, versioned run journal with atomic state updates, task attempts, provider identity, redacted errors, and restart/recovery tests.
2. Establish per-worker isolation and a reviewable merge path. Replace or quarantine the legacy worktree implementation before wiring it into the engine.
3. Add provider-specific readiness checks that distinguish installed, authenticated, quota-eligible, and task-capable. Keep real inference as an explicit opt-in smoke check.

### P1 — before broad multi-provider routing

4. Add a process-wide concurrency/lease mechanism and a real spend/token ceiling where providers expose usage data.
5. Validate every manual assignment against current provider capability, readiness, privacy mode, and budget at the execution boundary.
6. Add context manifests and task handoff summaries with model-context budgeting; keep file access scoped and redact before any hosted transmission.
7. Add measured routing signals (latency, failures, tool support, context fit, and observed cost) and explicit retry/failover policy.

### P2 — after the foundation is durable

8. Add opt-in provider contract checks that verify authentication and one minimal completion without workspace access; require separate consent before any live inference.
9. Add recovery, duplicate-delivery, concurrent-process, and cancellation-under-provider-timeout regression tests.

## Files and tests inspected

- Runtime: `orchestrator/planner.js`, `scheduler.js`, `worker_runner.js`, `api_worker.js`, `engine.js`, `provider_registry.js`, `model_catalog.js`, `telemetry_tui.js`, `auto_logger.js`, `worktree.js`, and `chaitucodes.js`.
- Tests: `test/orchestrator/engine_remote.test.js`, `engine.test.js`, `scheduler.test.js`, `api_worker.test.js`, `worker_runner.test.js`, `routing.test.js`, and `model_catalog.test.js`.

