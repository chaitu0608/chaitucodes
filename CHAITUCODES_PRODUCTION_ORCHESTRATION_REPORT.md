# ChaituCodes Production Orchestration Report

**Date:** 2026-11-03
**Scope:** Correct resource-pool routing and objective-sized task planning, add secure provider onboarding, and simplify the existing CLI into a one-objective front door. The dashboard, mission store, scheduler, workspace isolation, and provider adapters were preserved.

## Result

The model catalog is treated as an available resource pool. It is not a worker target. ChaituCodes creates tasks from the objective, validates dependencies and file ownership, and routes each ready task to an eligible worker. It does not broadcast a task across the catalog.

Planning now follows these rules:

- Read-only and verification-only objectives produce one appropriate task.
- Bounded edits produce one task.
- A validated local or explicitly opted-in free planner may propose a DAG for a genuinely broad objective; its task count is bounded and validated.
- If broad planning is unavailable or invalid, the fallback is one conservative execution task, not a generic four-stage pipeline.
- When the user explicitly lists independent file deliverables, each with a distinct safe file path, the deterministic planner creates one task per deliverable and sets an exact `allowedPaths` and ownership domain. Ambiguous, dependent, overlapping, or sensitive path requests fall back to one task.

Routing first hard-filters by capability, tool support, authentication/readiness, health, quota, privacy, and budget policy. Eligible candidates are then ranked using measured task reliability, capability fit, catalog price when known, measured latency, privacy, and current planned load. Each assignment carries a structured explanation. `tool_verified` is kept distinct from semantically `task_verified`.

For local Ollama models, model discovery calls `/api/show` and uses the returned capability metadata. A model is not assigned file-tool work solely because of its name. Real API worker executions write sanitized model health evidence without storing prompts, outputs, or credentials.

## Provider onboarding added

`chaitucodes setup` is now a guided, opt-in setup path for the existing engine. It detects installed agent CLIs and local Ollama availability, presents the supported hosted gateways with their privacy notes, and allows providers to be skipped. On macOS, selected gateway credentials are stored through the Keychain utility's native password prompt; secret values are not command-line arguments, printed, or written to project/config files. Existing environment variables take precedence. The CLI loads saved credentials only into its runtime environment for catalog access and task routing, and strips gateway credentials before launching coding-agent CLI probes and workers. Setup is interactive and makes no inference calls; it fails closed outside a TTY or off macOS instead of creating plaintext credential files.

This closes the setup-mechanics gap, but it does **not** mean any new provider was configured or verified in this run. Actual provider choice, privacy review, quota, and access remain under the user's control. Kilo can expose its public/free catalog without a key.

## Simple command experience

The default `chaitucodes` screen now opens on one objective prompt instead of asking the user to pick an agent. Press Enter, describe the desired engineering result, and the same orchestrator selects an appropriately sized eligible team and opens the existing live worker dashboard. `chaitucodes "objective"` starts that same pipeline directly from a project directory. Installed-agent and model views remain optional shortcuts; DAG, diff/review, recovery, and controls remain available after a run. The model catalog remains a backend resource pool and is never treated as a broadcast target.

A deterministic end-to-end CLI test invokes the one-command form with a fake Codex-compatible worker. It confirms task routing and execution while keeping the generated README in the isolated mission result for review; it does not claim a live model inference.

### Current local readiness snapshot (2026-11-03)

After installing the setup flow, `chaitucodes models` found no configured OpenRouter, Groq, Google AI Studio, Cloudflare, Hugging Face, Mistral, NVIDIA, or vLLM endpoint. Kilo's public catalog request and the Ollama endpoint returned `fetch failed`; no tool-capable model workers were available from that live catalog check. A separate local provider probe reports Codex CLI authenticated/ready (account billing class), OpenCode and Antigravity installed but auth unverified, Ollama installed but offline with zero models, Cursor interactive-only, Clinqy utility-only, and Grokbot offline. These checks sent no objective or source files and made no inference calls. The Nov 2 local Gemma execution evidence below remains a valid prior run; the local Ollama service is simply not reachable in this current check.

## Real execution evidence

All real inference below used the local Ollama endpoint and `gemma4:latest`, with `--confidential` semantics, `free-only`, remote workers disabled, no API credential variables passed to the engine, temporary state, isolated task workspaces, and automatic integration disabled. No hosted or paid API calls were made.

### Bounded objective

