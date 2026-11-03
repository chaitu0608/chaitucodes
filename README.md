# ChaituCodes

ChaituCodes is a project-agnostic terminal launcher and multi-agent task orchestrator. It turns an objective into a validated dependency graph, routes each task to a verified local worker adapter, and keeps the run visible and steerable in one terminal dashboard.

## Run it

Run from the project you want agents to work on, or pass a workspace explicitly:

```sh
chaitucodes
chaitucodes --workspace /path/to/project run "Add a CSV export"
chaitucodes --concurrency 4 run "Review the auth flow and add missing tests"
chaitucodes --budget free-only --free-api run "Map this project and propose a change"
chaitucodes models
chaitucodes --remote-workers run "Add a typed export endpoint"
chaitucodes --confidential run "Review this private repository locally"
chaitucodes --global-concurrency 4 --isolated-workers run "Explore two independent improvements"
chaitucodes --global-concurrency 6 --provider-concurrency 2 --isolated-workers run "Split independent tasks safely"
chaitucodes --persist-prompts run "Resume this mission later without re-entering prompts"
chaitucodes missions
chaitucodes resume MISSION_ID
```

The default workspace is the current directory. No project type is assumed.

## Mission Control

Interactive runs open on a paused plan so you can inspect and steer it before workers start.
The existing five-tab app keeps running during a mission: Code is the prompt-first entry, Orchestrator is the live cockpit, DAG shows the same scheduler state, and Review inspects a selected isolated task result. The cockpit uses the existing scheduler and lease snapshot as its source of truth. Its 1/2/4/6/8 pane layouts show actual running or dependency-ready tasks within real global capacity; changing the pane count never starts more workers. The cockpit shows a worker PID, working directory, elapsed time, configured versus reported model, sanitized activity, and changed-file counts only when available. Cost and line deltas remain `not reported` or `not computed` unless a worker supplies verified values.

| Key | Action |
| --- | --- |
| `Enter` | Start or resume; finish when all tasks are idle |
| `↑` / `↓` | Select a task |
| `P` | Pause or resume scheduling |
| `R` | Choose or rotate the selected task to another ready compatible worker |
| `E` | Edit the selected queued task prompt while paused |
| `N` | Add a task while paused |
| `C` | Cancel the selected task |
| `X` or `Ctrl+C` | Cancel all workers |
| `Q` | Finish once the graph is idle; press `Q` again after the final result to return to presets |
| `V` | Toggle a read-only diff for the selected isolated task result |
| `G` / `W` | Open the dependency DAG / worker panes |
| `B` / `I` | Open the selected worker's bounded in-memory logs / task details |
| `M` / `Y` | In a mission, inspect eligible providers / its recovery queue. In the idle Orchestrator, `Y` opens saved mission recovery; select one and press `Enter` to resume. |
| `[` / `]` | Choose the 1, 2, 4, or 8 pane layout; the display is capped by runnable capacity |
| `?` / `Esc` | Open the key guide / return to the overview |
| `Tab` / `1`–`5` | Switch Code, Orchestrator, DAG, Review, and Help without ending the mission |

From the shell, run `chaitucodes demo`; from the main app, press `2` then `D` for a clearly marked `SIMULATED` demonstration. It creates a disposable fixture, runs two deterministic fake workers in parallel, waits for both before a dependent verification task, and leaves the result in isolated task workspaces. It makes no provider, model, or network calls and does not edit the selected project. When the graph is idle, press `Q` to finish it; after the final result appears, press `Q` again to close the demo and remove its temporary files. This proves the existing engine/scheduler path with fakes; it is not live AI inference.

Worker logs are sanitized, bounded per worker, and kept in memory only by default. `NO_COLOR=1` disables ANSI color. Set `CHAITUCODES_PLAIN_TUI=1` for a plain-text, ASCII-oriented view. Narrow or short terminals use a compact focused list; resize the terminal to reflow the panes. A displayed live attempt means the configured worker adapter was invoked; it does not prove the provider accepted the request, returned the selected model, or had quota. Authentication and catalog status are shown separately from inference evidence.

Read-only analysis tasks can run in parallel. By default, writes are serialized in the selected project directory. With `--isolated-workers`, each task gets a private, secret-filtered workspace copy and independent edits can run in parallel; changes stay there and are never merged automatically. A task that depends on one edited task starts from its isolated output. Review shows task diffs and detects divergent sibling edits. Use the guarded integration commands below to prepare a clean review workspace, run an explicitly chosen local check, and apply only after explicit approval. It refuses conflicts, stale project files, symlink paths, binary output and credential-like changed content. It never commits, pushes or deploys. Test commands execute project code on the host in a separate temporary copy; they are not an OS sandbox and can have side effects, so run trusted checks only. Dependencies start only after prerequisites report success. Failures block dependents; the dashboard stays open so you can reassign and retry. Each worker process has a timeout, cancellation signal, and captured output.

