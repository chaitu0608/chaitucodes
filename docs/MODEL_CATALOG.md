# Model and gateway integration

ChaituCodes treats the supplied model shortlist as routing preferences. It does not treat names in that shortlist as proof that a model exists, is currently offered by a gateway, supports tools, or is free. `chaitucodes models` checks the live catalogs available to this machine and shows which exact entries can be used by the current worker adapter.

## Current adapters

| Gateway | Discovery | Worker support | Cost treatment |
| --- | --- | --- | --- |
| OpenRouter | Live `/models` catalog | Catalog-confirmed tool models and the `openrouter/free` tool router | Free only for explicitly zero-priced entries or the free router; otherwise account-priced |
| Kilo Gateway | Live public model catalog; API key is optional for its public/free route | Individual models only when catalog metadata confirms tools; `kilo-auto/free` is used for planning only | A model must be explicitly marked free; Auto Free can select upstream providers with different data policies |
| Groq | Live model catalog | Current chat models use the documented local tool-calling API; audio and moderation endpoints are excluded | Account quota/pricing; no blanket free claim |
| Google AI Studio | Live Gemini model list | Only entries with explicit tool-support metadata | Model and account tier determine pricing/data handling |
| Cloudflare Workers AI | Account model search API | Only entries with explicit tool-support metadata | Metered catalog; account free allocation is not treated as a per-model guarantee |
| Hugging Face Inference Providers | Live model list | Only when all listed route providers report tool support | Provider/model pricing and credits vary |
| Mistral Studio | Live model catalog | Only entries with function-calling capability | Account/trial pricing; not assumed free |
| NVIDIA Build / NIM | Shown as manual setup | Not enabled as an automatic worker until a model endpoint and tool contract can be verified | Trial access does not imply permanent free usage |
| Local vLLM | Live OpenAI-compatible catalog at a loopback URL | Tool-capable local models | Local compute; the URL must resolve to localhost or loopback |

OpenRouter and Kilo catalogs change over time. The CLI evaluates the current response on each catalog query or opted-in orchestration run. The model names, model IDs, context sizes, tool support, and free prices shown by providers can change after discovery.

## Shortlist handling

The supplied P0/P1/P2 names (Nemotron, Cohere North, Recursive, Thinking Machines, Dots, Poolside, Gemma, Xing, Kimi, DeepSeek, Qwen, GLM, Hermes, GPT-OSS, Mistral/Devstral, Llama, and Muse) are kept as preference labels. When an exact or recognizable live catalog match appears, `models` reports the gateway and model ID. A preference is not an installed model, an API key, or a price promise.

Vision, audio, video, and reranker entries may appear in the catalog. The current task worker is text/file based: it cannot upload screenshots, audio, video, or a retrieval candidate set to specialized models. These models are therefore shown for discovery but are not assigned as code workers. Tool-free models are visible but do not become task workers.

## Opt-in and data flow

`--remote-workers` is required before hosted model inventories are used for task assignment. Catalog calls contain provider authentication only; they do not contain the workspace objective or files. With `--free-api`, ChaituCodes uses the OpenRouter free planner when an OpenRouter key exists; without one, it uses Kilo Auto Free. Both planners receive project metadata only, not source file contents. Kilo Auto Free may route prompts and outputs to upstream providers that log them or use them for improvement, so do not use it for confidential metadata.

During a remote-worker run, a selected API worker receives the task prompt and any file contents it explicitly requests using `read_file`. It can write workspace files through `write_file`, but it has no shell, network, test, deployment, commit, or merge tool. Test tasks remain with CLI workers.

The adapter blocks common credential file names, symlink paths, binary files, oversized reads, and content that matches the built-in credential redactor. It limits each file read/write to 256 KiB, total reads to 1 MiB, and tool calls to 24 per task. It requires an existing file to have been read in the same run before replacing it. This is defense in depth, not a substitute for provider privacy review or a hardened OS sandbox.

Use `--confidential` to keep task routing local. It excludes account CLI and hosted API workers; local Ollama may plan, and a tool-capable vLLM endpoint can execute tasks only when configured on loopback. Do not use hosted/free gateways with confidential source code. Kilo warns that its free route can send prompts to providers that log or use them for model improvement.

## Configuration

Set provider credentials in the shell environment; the CLI does not load or print `.env` files. The recognized variables are:

- OpenRouter: `OPENROUTER_API_KEY`
- Kilo: `KILO_API_KEY` (optional for public catalog/free routing)
- Groq: `GROQ_API_KEY`
- Google AI Studio: `GEMINI_API_KEY` or `GOOGLE_API_KEY`
- Cloudflare Workers AI: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
- Hugging Face: `HF_TOKEN` or `HUGGINGFACEHUB_API_TOKEN`
- Mistral Studio: `MISTRAL_API_KEY`
- NVIDIA Build: `NVIDIA_API_KEY` or `NVIDIA_NIM_API_KEY` (manual setup only)
- Local vLLM: `VLLM_BASE_URL`, for example `http://127.0.0.1:8000/v1`

Keep keys in your secret manager or shell profile with appropriate permissions. Do not paste them into a task prompt. The CLI never rotates accounts or reuses browser/session tokens.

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