- Mission: `4c778c13-3a85-44b2-8cce-2b1cbd1ca6e1`
- Objective: add `Local worker execution verified.` to the demo README.
- Plan: one task; assigned `model:ollama:gemma4:latest`.
- Result: task succeeded in about 33.6 seconds; the requested sentence was present in the isolated README.
- The base README remained unchanged. The task result was kept for review and was not merged.
- Ollama reported 620 prompt tokens and 340 completion tokens for this run. Local compute has no hosted API invoice; electricity/hardware cost was not measured.

### Two independent deliverables

- Mission: `c1b3d991-9f99-4059-aef2-f0075bdc8f4c`
- Objective: independently create `README.md` and `ARCHITECTURE.md`; neither depended on the other.
- Plan source: `deterministic-explicit-scopes`; exactly two dependency-free tasks, each scoped to one file.
- Both tasks were assigned to the same eligible `gemma4:latest` model endpoint as two worker sessions. This is one model serving two independent workers, not two distinct providers.
- Both tasks succeeded in separate isolated workspaces. The first changed only `README.md`; the second changed only `ARCHITECTURE.md`. The base project still contained only its original `package.json`.
- Measured task intervals:
  - `workstream-001`: 16:49:26.902–16:51:20.126 UTC (113.224 s)
  - `workstream-002`: 16:49:26.910–16:51:48.502 UTC (141.592 s)
  - Measured overlap: **113.216 seconds**
- The captured file contents were independently checked against the requested meaning, length, file ownership, and unchanged-base conditions. No automatic merge occurred.
- The first proof harness used a literal-string check for “dependency-ready task” and returned a false negative when the model wrote the equivalent “each task when it becomes ready (i.e., all dependencies are met).” A follow-up semantic content check against the captured workspace outputs passed; the files had been read from the isolated task workspaces before cleanup.
- Total elapsed time was about 145.4 seconds. Per-task token usage and a dollar estimate for local compute were not captured.

This demonstrates that task count is derived from useful, disjoint deliverables and that worker count is not the number of catalog models. On this machine, two concurrent sessions of one local model took about 145 seconds overall; whether that is faster than sequential execution is not established by this run.

## Failure handling observed

Two exploratory attempts asked the local language planner to infer a graph from a prose objective. One exceeded the old 25-second timeout; after the timeout was raised, another returned an invalid/duplicate task ID. Both were rejected and safely fell back to one worker, which completed the requested documentation. These attempts are **not** counted as successful planning or parallel evidence. The planner timeout is now 60 seconds by default and can be set with `CHAITUCODES_LOCAL_PLANNER_TIMEOUT_MS` from 5 to 120 seconds. Stronger local planner output validation or a repair/retry path remains future work.

## Changed files

- `orchestrator/planner.js` — objective-sized fallback, explicit disjoint file workstreams, stricter handling of dependency and sensitive-path cues, bounded local-planner timeout.
- `orchestrator/provider_registry.js` — weighted selection and fresh quota/rate-limit hard filters.
- `orchestrator/model_catalog.js` — Ollama capability discovery from installed model metadata.
- `orchestrator/model_registry.js` — quota and sanitized execution evidence persistence; no prompt/output storage.
- `orchestrator/engine.js` — catalog health sync and real worker execution evidence.
- `orchestrator/api_worker.js` — returns tool-call count for health evidence.
- `orchestrator/task_contract.js` — documentation work is recognized as a write-capable task.
- `orchestrator/provider_credentials.js` and `orchestrator/gateway_env.js` — interactive Keychain setup/runtime loading and a shared gateway-secret boundary.
- `orchestrator/provider_registry.js` and `orchestrator/worker_runner.js` — prevent hosted gateway secrets from entering coding-agent subprocesses.
- `chaitucodes.js`, `ui/help_tour.js`, `README.md`, `docs/MODEL_CATALOG.md` — expose and document setup and runtime credential loading.
- `test/orchestrator/provider_credentials.test.js`, `provider_auth.test.js`, and `worker_runner.test.js` — deterministic setup, Keychain, and subprocess-secrecy tests.
- Regression tests updated in the corresponding `test/orchestrator/` files for planning, routing, provider metadata, execution evidence, and worker behavior.

The installed CLI source tree contained pre-existing work. These updates were applied selectively after hashing each pre-change target and creating recoverable source snapshots; no mission state, unrelated file, Git history, or remote repository was reset or rewritten. Pre-provider-setup snapshot: `/private/tmp/chaitucodes-pre-setup-20261103.tar.gz` (SHA-256 `fad0a11ae0832e7cb62d7aacfba2bfa571a30ff72c616ab94b3bfe3291efd750`). Pre-prompt-first UI snapshot: `/private/tmp/chaitucodes-pre-prompt-ui-20261103.tar.gz` (SHA-256 `f2485587c73cbc24ce425208955b0c4c15bd5574ab3bd5980f4ba0b45f4b365d`).