### Review and integrate isolated worker results

```sh
chaitucodes mission prepare MISSION_ID [TASK_ID ...]
chaitucodes mission review MISSION_ID
chaitucodes mission verify MISSION_ID --command-json '["npm","test"]'
chaitucodes mission apply MISSION_ID --approve
chaitucodes mission rollback MISSION_ID --approve
```

`prepare` defaults to every successful isolated task and refuses conflicting sibling edits or target files changed since the mission snapshot. If task IDs are provided, their successful prerequisites are included automatically. Dependent tasks contribute their own delta, so a later task's result can build on its prerequisite without reapplying unrelated files. `review` prints a bounded diff. `verify` copies the prepared workspace again, invokes one exact local command without a shell, redirects `HOME` to a private temporary directory, omits API credentials from the child environment, and records exit status, duration and a hash of sanitized output. Verification is not an operating-system sandbox; trusted project code may still access the network or run side effects. Applying requires a successful check and `--approve`; use `--allow-unverified` only when deliberately accepting that risk. Each apply keeps a private pre-change recovery copy. Per-mission locks prevent integration commands in separate ChaituCodes processes from racing. `rollback --approve` restores an applied or interrupted transaction only if the integrated files have not changed unexpectedly.

## Saved missions and recovery

From the idle Orchestrator tab, press `Y` to browse unfinished saved missions; use Up/Down and Enter to resume. In a running mission, `Y` shows failed, blocked, cancelled, and interrupted tasks. Missions are also available through `chaitucodes missions` and `chaitucodes resume MISSION_ID`. Running tasks found after process exit are marked interrupted and never replayed automatically.

Missions are stored under `~/.chaitucodes/state/missions` with atomic checkpoints by default. Set `CHAITUCODES_STATE_DIR=/absolute/path` to use a separate local state profile; this is useful for isolated projects, CI, or a clean onboarding run. State files are owner-readable only and contain the task graph, provider assignments, attempt timing, statuses, and result metadata. Raw objective and task prompts are omitted by default. chaitucodes resume MISSION_ID re-enters missing prompts in a terminal; tasks that were running when a process stopped are marked INTERRUPTED and never retried automatically. Failed, cancelled, and interrupted tasks require an explicit dashboard reassignment to retry. Use --persist-prompts only when you want prompt text stored locally; known credential patterns are still withheld.

--global-concurrency N coordinates worker leases across ChaituCodes processes on the same machine (default 8, valid 1–32); CHAITUCODES_GLOBAL_CONCURRENCY can set the default. Processes must use the same configured limit while workers are active. Stale local-process leases are reclaimed.

`--provider-concurrency N` (default 2, valid 1–8) caps simultaneous tasks for each provider across both the scheduler and separate ChaituCodes processes; `CHAITUCODES_PROVIDER_CONCURRENCY` sets the default. Hosted model workers are grouped by gateway, so separate models on one gateway share the same cap. A provider's saved cap can be changed after its active leases finish. The global cap remains an additional machine-wide ceiling.

## Providers

CLI status distinguishes an installed executable from a verified login. Codex uses `codex login status`, and OpenCode uses `opencode auth list`; Antigravity has no documented non-inference auth status probe, so its login remains unverified. A verified login still does not prove model inference access, remaining quota, or billing eligibility. Gateway status means a live model catalog responded and is not inference evidence.

| Provider | Orchestration role |
| --- | --- |
| Codex CLI | Headless worker with structured JSON output |
| OpenCode | Headless worker with structured output |
| Antigravity CLI (`agy`) | Headless worker in session-scoped sandbox mode; terminal JSON status/response/usage are captured, but login is not pre-verified |
| Clinqy | Read-only inspection of the active browser tab |
| Cursor | Interactive IDE launch; no headless task adapter |
| Ollama | Local planner when a model is already downloaded and the service is running |
| OpenRouter, Kilo, Groq, Google AI Studio, Cloudflare Workers AI, Hugging Face, Mistral | Live model discovery; tool-capable models may be task workers after explicit opt-in |
| NVIDIA Build / NIM | Manual model configuration path; no catalog-driven worker until model and tool support are verified |
| Local vLLM | Local OpenAI-compatible models; discovery is restricted to loopback endpoints |

`chaitucodes models` queries live catalogs for configured gateways and prints your model shortlist as preferences. It does not send project files or prompts. The shortlist does not establish model availability, cost, tool support, or privacy. The command reports only models returned by each gateway at that time.

