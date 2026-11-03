# Provider and model evidence

## Provider setup observed

The installed CLI displays Connect Providers from the main Code view and also supports chaitucodes setup. I ran setup with a temporary HOME and the supported credential environment variables unset, then selected skip. The wizard made no inference request, displayed no credential values, and completed with no provider configured or Keychain item changed.

The isolated detection output was:

- Codex CLI: installed; unauthenticated in the temporary-home check; worker adapter present but task unverified.
- OpenCode: installed; authentication unknown in the temporary-home check; task unverified.
- Antigravity CLI: installed; authentication unknown in the temporary-home check; task unverified.
- Ollama Local: one local model detected; authentication not required.
- Cursor: IDE-only for this purpose; Clinqy: read-only browser utility; Grokbot: offline.
- Supported hosted gateway setup listed OpenRouter, Kilo, Groq, Gemini, Cloudflare, Hugging Face, Mistral, and NVIDIA with their access/privacy notes.
- No hosted gateway was selected, configured, probed, or used in these acceptance runs. The temporary-home CLI statuses are not claims about the user's ordinary login sessions.

The flow currently offers connect/skip and masked macOS Keychain setup for selected gateway keys. A tested remove/disable lifecycle is not available in this acceptance evidence. Do not enter keys into this chat. The local interactive route is chaitucodes setup; official CLI sign-in actions shown by the wizard are codex login, opencode auth login, or finishing Antigravity sign-in in its app. Account entitlement and billing must be checked locally.

## Cached catalog versus callable models

The normal all-catalog snapshot observed at 2026-11-02T12:18:38.616Z contains 366 listed entries:

- Kilo: 365
- Ollama: 1
- Cached access tiers: account 350, provider-documented-free variant 15, local 1.
- Cached endpoint types: chat 296, unknown 60, audio 7, image 3.
- All 366 entries were untested in that general catalog snapshot. Its metadata sync made zero inference calls.

Those are timestamped cached classifications, not current availability guarantees and not proof that 366 endpoints work. A fresh Kilo metadata refresh attempted during this acceptance run failed with fetch failed, so the current complete Kilo catalog and pagination behavior were not verified. The cached free labels do not establish usable quota or billing eligibility now.

## Actual local model evidence

- Provider: Ollama Local.
- Exact model: gemma4:latest; ChaituCodes worker ID model:ollama:gemma4:latest.
- Live inference and tool/file use succeeded on real missions in isolated workspaces, including one read-only answer, two independent parallel document tasks, and one small code task. The small code task required human review correction before passing its check.
- Normal product state now records the local-only Gemma endpoint as tool_verified. Command: chaitucodes --confidential models health; observed one tool_verified endpoint, checked 2026-11-02T22:40:21.031Z.
- The general catalog health view still correctly reports its 366 catalog records as untested. Confidential and general catalog snapshots are separate; use --confidential to inspect local-only evidence.
- Ollama reported the model on 100% GPU during the slow small-edit run. Local compute cost is user-managed and was not priced.

## Spend, privacy and remaining connection work

All live engineering tasks in this report used localhost Ollama with --confidential, --budget free-only, and remote workers off. No hosted model inference, paid call, purchase, or quota bypass occurred. The provider returned token counters for worker tasks but no price. Known counters are recorded in reports/02-planning-routing-parallel.md; planner usage was not fully reported by the provider, so the counter subtotal is not a total-cost estimate.

A second authenticated model was not available for this test. Installed CLI presence does not prove authentication or worker capability. To test another model, complete an official local login or configure a provider with the local wizard, explicitly choose an allowed free/account budget and privacy profile, then authorize a bounded exact-model request. No such request was made.
