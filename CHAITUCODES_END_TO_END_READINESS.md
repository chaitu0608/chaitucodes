# ChaituCodes End-to-End Readiness — 2026-11-03

## Result

The existing CLI opens, the task graph is backed by the scheduler, and a real local model produced a validated two-task engineering plan. The full orchestration regression suite passes. **The application is usable for its verified local and explicitly opted-in worker paths; it is not a fully connected 366-model service or a public release.** Discovered models are an available resource pool, and each mission uses only workers that are currently eligible for its tasks and policy.

## What was changed in this continuation

- Kept the existing prompt-first CLI and five tabs. The DAG view now groups independent work into stages and displays actual declared dependency edges, worker/model identity, state and owned files. It does not invent edges for layout.
- Classified Codex, OpenCode and Antigravity CLI backends as hosted/account-backed workers with remote privacy unknown. They now require `--remote-workers`, are blocked by `--confidential`, and are blocked by `--budget no-new-api-billing`.
- Made the planner recognize explicit counts such as “exactly two independent tasks.” Its single bounded repair remains in place; malformed or unsafe output falls back conservatively and is not described as successful decomposition.
- Added a narrow contract repair: if a task itself names exactly one file the user explicitly authorized, ChaituCodes may fill that one path into missing ownership fields and ensure the edit has `write_file`. Ambiguous paths remain rejected.
- Made a no-eligible-worker result explain the `--remote-workers` opt-in requirement.
- Kept `chaitucodes status` metadata/login-only; it now also shows the five tab names and connection/start commands.
- Isolated CLI regression tests from inherited provider credentials and the developer’s local Ollama service so test runs cannot silently use live gateways or consume quota.

## Actual local-model planning evidence

A disposable project fixture with a package manifest was used. The planner received this scoped objective: create exactly two independent tasks, one for `src/terminal.js` and one for `src/storage.js`.

| Task | Capability | Dependencies | Allowed path / ownership | Tools |
| --- | --- | --- | --- | --- |
| `build-terminal` | coder | none | `src/terminal.js` only | `read_file`, `write_file` |
| `implement-storage` | coder | none | `src/storage.js` only | `read_file`, `write_file` |

- Planning source: `ollama/gemma4:latest`.
- Planner result: accepted with zero repair attempts.
- Ollama response mode: JSON fallback, because this local model/runtime rejected the supplied JSON-Schema grammar. ChaituCodes still applied its strict schema and semantic validation to the returned JSON.
- Both tasks were independent and had disjoint file ownership. The planner did not assign a provider to either task.
- The fixture was deleted afterward. This check proved planning only; it did not execute these two tasks as workers.

The targeted planner/routing tests additionally prove duplicate IDs, cycles, missing dependencies, unauthorized paths, conflicting write ownership, missing required tools and remote/privacy policy failures are rejected.

## Installed CLI and verification

- `~/.local/bin/chaitucodes --help` — exit 0; help describes model catalog vs verified access, setup, remote opt-in, privacy, Mission Control and review controls.
- `NO_COLOR=1 ~/.local/bin/chaitucodes status` — exit 0; reports provider state without sending inference or printing credentials.
- Bare installed `chaitucodes` — opened the prompt-first Code screen, exposed `[1] Code`, `[2] Flow`, `[3] DAG`, `[4] Review`, `[5] Help`, and exited cleanly on `q` without starting a mission.
- `node --test test/orchestrator/*.test.js` — **149 passed, 0 failed**.
- `node --check` passed for the changed CLI, planner, provider registry, graph renderer and TUI files.
- `git diff --check` passed.

Earlier acceptance evidence remains in [CHAITUCODES_TWO_BACKEND_VERIFICATION.md](./CHAITUCODES_TWO_BACKEND_VERIFICATION.md): an authenticated official Codex CLI and local `gemma4:latest` each completed a different automatically assigned engineering task, with 20.958 seconds of measured overlap, isolated workspaces and reviewable results. Its sequential replay failed on one task, so it does not prove a speedup. That report also documents the prior account/model usage and local fixture verification.

