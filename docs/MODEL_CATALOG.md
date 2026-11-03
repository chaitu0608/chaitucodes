# Model and gateway integration

ChaituCodes treats the supplied model shortlist as routing preferences. It does not treat names in that shortlist as proof that a model exists, is currently offered by a gateway, supports tools, or is free. `chaitucodes models` checks the live catalogs available to this machine and shows which exact entries can be used by the current worker adapter.

## Current adapters

| Gateway | Discovery | Worker support | Cost treatment |
| --- | --- | --- | --- |
| OpenRouter | Live `/models` catalog | Catalog-confirmed tool models and the `openrouter/free` tool router | Free only for a provider-documented free variant or the free router; zero price alone is not evidence |
| Kilo Gateway | Live public model catalog; API key is optional for its public/free route | Individual models only when catalog metadata confirms tools; `kilo-auto/free` is used for planning only | Free only for a provider-documented free variant or free route; Auto Free can select upstream providers with different data policies |
| Groq | Live model catalog | Current chat models use the documented local tool-calling API; audio and moderation endpoints are excluded | Account quota/pricing; no blanket free claim |
| Google AI Studio | Live Gemini model list | Only entries with explicit tool-support metadata | Model and account tier determine pricing/data handling |
| Cloudflare Workers AI | Account model search API | Only entries with explicit tool-support metadata | Metered catalog; account free allocation is not treated as a per-model guarantee |
| Hugging Face Inference Providers | Live model list | Only when all listed route providers report tool support | Provider/model pricing and credits vary |
| Mistral Studio | Live model catalog | Only entries with function-calling capability | Account/trial pricing; not assumed free |
| NVIDIA Build / NIM | Shown as manual setup | Not enabled as an automatic worker until a model endpoint and tool contract can be verified | Trial access does not imply permanent free usage |
| Local vLLM | Live OpenAI-compatible catalog at a loopback URL | Tool-capable local models | Local compute; the URL must resolve to localhost or loopback |

OpenRouter and Kilo catalogs change over time. The CLI evaluates the current response on each catalog query or opted-in orchestration run. The model names, model IDs, context sizes, tool support, and free prices shown by providers can change after discovery. Catalog metadata is not proof that a model can complete a task. Unknown price, health, context, privacy, or tool capability stays unknown until evidence is available.

## Model registry commands

The existing `chaitucodes models` command remains the live catalog view. These additional commands operate on a local, owner-only metadata snapshot:

```sh
chaitucodes models sync
chaitucodes models sync --provider kilo
chaitucodes models list --search nemotron --filter coding --limit 50
chaitucodes models report --format json
chaitucodes models health
chaitucodes --remote-workers models probe --model kilo:EXACT_MODEL_ID --tier free --max-requests 1 --confirm --accept-remote-privacy
chaitucodes mission explain-routing MISSION_ID
```

`models sync` fetches catalog metadata only. It sends no project objective, prompt, or source file, and makes no inference call. Provider-specific catalog sync may require credentials and can return incomplete data when a provider is unconfigured or unavailable. Exact endpoint identity includes both provider and model ID. Snapshots retain withdrawn/stale records for comparison and mark old catalog or inference evidence stale; they do not turn old records into current availability.

`models health` reads previously recorded probe evidence and makes no request. `models probe` is a separate, explicit remote synthetic inference operation. It requires exact cached IDs, a provider-documented free chat model, `--confirm`, `--remote-workers`, and `--accept-remote-privacy`; it is capped at five sequential requests and eight output tokens per request, with no fallback. The probe is not run automatically by catalog sync or orchestration. Provider quota, logging, and data handling still apply.

In the existing five-tab TUI, press `M` on the Launcher tab to browse the cached Model Hub. Up/Down selects an endpoint, Left/Right changes pages, `F` cycles access/capability filters, `P` cycles providers, and `/` searches. This view reads the local snapshot only; use `chaitucodes models sync` to refresh it deliberately.

Routing uses typed task profiles and hard policy filters before ranking candidates. Free-only routing requires explicit free-variant evidence, not a zero price field by itself. Hosted workers require `--remote-workers`; confidential tasks remain local. A recorded synthetic chat probe establishes only that a bounded chat request succeeded at that time; it does not prove tool use, code quality, or task success. Each task's bounded routing explanation can be read with `mission explain-routing`.

Task contracts carry required tools, allowed paths, dependencies, privacy class, acceptance criteria, and timeout. `allowedPaths` are literal relative file/directory scopes, not glob patterns. The scheduler does not automatically retry tasks based on `maxRetries`; this avoids repeating tasks with uncertain effects. Reassignment or retry remains an explicit operator action.

## Shortlist handling

The supplied P0/P1/P2 names (Nemotron, Cohere North, Recursive, Thinking Machines, Dots, Poolside, Gemma, Xing, Kimi, DeepSeek, Qwen, GLM, Hermes, GPT-OSS, Mistral/Devstral, Llama, and Muse) are kept as preference labels. When an exact or recognizable live catalog match appears, `models` reports the gateway and model ID. A preference is not an installed model, an API key, or a price promise.

