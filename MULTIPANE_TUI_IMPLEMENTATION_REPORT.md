# ChaituCodes Phase 3: Live Multipane TUI

## Outcome

Phase 3 extends the existing five-tab terminal app and its existing scheduler-backed mission cockpit. It does not introduce a second scheduler, event bus, UI dependency, or parallel orchestration path. The panes reflect task and lease state already produced by the orchestrator; choosing a larger pane layout never starts extra workers.

The cockpit now offers 1, 2, 4, and 8 pane presets, capped by available global worker capacity and dependency-ready tasks. It reflows for narrow and short terminals and terminal resize. Pane and detail views display task lifecycle, worker assignment, reported PID and workspace, elapsed time, bounded sanitized output, model evidence, provider readiness, lease capacity, and recovery state only when those values exist. Unknown model, inference, quota, cost, and line-delta values stay explicitly unknown.

## User controls

The existing five tabs and mission flow remain in place. From an active mission, `G` opens the DAG, `W` worker panes, `B` logs, `I` task details, `M` eligible providers, `Y` recovery, `V` the isolated diff, `?` help, and `Esc` returns to the overview. `[` and `]` select the 1/2/4/8 layout. `Tab` and `1`–`5` continue to switch the existing studio tabs. Existing pause, assignment, edit, add, cancellation-confirmation, and finish controls remain available.

`NO_COLOR=1` disables color. `CHAITUCODES_PLAIN_TUI=1` selects a plain ASCII-oriented screen without terminal cursor-control escapes. Logs remain in memory only, are redacted and escape-stripped, and are bounded to 64 streams/workers, 100 lines per worker, and 100 recent global entries.

## Safety and truthfulness

- The current `--budget free-only`, `--confidential`, and explicit `--remote-workers` guards remain enforced. The UI reports those settings and filters eligible providers accordingly.
- Provider installation, authentication, adapter eligibility, actual worker invocation, selected/configured model, and model-reported result are displayed as separate evidence. The UI does not infer a successful inference from a CLI login or catalog response.
- Cancellation still asks for confirmation. Diff review is read-only, isolated changes are never auto-merged, and uncertain external side effects are not retried during recovery.
- No hosted inference, provider catalog request, paid action, deployment, Git commit, or push was performed for Phase 3.

## Changed files

- `orchestrator/telemetry_tui.js` — responsive panes and detail views over scheduler/lease state; truthful status labels; bounded, sanitized logs; plain mode; resize and render coalescing.
- `orchestrator/engine.js` — emits configured model and simulated/live execution-mode metadata to the existing cockpit.
- `orchestrator/lease_manager.js` — exposes provider slot counts and limits in the existing safe capacity snapshot.
- `chaitucodes.js` — routes the new cockpit keys while preserving the five-tab navigation and performs terminal cleanup on exit/signals.
- `ui/help_tour.js`, `ui/diff_viewer.js` — document the added controls and honor no-color/plain output.
- `README.md` — adds the cockpit workflow, controls, limits, and truthful simulation/live-attempt descriptions.
- `test/orchestrator/mission_control.test.js` — adds rendering, responsive layout, safety, redaction, bounds, and interaction coverage.
- `test/orchestrator/engine.test.js`, `test/orchestrator/lease_manager.test.js`, `test/orchestrator/mission_cli.test.js` — cover event metadata, provider-capacity disclosure without credentials, and plain/no-color CLI behavior.

All other existing files and uncommitted Phase 2 work were preserved. The Phase 3 staging tree differed from the installed tree only in the files listed above before installation. The launcher remains the same symlink to `~/.chaitucodes/chaitucodes.js`.

## Verification

- Full orchestrator regression suite: **74 passed, 0 failed** (`node --test --test-reporter=spec test/orchestrator/*.test.js`). The Phase 2 baseline recorded 68 passing tests.
- Focused Mission Control suite: **7 passed, 0 failed**.
- JavaScript syntax checks passed for all changed executable JavaScript files.
- The deterministic child-process concurrency test measured **251 ms of overlap** between two independent fake worker processes. The simulated mission test also checks parallel workers, dependency waiting, and isolated outputs. These are deterministic local fakes, not hosted model calls.
- A high-volume renderer test sanitized 2,000 output events in about **149 ms** and confirmed one coalesced render timer remained pending.
- `NO_COLOR`/plain CLI, redaction, ANSI/OSC stripping, output bounds, cancellation confirmation, provider safety filtering, layout widths, and diff containment are covered by tests.

## Reproduction

From a project directory, run `chaitucodes`, switch to tab `2`, then press `D` to start the clearly marked deterministic `SIMULATED` walkthrough. It uses fake workers, makes no provider/network calls, and does not edit the selected project. Use `G`, `W`, `B`, `I`, `M`, `Y`, or `?` to inspect the existing mission state. Press `Q` to finish once idle and again after the result to close the demo. For text-only output, launch with `CHAITUCODES_PLAIN_TUI=1 NO_COLOR=1 chaitucodes`.

## Limitations and next phase

- No live hosted worker inference was requested or performed. Provider acceptance, model selection, quota, and actual cost therefore remain unverified and are displayed as such.
- The cockpit observes missions running in its current CLI process; it does not attach to another already-running ChaituCodes process.
- Guided new-mission planning and provider/model configuration remain in the existing flow; Phase 3 does not add the Model Hub UI.
- Pane count is a view preference. The scheduler and shared lease manager remain the authority for actual parallelism.

Next phase: build the Model Hub UI on these verified truthful status and routing foundations, with live catalog discovery clearly separated from worker execution and no provider call until the user opts in.
