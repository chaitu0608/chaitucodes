# Multi-Agent Vertical Slice Report

## Scope

This report covers the existing ChaituCodes DAG scheduler, task contracts, provider routing, worker adapters, isolated workspaces, mission checkpoints, and the new model catalog/health layer. Worker execution evidence below is deterministic and synthetic unless stated otherwise.

## Catalog evidence

- Snapshot: `2bf6359a-2d1c-4e18-b9de-8559b480cb76`, observed `2026-11-02T12:18:38.616Z`.
- 366 exact provider/model entries were returned: 365 Kilo catalog entries and one locally installed Ollama model.
- The Kilo catalog identified 15 provider-documented free variants; 350 were account-tier. The local Ollama entry is classified local.
- 296 entries were typed as chat, 7 audio, 3 image, and 60 unknown. 292 chat entries advertised tool calling.
- Eight gateways were unconfigured in the environment used for this snapshot. No catalog error was treated as evidence that a model is callable.
- The registry sync made zero inference calls. Every model remains `untested`; all 5,124 task-profile cells have zero samples and no quality score.

## Deterministic parallel worker evidence

Test: `test/orchestrator/engine.test.js` — “isolated Codex CLI fakes execute three independent processes concurrently and persist review artifacts”. It launches three separate fake Codex child processes against three independent edit tasks with `isolatedWorkers` enabled and a concurrency cap of three.

| Worker | Start (epoch ms) | End (epoch ms) |
| --- | ---: | ---: |
| worker-a | 1793622566619 | 1793622566872 |
| worker-b | 1793622566618 | 1793622566870 |
| worker-c | 1793622566618 | 1793622566870 |

The installed suite measured a common overlap of **251 ms**. Each process wrote to its own task workspace, returned its own changed-file list, and left the project workspace unchanged. The test made no network request. These are fake worker processes, not live AI inference.

Test: `test/orchestrator/simulated_demo.test.js` runs a three-node DAG through the real engine: two independent simulated review tasks overlap, then the dependent verification task starts after both finish. It asserts distinct task workspaces, no network calls, and no automatic merge into the source project. The TUI labels this run `SIMULATED`.

## Routing, recovery, and safety evidence

- `selectProvider` applies privacy, remote opt-in, required-tool evidence, explicit free-variant evidence, adapter readiness, health state, and budget filters before ranking. A zero price alone does not pass free-only.
- Typed contracts are persisted without prompts by default. Required tools, dependency IDs, acceptance criteria, path scopes, timeout, privacy class, and side-effect risk are normalized and bounded.
- `mission explain-routing` prints saved candidate evidence without changing recovery state.
- Recovery tests verify completed work is preserved, queued work can resume, running work becomes `INTERRUPTED`, dependent tasks remain blocked, and uncertain interrupted work is not retried automatically.
- Existing process-wide and provider-wide lease tests cover concurrency caps, duplicate mission prevention, stale process cleanup, and shared project write exclusion.
- Probe tests use deterministic HTTP fakes only. They cover explicit consent, exact ID selection, free-only classification, endpoint type, response compliance, bounded calls, and auth/billing/forbidden/rate-limit/server errors.

## Limits

No real hosted model inference, tool-call cycle, coding task benchmark, task-quality score, or paid/quota-consuming call was run. The catalog proves only that entries were returned at the observation time. The existing five-tab TUI is preserved; its Launcher tab now includes a cached Model Hub subview with exact-ID search, filters, paging, and per-model evidence.
