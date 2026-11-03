# Missions, integration and terminal evidence

All write demonstrations used disposable Git projects and isolated per-task workspaces. No worker changes were applied to /Users/chaitu0608/.chaitucodes.

## Scenario evidence

| Scenario | Result | Evidence |
| --- | --- | --- |
| D1 Read-only | PASS | Normal installed CLI mission 00e56b66-d88a-4f1c-8ec9-412008105725 completed one plan-mode task on Ollama Local / gemma4:latest; changedFiles was empty. |
| D2 Small edit | PASS with human correction | Mission 992b610f-1c29-4d44-9b58-fef658a981e0. Seeded slugify test failed before the worker. The model's first output had a duplicate function and poor cleanup code; review rejected it. The isolated worker copy was corrected to one concise implementation, its test passed, the diff was reviewed, ChaituCodes controlled verification passed, and the approval-gated apply changed only src/slug.js in the disposable repository. npm test passed again after apply. |
| D3 Parallel coding | PASS for one real local model | Mission bd5e8330-242d-4f08-abf7-f206d11f38dd completed two independent, disjoint document tasks with measured 87.885 s overlap. The staged two-file change passed npm test, was reviewed, explicitly applied to the disposable fixture, and npm test passed again. |
| D4 Distinct-model team | BLOCKED | Only Ollama gemma4:latest was a verified callable worker in this run. A second authenticated model/provider was unavailable; no substitute or fake was used. |
| D5 Failure and recovery | NOT TESTED live | Regression tests cover timeout, cancellation, interrupted recovery, failure propagation, retry, and leases. This run did not inject a live model outage, HTTP 429, or process interruption. |
| D6 Permissions/no spend | PASS for exercised path | All live model tasks ran with confidential mode, free-only budget, and remote worker opt-in off; read-only mission wrote no content. No hosted or paid inference occurred. |
| D7 Provider setup/teardown | BLOCKED | Fresh temporary-home provider wizard was shown and safely skipped. Local Ollama missions succeeded, but this run did not configure/remove/disable a provider; current wizard's tested path has no proven teardown lifecycle. |
| D8 Full catalog | BLOCKED | Cached inventory has 366 entries from 2026-11-02T12:18:38Z. Current Kilo catalog refresh failed with fetch failed; a full current catalog and pagination test could not be performed. |

## Live terminal trace

The actual installed ChaituCodes terminal interface showed a running local worker with its model identity, task state, slots 1/1, confidential ON, and remote OFF. After completion, the Logs view showed:

    22:26:04 tool | Listed 3 workspace entries.
    22:26:19 tool | Wrote OBSERVABILITY.md (394 bytes).
    Showing 1-2 of 2; logs are not persisted by default.

This trace is mission 76b21edb-7aed-4838-9c86-6b50bc1d6acc. It followed the live telemetry newline fix. The mission result stayed in its isolated review workspace; it was not applied. The earlier two-task run showed two simultaneously RUNNING panes with the same exact local model identity.

## Review, verification and approvals

- Parallel integration stage c5ed0233-8b57-4cae-be63-7c472f6dd461; verification passed; apply transaction ca2775b0-4384-4ec2-9492-bd8072950d2b. Post-apply npm test printed Acceptance fixture docs verified.
- Small-edit stage d40501b3-0ef0-4e40-aa6f-f75cc399be78; controlled verification command was the argument array npm test; verification passed; apply transaction 15fc196a-f128-4ddf-8c7c-eaaaca48d833. Post-apply npm test printed slug tests passed.
- Earlier staged checks caught bad generated content before final pass. Human review corrected the isolated result; do not treat raw model output as flawless.
- Regression suite also proves state checkpoints, interrupted tasks not replayed automatically, cross-process leases, private workspaces, diff conflicts, cancellation, secret redaction, read-only planning, and budget guards.
- The existing user project was not the integration target. The new completed read-only mission in its normal state store preserved the pre-existing interrupted mission.