The metadata-only Model Registry adds `chaitucodes models sync [--provider ID]`, `models list`, `models report`, and `models health`; the latter three read the local cached snapshot. `models sync` fetches catalog metadata without a task prompt or project files and never calls a model for inference. A bounded remote synthetic health probe is separate and requires exact model IDs plus `--confirm`, `--remote-workers`, and `--accept-remote-privacy`; it runs sequentially, allows at most five requests, and never falls back to another provider. Use `chaitucodes mission explain-routing MISSION_ID` to inspect the saved provider eligibility evidence and policy filters for each task. See [MODEL_CATALOG.md](docs/MODEL_CATALOG.md) for details.

Run `chaitucodes setup` in macOS Terminal, or press `P` on the Code tab, to detect installed coding agents and local Ollama, then optionally save supported gateway credentials through the macOS Keychain prompt. Setup does not run inference and skips providers you do not select. Saved keys are loaded only in ChaituCodes' process for catalog discovery and model requests; gateway keys are stripped from coding-agent CLI subprocess environments. Environment variables override Keychain values. On other operating systems, configure secrets through the OS secret manager or environment; the wizard does not write plaintext key files.

The Code tab is the prompt-first entry point. Press `V` to prefer a cached model only when it is task-verified and allowed by the current privacy, budget, and remote-worker settings; Auto routing remains available. Press `M` to browse the cached Model Hub. Use Up/Down to select an endpoint, Left/Right to page, `F` to cycle access/capability filters, `P` to filter providers, and `/` to search exact model IDs. The catalog view is offline and clearly labels catalog evidence separately from untested inference; it does not refresh or call models on its own. The other tabs keep live orchestration, DAG, and review views separate from the prompt.

`--remote-workers` opts into API model task execution. When selected, a hosted model receives the task prompt and only the files requested through its restricted workspace tools. It has `list_files`, `read_file`, and (for edit tasks) `write_file`; it has no shell or test runner. Reads are bounded, common credential files and secret-like content are blocked, and existing files must be read before an edit. The live dashboard groups remote models by gateway, shows the assigned model on each task, and `R` lets you choose a compatible model/provider or rotate through them.

Use `--budget free-only --remote-workers` to restrict worker selection to local models and live catalog entries explicitly marked free. Free access can be rate-limited, unavailable, or subject to provider logging. Kilo Auto Free may send prompts and outputs to upstream providers that log or use them for model improvement. `--budget no-new-api-billing` excludes hosted model workers and account-based workers. With either budget guard, unsupported tasks stay unassigned instead of silently switching billing modes.

Use `--confidential` for local-only routing. It excludes hosted model APIs and subscription CLIs; a local vLLM endpoint is discovered only when it resolves to loopback. It cannot be combined with `--remote-workers` or `--free-api`. Ollama remains a local planner when an existing model is installed; ChaituCodes never downloads models automatically.

Only catalog entries with explicit function/tool-calling support become API workers. The OpenRouter free router is a provider-documented free, rate-limited worker option when the OpenRouter key is configured. `--free-api` uses OpenRouter Free when its key is configured; otherwise it uses Kilo Auto Free for planning metadata. Kilo Auto Free is not assigned coding work because its current docs do not guarantee tool calling. A zero price alone does not prove a free tier. Tool-free multimodal entries, rerank models, and models whose catalog does not confirm tools remain visible in `models` but are not assigned software tasks. Image/audio/video input and reranking are cataloged as capabilities for future adapters; this worker path currently handles text and workspace files only. No hosted model family is assumed free based only on its name or trial status.

## Other commands

```sh
chaitucodes                       # one objective prompt, then the live worker dashboard
chaitucodes "objective"           # start that same flow directly
chaitucodes status
chaitucodes setup                 # guided local agent and provider setup; no inference
chaitucodes demo                 # deterministic fake-worker DAG; no model calls
chaitucodes models
chaitucodes graph
chaitucodes diff
chaitucodes test
chaitucodes audit
chaitucodes clinqy page read
chaitucodes help
chaitucodes missions
chaitucodes resume MISSION_ID
```

`test` discovers Foundry checks or existing `test`, `typecheck`, `lint`, and `build` scripts in `package.json`; it does not install dependencies. API models cannot run tests; testing tasks route only to compatible CLI workers. `audit` runs Slither when installed. Results are shown as command outcomes; the app does not claim skipped checks passed.

See [MODEL_CATALOG.md](docs/MODEL_CATALOG.md) for gateway setup, privacy, pricing classification, and capability limits.

## Development checks

This project has no runtime dependency install step. Tests use Node's built-in runner:

```sh
node --test test/orchestrator/*.test.js
```
