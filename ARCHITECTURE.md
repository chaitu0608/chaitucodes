# ChaituCodes architecture and current limits

## Design goal

ChaituCodes is a local, terminal-first control plane for engineering work across different repositories and stacks. A run starts with one objective, builds a dependency graph, assigns each task to a compatible installed worker, and keeps the graph steerable while work is running. Ethereum is one detected project type; the launcher and planner do not assume it.

The distinct design choice is to make the **task graph and its evidence** the center of the interface. Providers are interchangeable workers with declared capabilities and an execution adapter. The graph records why each task was routed, what it depends on, its attempts, current state, and recent output. Analysis may run in parallel. Writes are serialized in a shared checkout; `--isolated-workers` gives independent edit tasks separate copies so they can run in parallel.

## Preserved base and changes

| Area | Existing behavior | Current implementation |
| --- | --- | --- |
| Terminal app | Five-tab launcher, project status, presets, graph view, diffs and help | Kept; defaults to the current project directory and describes any detected stack |
| Provider launch | Launch installed coding tools and utilities | Kept; inventory distinguishes headless workers, launch-only apps, browser utility and planners |
| Orchestration | Sequential, project-specific assumptions and incomplete worker lifecycle | Validated dependency graph, bounded parallel analysis, serialized edits, process timeout/cancel, task retry/reassignment |
| Routing | Provider status was easy to confuse with authentication and task suitability | Capability and budget filtering; status is an install/probe result, with authentication and quotas explicitly unverified; planned tasks are spread across the least-assigned compatible workers |
| Operator controls | Limited visibility into parallel work | Paused-before-start mission-control view, live task state/output, pause/resume, reassign, edit queued instructions, add a task and cancel |
| Planning | Solidity/Foundry-shaped plans | Stack-neutral metadata discovery plus validated model plan or deterministic project-neutral fallback |
| Model ecosystem | No model catalog or API workers | Live gateway discovery, user-priority preferences, capability-based tool-worker adapters, budget guards, and explicit remote/local-only modes |
| Disclosure log | Static project/hackathon wording and brittle date assumptions | Logs actual attempted workers and task outcome to `AI_USAGE.md` only when that file already exists |

The existing `quality_gate.js`, `self_healer.js`, and `worktree.js` files are preserved for compatibility and are not called by the generic runner. Their previous checks assumed Foundry/Slither, their retry prompts assumed Solidity, and worktree cleanup could delete branches or force-remove directories. They need a separate safe redesign before they can become generic orchestration components.

## Run lifecycle

1. Discover a small amount of project topology (manifest names, selected script names, top-level names, and instruction-file presence). Do not send source files to the planner.
2. Use an available local Ollama model first. Only contact a hosted free planner when `--free-api` is explicitly set: OpenRouter Free when configured, otherwise Kilo Auto Free. Otherwise use a deterministic plan template.
3. Validate the task schema and dependency graph, then route each task by capability, configured budget mode, and current planned provider load.
4. Show the graph paused in an interactive terminal. The operator can change queued prompts, reassign stopped work, add tasks, resume, or cancel.
5. Run independent work within the configured process-wide and provider-wide lease limits. Writes are serialized in the project directory by default; with `--isolated-workers`, separate task copies can be edited concurrently. Dependencies wait for a successful worker exit; failures block downstream tasks until reassigned and retried.
6. Record a concise disclosure row only when the project already has `AI_USAGE.md`.

## Isolated result integration

An isolated mission retains each task's baseline as well as its result workspace. `mission prepare` computes each worker's own delta, automatically includes successful prerequisites, and builds a private review workspace. It refuses divergent sibling outputs and files changed in the project since the mission snapshot. `mission verify` runs one explicitly supplied local command in a separate temporary copy with shell invocation disabled and API credential variables omitted. This reduces accidental leakage but is not an OS sandbox; project code can still perform side effects. `mission apply --approve` rechecks target files, saves a private recovery copy, and applies only reviewed worker outputs. A per-mission local lease prevents concurrent integration commands across CLI processes. `mission rollback --approve` restores the transaction only when affected files still match the applied state. Applying files one by one is not a filesystem-wide atomic swap; a durable journal permits explicit recovery if a process is interrupted.

## Provider and budget behavior