## Verification

- `node --test test/orchestrator/*.test.js`: **130 passed, 0 failed** after provider onboarding, secret-boundary, and simple-entry additions.
- `node --check` over JavaScript files in `orchestrator/`, `ui/`, and `test/orchestrator/`: passed.
- `node chaitucodes.js help`: CLI help/guide smoke check passed.
- `node chaitucodes.js setup` in a non-interactive test process: failed closed with a clear instruction to run in Terminal; no credential was requested or written.
- Targeted provider setup/auth/worker tests: **17 passed, 0 failed**.
- Objective-first startup and direct one-command objective CLI tests: **2 passed** using deterministic CLI fakes.
- Installed CLI regression run after the selective installs: **130 passed, 0 failed**; the installed command symlink still resolves to `~/.chaitucodes/chaitucodes.js`.
- Existing deterministic scheduler tests still verify independent worker overlap, dependency waits, cancellation/failure handling, isolation, and concurrency bounds.
- The live two-worker timing above is real local inference, not a deterministic fake. It does not establish multi-provider concurrency.

## Production gaps and blockers

1. **Provider onboarding verification:** the guided macOS Keychain wizard and CLI runtime wiring are implemented and covered with deterministic fakes. The interactive native Keychain prompt was not exercised in this headless run, and no hosted credentials were entered or validated.
2. **Provider diversity:** the prior real inference evidence covers one local model only. The current machine probe found Codex CLI authenticated, but that is an account-billed worker and was not invoked in this pass. OpenCode/Antigravity auth remains unknown, Ollama is offline, and no hosted gateway credentials are configured, so a real multi-provider run remains unavailable until at least one additional worker is configured and verified. Catalog presence is not evidence of access or working inference.
3. **Open-ended decomposition:** a local planner response can be slow or malformed. Explicit, independent file scopes are now handled deterministically; broad prose without a validated plan intentionally falls back to one worker.
4. **Semantic verification:** task success is not automatically equivalent to verified engineering quality. The demo’s captured file outputs were checked independently, but the general runtime does not have an automatic semantic acceptance evaluator for every task type. API models still have no shell or test-runner access.
5. **Local capacity:** two calls to one local model did overlap, but the run does not prove a throughput improvement. Routing should continue to respect the configured provider concurrency cap and measured local latency.
6. **Dashboard proof:** the existing multi-pane dashboard and event pipeline remain in place; this headless demo did not include a visual TUI inspection.

## Local demo procedure

First optionally configure local/hosted providers in Terminal. Choose only providers whose privacy and billing terms you accept; setup makes no inference calls:

```sh
chaitucodes setup
chaitucodes models sync
chaitucodes models list --filter coding --limit 20
```

To keep the engineering run local, use an already-installed Ollama model that advertises tool support. This does not download a model or contact a hosted provider:

```sh
cd /path/to/your/project
chaitucodes --confidential --budget free-only --isolated-workers \
  "Add a concise project overview to README.md"
```

The same task can be entered after launching plain `chaitucodes` and pressing Enter.

Inspect the saved result and route before applying it:

```sh
chaitucodes missions
chaitucodes mission explain-routing MISSION_ID
chaitucodes mission prepare MISSION_ID
chaitucodes mission review MISSION_ID
```

Apply only after reviewing the proposed changes:

```sh
chaitucodes mission apply MISSION_ID --approve
```

For hosted workers after configuring a supported provider, use `--remote-workers` and an explicit budget policy (for example `--budget free-only`). Inspect the saved route explanation and isolated result before applying it. Catalog presence is not proof of model access, and Kilo's free route can forward prompts to upstream providers with different data handling.

The live two-task proof used an explicit objective with two independent bullet items and disjoint `README.md` / `ARCHITECTURE.md` scopes. ChaituCodes kept both results isolated; neither was applied to the original workspace.

## References

- [Ollama API: model information and chat tool support](https://github.com/ollama/ollama/blob/main/docs/api.md)
- [Ollama tool calling guide](https://github.com/ollama/ollama/blob/main/docs/capabilities/tool-calling.mdx)
- [Gemma 4 on Ollama](https://ollama.com/library/gemma4)
