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
chaitucodes --persist-prompts run "Resume this mission later without re-entering prompts"
chaitucodes missions
chaitucodes resume MISSION_ID
```

The default workspace is the current directory. No project type is assumed.

## Mission Control

Interactive runs open on a paused plan so you can inspect and steer it before workers start.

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
| `Q` | Finish once the graph is idle |

Read-only analysis tasks can run in parallel. By default, writes are serialized in the selected project directory. With --isolated-workers, each task gets a private, secret-filtered workspace copy and independent edits can run in parallel; changes stay in those workspaces and are never merged automatically. A task that depends on one edited task starts from that task's isolated output. Conflicting dependency workspaces stop safely for manual resolution. Dependencies start only after prerequisites report success. Failures block dependents; the dashboard stays open so you can reassign and retry. Each worker process has a timeout, cancellation signal, and captured output. No automatic commits, branch merges, or deployments occur.

## Saved missions and recovery

Missions are stored under ~/.chaitucodes/state/missions with atomic checkpoints. State files are owner-readable only and contain the task graph, provider assignments, attempt timing, statuses, and result metadata. Raw objective and task prompts are omitted by default. chaitucodes resume MISSION_ID re-enters missing prompts in a terminal; tasks that were running when a process stopped are marked INTERRUPTED and never retried automatically. Failed, cancelled, and interrupted tasks require an explicit dashboard reassignment to retry. Use --persist-prompts only when you want prompt text stored locally; known credential patterns are still withheld.

--global-concurrency N coordinates worker leases across ChaituCodes processes on the same machine (default 8, valid 1–32); CHAITUCODES_GLOBAL_CONCURRENCY can set the default. Processes must use the same configured limit while workers are active. Stale local-process leases are reclaimed.

## Providers

CLI status means the executable probe succeeded. Gateway status means a live model catalog responded; neither proves a future inference request or quota will succeed.

| Provider | Orchestration role |
| --- | --- |
| Codex CLI | Headless worker with structured JSON output |
| OpenCode | Headless worker with structured output |
| Antigravity CLI (`agy`) | Headless worker in session-scoped sandbox mode |
| Clinqy | Read-only inspection of the active browser tab |
| Cursor | Interactive IDE launch; no headless task adapter |
| Ollama | Local planner when a model is already downloaded and the service is running |
| OpenRouter, Kilo, Groq, Google AI Studio, Cloudflare Workers AI, Hugging Face, Mistral | Live model discovery; tool-capable models may be task workers after explicit opt-in |
| NVIDIA Build / NIM | Manual model configuration path; no catalog-driven worker until model and tool support are verified |
| Local vLLM | Local OpenAI-compatible models; discovery is restricted to loopback endpoints |

`chaitucodes models` queries live catalogs for configured gateways and prints your model shortlist as preferences. It does not send project files or prompts. The shortlist does not establish model availability, cost, tool support, or privacy. The command reports only models returned by each gateway at that time.

`--remote-workers` opts into API model task execution. When selected, a hosted model receives the task prompt and only the files requested through its restricted workspace tools. It has `list_files`, `read_file`, and (for edit tasks) `write_file`; it has no shell or test runner. Reads are bounded, common credential files and secret-like content are blocked, and existing files must be read before an edit. The live dashboard groups remote models by gateway, shows the assigned model on each task, and `R` lets you choose a compatible model/provider or rotate through them.

Use `--budget free-only --remote-workers` to restrict worker selection to local models and live catalog entries explicitly marked free. Free access can be rate-limited, unavailable, or subject to provider logging. Kilo Auto Free may send prompts and outputs to upstream providers that log or use them for model improvement. `--budget no-new-api-billing` excludes hosted model workers and account-based workers. With either budget guard, unsupported tasks stay unassigned instead of silently switching billing modes.

Use `--confidential` for local-only routing. It excludes hosted model APIs and subscription CLIs; a local vLLM endpoint is discovered only when it resolves to loopback. It cannot be combined with `--remote-workers` or `--free-api`. Ollama remains a local planner when an existing model is installed; ChaituCodes never downloads models automatically.

Only catalog entries with explicit function/tool-calling support become API workers. The OpenRouter free router is a free, rate-limited worker option when the OpenRouter key is configured. `--free-api` uses OpenRouter Free when its key is configured; otherwise it uses Kilo Auto Free for planning metadata. Kilo Auto Free is not assigned coding work because its current docs do not guarantee tool calling. Tool-free multimodal entries, rerank models, and models whose catalog does not confirm tools remain visible in `models` but are not assigned software tasks. Image/audio/video input and reranking are cataloged as capabilities for future adapters; this worker path currently handles text and workspace files only. No hosted model family is assumed free based only on its name or trial status.

## Other commands

```sh
chaitucodes status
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