## Real local task through the installed CLI

The installed `~/.local/bin/chaitucodes` command ran one real engineering task in a disposable Git project using only local Ollama, with `--confidential`, `--isolated-workers` and `--budget no-new-api-billing`:

- Mission: `4c303cf4-3b74-455c-918d-e039efe22fd0`; persisted mission state: `COMPLETED`.
- Worker: `model:ollama:gemma4:latest`; task state: `COMPLETED`; CLI exit code: `0`; stderr was empty.
- The worker created exactly `result.txt` in its isolated result workspace with the requested text, `ChaituCodes local worker verified`.
- The original disposable project remained unchanged; no changes were merged or applied.
- This was a one-task mission, so the router correctly used one worker. It proves local execution and result isolation through the installed command, not parallelism or a full project test run.
- No hosted model, gateway credential, paid API or external test service was used.

Reproduce from a disposable Git project with:

```sh
chaitucodes --workspace /path/to/disposable-project --isolated-workers --confidential --budget no-new-api-billing \
  "Create result.txt with exactly the text ChaituCodes local worker verified. Do not change any other file."
```

The result remains isolated for review; the source project is not automatically modified.

## Provider readiness observed now

`chaitucodes status` reported:

- Codex CLI: installed; login verified; task inference not tested in this status check; account quota/billing may apply.
- OpenCode CLI: installed; login state unverified.
- Antigravity CLI: installed; login state unverified.
- Ollama: local service reachable; `gemma4:latest` present. This continuation used it for planner inference.
- OpenRouter: not connected.
- Cursor is interactive-only; Clinqy is read-only browser context; neither is counted as a headless model worker.
- Grokbot daemon is running, but its worker call is untested and its access is subscription-based.

`chaitucodes setup` / `[P] Connect providers` remains the local onboarding entry point. Credentials stay in the local environment or macOS Keychain; do not paste them into chat. A listed/catalog model is not treated as authenticated or task-verified.

## Limits and next steps

1. Complete provider authentication/connection locally for the services you choose; skip everything else. OpenCode and Antigravity are installed but have not been verified as callable here.
2. Do not expect every discovered model to run on the machine at once. The catalog is a pool; routing selects an appropriately sized team from authenticated, task-capable workers and obeys cost, privacy, quota and concurrency constraints.
3. The CLI keeps hosted workers fail-closed. If you intentionally want an account-backed hosted worker, run a task with `--remote-workers` after reviewing the privacy and account-cost notice. Use `--confidential` for local-only work.
4. Complete A1/A2/D7/D8 and the clean-host/package/export gates before calling this a public release. The model catalog is not currently proven complete or freshly reachable across every gateway.
5. Do not claim a performance improvement from the existing sequential comparison; it did not complete the same task set successfully.

The planner fixture was removed. The real local CLI worker wrote only inside its isolated disposable workspace, which was removed afterward; the original project was never changed. No hosted inference or paid API call was made during this continuation.

## Reference projects and design choices

I reviewed the official OpenCode CLI, LangGraph and OpenHands documentation as references, while retaining ChaituCodes’ existing scheduler and terminal app:

- OpenCode’s CLI starts a TUI with a bare command and also supports noninteractive runs. ChaituCodes keeps that simple prompt-first entry and makes orchestration a tab in the same CLI. [OpenCode CLI](https://docs.dev.opencode.ai/docs/cli/)
- LangGraph treats a workflow as discrete graph steps and uses checkpoints/thread IDs for persistence and resume. ChaituCodes applies the same durable-graph principle through its existing task DAG, atomic mission checkpoints and resume command, without replacing its scheduler. [LangGraph persistence and durable execution](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)
- OpenHands supports multiple provider/model backends and documents that reliability, latency, malformed structured output and cost vary by model/provider. ChaituCodes therefore tracks the available model pool separately from authenticated, inference-verified and task-verified workers, and respects per-provider limits. [OpenHands LLM configuration](https://docs.all-hands.dev/usage/llms)
