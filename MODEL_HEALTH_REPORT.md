# Model Health Report

- Snapshot: `2bf6359a-2d1c-4e18-b9de-8559b480cb76`
- Catalog observed: 2026-11-02T12:18:38.616Z
- Inference requests made: 0
- Catalog entries returned: 366
- Explicit free variants: 15
- Chat/responses entries: 296
- Chat/responses entries advertising tool calling: 292
- Aliases returned: 0
- Inference states: untested=366
- Task profile cells: 5124 (untested=5124)

## Provider catalog results

| Provider | Catalog status | Entries | Credential state | Privacy | Error |
| --- | --- | ---: | --- | --- | --- |
| OpenRouter | unconfigured | 0 | missing | remote_unknown | — |
| Kilo Gateway | available | 365 | not_required | remote_logging_disclosed | — |
| Groq | unconfigured | 0 | missing | remote_unknown | — |
| Google AI Studio | unconfigured | 0 | missing | remote_unknown | — |
| Cloudflare Workers AI | unconfigured | 0 | missing | remote_unknown | — |
| Hugging Face Inference Providers | unconfigured | 0 | missing | remote_unknown | — |
| Mistral Studio | unconfigured | 0 | missing | remote_unknown | — |
| NVIDIA Build / NIM | unconfigured | 0 | missing | remote_unknown | — |
| Local vLLM | unconfigured | 0 | not_required | local | — |
| Ollama Local | available | 1 | not_required | local | — |

## Verification boundary

This is a metadata-only audit. The public Kilo catalog returned 365 entries; the local Ollama catalog returned one installed model. Other configured gateways were not configured in the environment used for this snapshot. Catalog presence and advertised tool support do not establish authentication, callable inference, valid tool calls, or task quality.

No inference probes were run. All catalog models remain `untested`; all task scores/sample counts remain unknown/zero. No inference quota or model cost was consumed. The Kilo gateway documents remote logging/data-use concerns, so its models are not suitable for confidential inputs by default.

## Provider-documented free variant IDs

- `kilo:cohere/north-mini-code:free`
- `kilo:dots-studio/dots-3-note-preview:free`
- `kilo:inclusionai/ling-3.1-flash-1019-free`
- `kilo:kilo-auto/free`
- `kilo:liquid/lfm-2.5-2.6b:free`
- `kilo:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`
- `kilo:nvidia/nemotron-3-ultra-550b-a55b:free`
- `kilo:nvidia/nemotron-3.5-content-safety:free`
- `kilo:nvidia/nemotron-3.5-lightning:free`
- `kilo:nvidia/nemotron-3.5-super-vl:free`
- `kilo:openrouter/free`
- `kilo:recursive/flint-v1.0:free`
- `kilo:reflection/beam-free`
- `kilo:stealth/glyph-cluster`
- `kilo:xingchen-agi/xing4.0-29b-a4b:free`

## Preference matches

| Priority | Preference label | Match confidence | Exact endpoint |
| --- | --- | --- | --- |
| P0 | Cohere North Mini Code | family-or-name | `kilo:cohere/north-mini-code:free` |
| P0 | NVIDIA Nemotron 3 Ultra | family-or-name | `kilo:nvidia/nemotron-3-ultra-550b-a55b` |
| P0 | NVIDIA Nemotron 3 Ultra | family-or-name | `kilo:nvidia/nemotron-3-ultra-550b-a55b:free` |
| P0 | NVIDIA Nemotron 3.5 Lightning | exact-id | `kilo:nvidia/nemotron-3.5-lightning` |
| P0 | NVIDIA Nemotron 3.5 Lightning | family-or-name | `kilo:nvidia/nemotron-3.5-lightning:free` |
| P0 | NVIDIA Nemotron 3.5 Super VL | exact-id | `kilo:nvidia/nemotron-3.5-super-vl` |
| P0 | NVIDIA Nemotron 3.5 Super VL | family-or-name | `kilo:nvidia/nemotron-3.5-super-vl:free` |
| P1 | Dots3-Note Preview | family-or-name | `kilo:dots-studio/dots-3-note-preview:free` |
| P1 | Google Gemma 4 26B A4B | family-or-name | `kilo:google/gemma-4-26b-a4b-it` |
| P1 | Recursive Flint | family-or-name | `kilo:recursive/flint-v1.0:free` |
| P1 | Thinking Machines Inkling | exact-id | `kilo:thinkingmachines/inkling` |
| P1 | Thinking Machines Inkling Small | exact-id | `kilo:thinkingmachines/inkling-small` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4-flash` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4-flash-0731` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4-flash-vision-exp` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4-pro` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4-pro-0813` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4.1-flash` |
| P2 | DeepSeek V4 / V4 Flash | family-or-name | `kilo:deepseek/deepseek-v4.1-flash-1017` |
| P2 | Kimi K3 / K3.1 | family-or-name | `kilo:fireworks/ember-1` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-3.1-70b-instruct` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-3.1-8b-instruct` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-3.2-1b-instruct` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-3.2-3b-instruct` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-3.3-70b-instruct` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-4-maverick` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-4-scout` |
| P2 | Meta Llama | family-or-name | `kilo:meta-llama/llama-guard-4-12b` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/devstral-2512` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-large` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-large-2407` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-large-2512` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-large-4-0` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-medium-3` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-medium-3-5` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-medium-3.1` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-nemo` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-saba` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-small-24b-instruct-2501` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-small-2603` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-small-3.1-24b-instruct` |
| P2 | Mistral / Devstral | family-or-name | `kilo:mistralai/mistral-small-3.2-24b-instruct` |
| P2 | Kimi K3 / K3.1 | exact-id | `kilo:moonshotai/kimi-k3` |
| P2 | Kimi K3 / K3.1 | family-or-name | `kilo:moonshotai/kimi-k3.1-pro` |
| P2 | Hermes 4 | family-or-name | `kilo:nousresearch/hermes-4-405b` |
| P2 | NVIDIA Nemotron 3 Nano Omni | family-or-name | `kilo:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` |
| P2 | GPT-OSS | family-or-name | `kilo:openai/gpt-oss-120b` |
| P2 | GPT-OSS | family-or-name | `kilo:openai/gpt-oss-20b` |
| P2 | GPT-OSS | family-or-name | `kilo:openai/gpt-oss-safeguard-20b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-122b-a10b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-27b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-35b-a3b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-397b-a17b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-9b` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-flash-02-23` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-plus-02-15` |
| P2 | Qwen 3.5 | family-or-name | `kilo:qwen/qwen3.5-plus-20260420` |
| P2 | Xing4.0 29B A4B | family-or-name | `kilo:xingchen-agi/xing4.0-29b-a4b:free` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.5` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.5-air` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.5v` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.6` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.6v` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.7` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-4.7-flash` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5-turbo` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.1` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.2` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.3` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.3-flash` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.3-flashx` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5.3-prime` |
| P2 | GLM family | family-or-name | `kilo:z-ai/glm-5v-turbo` |

## Snapshot comparison and freshness

Comparison: `no_previous_snapshot`. No prior runtime snapshot existed, so entries cannot be called newly discovered or withdrawn relative to an earlier inventory. This snapshot is current at sync time and catalog evidence expires for routing after 24 hours; refresh with `chaitucodes models sync` before treating catalog listing as current. Inference evidence expires after seven days.