Vision, audio, video, and reranker entries may appear in the catalog. The current task worker is text/file based: it cannot upload screenshots, audio, video, or a retrieval candidate set to specialized models. These models are therefore shown for discovery but are not assigned as code workers. Tool-free models are visible but do not become task workers.

## Opt-in and data flow

`--remote-workers` is required before hosted model inventories are used for task assignment. Catalog calls contain provider authentication only; they do not contain the workspace objective or files. With `--free-api`, ChaituCodes uses the OpenRouter free planner when an OpenRouter key exists; without one, it uses Kilo Auto Free. Both planners receive project metadata only, not source file contents. Kilo Auto Free may route prompts and outputs to upstream providers that log them or use them for improvement, so do not use it for confidential metadata.

During a remote-worker run, a selected API worker receives the task prompt and any file contents it explicitly requests using `read_file`. It can write workspace files through `write_file`, but it has no shell, network, test, deployment, commit, or merge tool. Test tasks remain with CLI workers.

The adapter blocks common credential file names, symlink paths, binary files, oversized reads, and content that matches the built-in credential redactor. It limits each file read/write to 256 KiB, total reads to 1 MiB, and tool calls to 24 per task. It requires an existing file to have been read in the same run before replacing it. This is defense in depth, not a substitute for provider privacy review or a hardened OS sandbox.

Use `--confidential` to keep task routing local. It excludes account CLI and hosted API workers; local Ollama may plan, and a tool-capable vLLM endpoint can execute tasks only when configured on loopback. Do not use hosted/free gateways with confidential source code. Kilo warns that its free route can send prompts to providers that log or use them for model improvement.

## Configuration

Run `chaitucodes setup` in an interactive macOS Terminal for guided onboarding. It detects installed coding agents and the local Ollama service, offers the supported hosted gateways, and lets you skip any provider. For selected providers, macOS Keychain asks for each credential without placing the value in a shell command, environment file, project file, or chat. Setup performs presence/auth checks only; it makes no inference calls. Saved credentials are loaded into the CLI process when routing or syncing catalogs, and environment variables take precedence. The CLI removes gateway credentials before starting coding-agent CLI subprocesses.

The recognized environment variables (for non-macOS setups or existing shell-managed secrets) are:

- OpenRouter: `OPENROUTER_API_KEY`
- Kilo: `KILO_API_KEY` (optional for public catalog/free routing)
- Groq: `GROQ_API_KEY`
- Google AI Studio: `GEMINI_API_KEY` or `GOOGLE_API_KEY`
- Cloudflare Workers AI: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
- Hugging Face: `HF_TOKEN` or `HUGGINGFACEHUB_API_TOKEN`
- Mistral Studio: `MISTRAL_API_KEY`
- NVIDIA Build: `NVIDIA_API_KEY` or `NVIDIA_NIM_API_KEY` (manual setup only)
- Local vLLM: `VLLM_BASE_URL`, for example `http://127.0.0.1:8000/v1`

Kilo supports anonymous public catalog/free routing, so it can be used without saving a key. Local vLLM is configured through `VLLM_BASE_URL`; Ollama is detected directly. On systems without macOS Keychain, use the operating system's secret manager or environment variables; the wizard fails closed and never writes a plaintext credential file. The CLI never rotates accounts or reuses browser/session tokens.

After setup, use `chaitucodes models sync` to update catalog metadata. This does not send inference requests. Hosted models are still excluded from task routing unless the run explicitly includes `--remote-workers`; `--confidential` continues to force local routing.

## References

- [OpenRouter model list and free models](https://openrouter.ai/docs/api-reference/list-available-models), [free model catalog](https://openrouter.ai/collections/free-models/), and [free router](https://openrouter.ai/openrouter/free/apps)
- [Kilo model and provider catalog](https://kilo.ai/docs/gateway/models-and-providers) and [usage and billing](https://kilo.ai/docs/gateway/usage-and-billing)
- [Groq model catalog](https://console.groq.com/docs/models), [API reference](https://console.groq.com/docs/api-reference), and [tool use/model support](https://console.groq.com/docs/tool-use/overview)
- [Gemini model list API](https://ai.google.dev/api/models), [OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai/), and [pricing/data terms](https://ai.google.dev/gemini-api/docs/pricing)
- [Cloudflare Workers AI OpenAI compatibility](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/), [model API](https://developers.cloudflare.com/api/resources/ai/subresources/models/), and [pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [Hugging Face chat completion providers](https://huggingface.co/docs/inference-providers/tasks/chat-completion) and [provider model catalog](https://huggingface.co/docs/inference-providers/hub-api)
- [Mistral model list](https://docs.mistral.ai/api/endpoint/models) and [tool calling](https://docs.mistral.ai/capabilities/function_calling/)
- [NVIDIA Build API example](https://build.nvidia.com/openai/gpt-oss-20b?nim=self-hosted&section=deploy)
- [vLLM OpenAI-compatible server](https://docs.vllm.ai/en/latest/serving/openai_compatible_server/)
