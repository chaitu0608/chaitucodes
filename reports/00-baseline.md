# Baseline, preservation and rollback

Observed: 2026-11-03 (Asia/Kolkata). This report refreshes prior evidence for the existing installation; it does not replace older milestone reports.

## Installation and source

- Source tree: /Users/chaitu0608/.chaitucodes
- Installed command: /Users/chaitu0608/.local/bin/chaitucodes, symlink to /Users/chaitu0608/.chaitucodes/chaitucodes.js.
- The installed target exists. The repository has no package.json, so this is the existing local CLI installation, not an npm package.
- Current commit is 8d3a9b0. The working tree already contained substantial uncommitted implementation and report files. I did not reset, commit, push, publish, deploy, or replace the CLI.
- A pre-existing interrupted mission 93175c35-3efe-48b2-ac41-73f74fed7038 remains INTERRUPTED. It was not resumed, cancelled, or edited. One new read-only acceptance mission was added to the normal state store; it completed with no content changes.

## Recovery snapshot

Before this acceptance work, source, tests, and documentation were archived outside the application:

- Archive: /private/tmp/chaitucodes-baseline-20261103.tar.gz
- Size: 221,606 bytes; 76 entries; file mode 600.
- SHA-256: eed22b4f1327f1e8e0e08d1bb7d0731e07889c1d9fcce89a437b918cff1ba52c
- The snapshot excludes Git history, runtime mission state, local credentials, and provider secrets.

Rollback: verify the archive checksum, extract it into a new temporary directory, compare against the installed tree, and restore only the specific acceptance hunks after review. Never extract over the live project; the archive is not a backup of mutable runtime state.

## Baseline and final checks

- Prior acceptance report recorded 136/136 passing before this turn.
- Final syntax checks passed for chaitucodes.js, orchestrator/planner.js, and orchestrator/api_worker.js.
- Final command: node --test test/orchestrator/*.test.js — 138 passed, 0 failed, 0 skipped.
- Installed smoke commands passed: chaitucodes --help, chaitucodes missions, chaitucodes models health, and chaitucodes --confidential models health.
- A help alias regression was fixed: --help and -h now route to the existing help screen; the application was not rebuilt.
- The full regression run covered the existing implementation plus one-file planner classification and worker telemetry regressions.

## Minimal fixes made

- chaitucodes.js: accept --help and -h through the existing help route.
- orchestrator/planner.js: do not treat a single-file edit as broad merely because acceptance criteria contain multiple action verbs; multi-deliverable and sensitive-path fallback remains conservative.
- orchestrator/api_worker.js: terminate listed/read/written tool events with newlines so the live log pane receives complete lines.
- Tests: mission_cli.test.js, routing.test.js, and api_worker.test.js.

Worker results were never applied to this ChaituCodes source tree. The two integration applies in the acceptance evidence target disposable Git fixtures only.
