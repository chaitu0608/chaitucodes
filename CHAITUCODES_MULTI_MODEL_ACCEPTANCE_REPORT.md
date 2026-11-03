# ChaituCodes Multi-Model Acceptance Report

**Date:** 2026-11-03
**Scope:** Continue the existing `~/.chaitucodes` installation, improve the terminal entry experience, expose secure provider setup, and validate planner/model-selection behavior without replacing the application.

## Acceptance result: NOT PASSED

The CLI and deterministic orchestration checks pass. The required live demonstration with two distinct authenticated model backends did not run, so ChaituCodes is not being described as production-ready multi-model orchestration yet.

## Implemented

- The existing terminal screen remains prompt-first and is now easier to scan: the main tab is **Code**, with **Orchestrator**, **DAG**, **Review**, and **Help** visible at startup.
- `Enter` starts a coding objective. The prompt accepts one objective at a time; live worker work remains in the existing Orchestrator view.
- `V` opens a paged model preference picker. It only lists fresh, task-verified/tool-verified, tool-capable models that match the current credential, remote-worker, privacy, and budget policy. **Automatic** remains the default. A preference is passed to the existing router as its existing exact worker ID; it does not bypass eligibility checks.
- `M` opens the existing cached catalog view. It remains metadata-only and does not imply that a listed model is callable.
- `P` opens the existing secure provider wizard from the Code tab. It detects installed agents/local Ollama, offers supported gateways, allows skipping, and stores credentials through the existing local secure path. Setup does not run inference.
- Planner output now has a bounded repair attempt and stricter validation for objective relevance, dependencies, permission scopes, and independent write ownership. Invalid plans fall back conservatively and are not reported as successful intelligent decomposition.
- Existing provider adapters, routing policy, scheduler, mission persistence, isolated workspaces, dashboard, and approval-gated integration were preserved. No model endpoint URL or request protocol was changed in this UI update.

## Gate results

| Gate | Result | Evidence |
| --- | --- | --- |
| Provider onboarding | **PASS — implementation** | Wizard is reachable by `P`; deterministic tests cover discovery, skip behavior, secure entry, and fail-closed setup. No provider was newly configured in this run. |
| Two distinct verified models | **FAIL** | No two real model inference results with distinct identities were recorded. `agy models` previously returned model names, which is catalog evidence only. The prior measured Gemma run used the same model for both workers. |
| Intelligent task planning | **PASS — deterministic validation** | Bounded repair and conservative fallback are covered by deterministic tests. No new live-model plan was produced in this run. |
| Automatic capability-based routing | **PASS — implementation/tests** | Existing routing enforces capability, authentication/readiness, task tools, privacy, budget, quota, and load constraints. The model picker maps exact endpoint IDs to the existing worker IDs, verified by a deterministic test. |
| Real concurrent execution across two distinct models | **FAIL** | No eligible pair of distinct callable backends was verified, so no such run was attempted. Previous evidence shows 113.216 seconds of overlap for two sessions of one local Gemma model; it is not multi-model evidence. |
| Live terminal monitoring | **PASS — implementation/tests; live multi-model proof absent** | Existing multi-pane dashboard streams worker events and shows assignments. The regression suite exercises rendering and stream sanitization, but this run did not display two live model workers. |
| Reviewable and verified outputs | **PASS — workflow/tests; no new real model artifact** | Existing isolated workspaces, review diffs, explicit local verification, and approval-gated apply remain in place. Deterministic tests cover those controls. |
| Existing regression suite | **PASS** | Installed CLI: `node --check chaitucodes.js`; `node --test test/orchestrator/*.test.js`: **136 passed, 0 failed**. Tests use deterministic fakes for provider execution; they do not substitute for live model inference. |

## Model connectivity and cost evidence

No live inference request was made for this acceptance run. This avoids consuming an unapproved paid/API quota. The prior secret-safe discovery record showed the Codex CLI as authenticated under an account billing class; OpenCode was installed but authentication was unresolved; Antigravity CLI was installed and listed available model names, but its worker authentication/inference state was not verified; Ollama was installed but its local endpoint was unreachable. No configured hosted gateway credentials were found in the inspected runtime/keychain names. These checks are not model task verification.

The exact second-model blocker is therefore **callable, authenticated provider access with permitted usage**, followed by a bounded inference test. A subscription login, a CLI being installed, or a model appearing in `agy models` does not prove that the selected worker can execute an engineering task. No price, token count, or speedup is claimed for unrun calls.

## Verification details

- Full regression suite against the installed CLI: **136/136 passing** after applying the selected source and test changes.
- New model-picker policy tests cover stale/catalog-only entries, missing credentials, non-chat endpoints, free-only, confidential/local-only, and no-new-billing modes.
- A deterministic identity test confirms that the selected catalog model produces the exact worker ID consumed by the existing model adapter.
- The UI smoke output was checked in plain terminal mode: visible five-tab navigation, compact prompt entry, model preference, catalog, agent list, and provider setup shortcuts.
- No credentials were printed or persisted by these changes. No hosted inference, push, publish, deploy, or automatic merge occurred.

## Local demo

```sh
cd /path/to/your/project
chaitucodes
```

- **Enter**: type one engineering objective.
- **V**: prefer a currently verified model allowed by this session; choose **Automatic** to let the router assemble workers by task.
- **M**: inspect cached model metadata and health states.
- **P**: connect providers locally; skip anything you do not want to enable.
- **1–5 / Tab**: move between Code, Orchestrator, DAG, Review, and Help.

The picker is intentionally empty except for Auto when no model is task-verified under the current session policy. Run `chaitucodes models sync` to refresh provider metadata; that command does not make inference calls. Do not treat a refreshed catalog as successful connectivity.

## Remaining work to pass the gate

1. In a local terminal, complete provider login/configuration using the wizard. Do not paste keys into chat.
2. Confirm which existing authenticated plans/free quotas may be used for one short synthetic inference per provider. The current report does not authorize new paid API usage.
3. Verify two distinct backends with bounded calls, then run one disposable two-deliverable mission through automatic planning/routing and capture real worker identities, timings, overlap, cost evidence, dashboard output, and verified review artifacts.
Until these three live-provider steps complete, the release gate remains **FAIL** for multi-model acceptance.