| Route | Current role | Cost guard |
| --- | --- | --- |
| Codex CLI, OpenCode, Antigravity CLI | Headless task workers when their CLI probe succeeds | Uses the user's configured account; authentication, model choice, quotas and billing state are not inspectable here |
| Cursor | Interactive launch | Not selected as a worker because no headless adapter was verified |
| Clinqy | Read-only active-tab context utility | Not selected as a code worker |
| Ollama | Local task planner | Uses an already-installed model; it does not download one |
| OpenRouter, Kilo, Groq, Google AI Studio, Cloudflare, Hugging Face, Mistral | Live catalog; explicit opt-in API workers when model metadata reports tool support; OpenRouter/Kilo free planner routes | Hosted data policies, pricing, free quotas, and model availability vary |
| NVIDIA Build / NIM | Manual setup discovery only | No automatic worker until model and tool support are verified |
| Local vLLM | OpenAI-compatible local model catalog and worker | Endpoint must use loopback; local compute is user-managed |

`--budget free-only` is a hard exclusion of account workers. It allows local models and live catalog entries explicitly marked free. The default `configured-account` mode may use existing subscription or API accounts. `no-new-api-billing` excludes hosted API and account workers, so tasks that lack a local tool provider remain unassigned. These modes are routing rules, not a guarantee of a provider's billing terms.

`--remote-workers` is required before hosted API catalogs feed task routing. An API worker can list, read, and (for edit tasks) write workspace files, but cannot run shell commands or tests. It refuses protected credential paths, symlinks, oversized files, content matched by the credential redactor, and edits to existing files not read during that run. `--confidential` excludes hosted APIs and subscription CLIs and only allows local workers. It cannot be combined with the hosted planner or remote-worker flags.

`chaitucodes models` reads configured provider catalogs without sending the workspace prompt or source. Its P0/P1/P2 output is a user preference list matched against the live catalog. Tool-free entries, rerankers, and multimodal models remain discoverable but are not task workers; this adapter currently supports text and workspace-file input only. See [docs/MODEL_CATALOG.md](docs/MODEL_CATALOG.md) for provider details.

## Safety and evidence boundaries

- Worker processes are launched with argument arrays, not shell-built command strings.
- API model workers use a bounded file-tool adapter and receive source only when a selected hosted/local model requests that file; they have no shell or test runner.
- Hosted catalogs are contacted for orchestration only with `--remote-workers`; `--confidential` restricts task routing to local workers.
- Codex gets its read-only or workspace-write sandbox mode; Antigravity gets its documented session sandbox flag; OpenCode uses its plan agent for read-only tasks. These provider settings are not a complete operating-system sandbox.
- The worker prompt requests no credential access, deployments, broadcasts, publishing, commits, pushes, merges or destructive external actions. This is an instruction to the provider, not a guaranteed enforcement layer.
- A worker's exit code of zero means that provider turn ended successfully. It does **not** prove that tests ran or that its changes are correct. Use the project's explicit checks and inspect the final diff.
- No automatic commit, merge, deployment, broadcast or cross-agent write overlap is part of this pipeline.
- Free model catalogs, rate limits, CLI behavior and account quotas change. The status probe does not validate login, future quota, model availability or price.

## Gaps, ordered by value

1. **Real provider validation:** perform a small disposable-project run with explicitly authorized authenticated workers. Current adapter success, catalog entries, and deterministic fakes do not prove real inference or task quality.
2. **Project context and handoffs:** build a portable, privacy-aware project context store with bounded task-specific retrieval, durable artifacts, and summaries linked to source evidence.
3. **Measured routing optimization:** collect verified latency, outcome, context-fit, and cost evidence before adapting routing scores. Current preference and load ranking does not learn from real task quality.
4. **Portable workflows and SDK:** define a versioned JSON workflow format and stable embedding interface, then validate export/import and host-application use without changing the existing CLI architecture.
5. **Onboarding and release packaging:** test a clean macOS/Linux installation, secure provider setup, and documented first mission. Public package availability, distribution, and release readiness remain unverified.
6. **Specialized models:** implement bounded multimodal and retrieval adapters before routing vision/audio/video/rerank entries as workers.

The workbench intentionally keeps its current dependency-free Node CLI. It uses [OpenCode's CLI event format](https://docs.opencode.ai/docs/cli/) for live worker output, [Ollama's chat API](https://docs.ollama.com/api/chat) for local planning, and current provider catalog/tool APIs described in [MODEL_CATALOG.md](docs/MODEL_CATALOG.md). Durable graph recovery, isolated writes, and project-aware check approval remain future work; adding a larger orchestration framework is not required for this model integration.
