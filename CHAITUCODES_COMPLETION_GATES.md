# ChaituCodes Completion Gates

ChaituCodes is complete for its initial public v1.0 release when all five measurable gates below pass. Reaching Phase 8 means the first public release is ready; it does not mean future development ends.

| Gate | Definition of done | Current status | Evidence still needed |
| --- | --- | --- | --- |
| Real functionality | Multiple authenticated agents successfully complete a real engineering project. | Not yet passed. Current worker and hosted-model execution coverage is deterministic/fake; no real mission was run. | With explicit authorization, run a bounded project in a disposable repository using multiple authenticated providers; retain task outputs and verification results. |
| Reliability | Recovery, isolation, cancellation, dependency handling, and regression tests are verified. | Deterministic suite passes: 113/113, including staged integration, approval, drift checks, cross-process locks, and rollback recovery. Real-provider recovery remains unverified. | Repeat key failure/recovery cases with authorized real workers; verify interrupted side effects are not replayed. |
| Optimization | Routing produces useful results without unnecessary workers or cost. | Policy filters and free-only safeguards are implemented; live quality/cost optimization is not measured. | Compare a small authorized task across eligible routes; record completion quality, latency, actual or explicitly unverified cost, and unnecessary calls avoided. |
| Usability | A new developer installs, configures, and runs a mission without manual code changes. | Not yet passed. The installed CLI works in its current environment; a clean-user onboarding run has not been verified. | Test a documented fresh installation and provider setup in a clean profile, then complete one mission using only documented commands. |
| Portability | Workflows can be exported, and the engine can be embedded in another application. | Not yet passed. | Define and test a versioned workflow export/import format and a minimal embedding API in a separate host application. |

## Release rule

Do not call ChaituCodes complete because the catalog is large, the TUI looks finished, or deterministic tests alone pass. Call the initial product complete when every gate above has concrete evidence and Phase 8 ships an open-source v1.0 with production hardening and real-world validation. Later versions may continue beyond that release.

Live model validation must remain opt-in and bounded. Catalog discovery is not proof of authentication, callable inference, task success, or cost.
## User roadmap status (2026-11-02)

| Phase | Goal | Status backed by current evidence | Remaining work |
| --- | --- | --- | --- |
| 1 | Core orchestration, recovery, isolation | Implemented; 113 deterministic regressions and recovery UI smoke pass. | Real-provider crash/side-effect recovery remains unverified. |
| 2 | Real AI worker execution | Provider adapters and opt-in execution path exist; one local Ollama model completed planning, two read tasks, and an isolated file-write task in a synthetic CLI mission. | The mission needed attention because no eligible provider could run its testing task. No hosted model worker completed an end-to-end project in this session. |
| 3 | Live multi-pane workers dashboard | Existing dashboard reads the scheduler and supports 1/2/4/6/8 panes; simulation and pseudo-terminal flows verified. | Live provider task execution remains unverified. |
| 4 | Model intelligence and autopilot | Cached discovery, routing policy, health-probe command, Model Hub, and evidence labels are implemented. | The registry still records all 366 entries as untested; a separate local mission proved one Ollama model callable but did not write registry probe evidence. Hosted entries remain untested. |
| 5 | Code, integrate, test, review | A local Ollama worker wrote a scoped file to an isolated workspace; the separate prepare/review/verify/apply workflow passed on a disposable fixture. | The full mission stopped at its automated testing task because no eligible test-capable worker was available. No hosted provider generated a real project change. |
| 6 | Project Brain, context optimization, portable workflows | Not complete. | Build and verify a versioned portable workflow format and project-context export/optimization. |
| 7 | Exportable orchestration SDK and public onboarding | Not complete. | Publish a stable local SDK surface and verify a clean developer setup. |
| 8 | Open-source release, production hardening, real-world validation | Not ready for release. | Live multi-provider validation and production/onboarding checks are open; GitHub push remains paused per the user's prior instruction. |

This table separates implemented local behavior from provider, portability, and release evidence that has not been collected.
