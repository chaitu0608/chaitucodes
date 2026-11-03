# Packaging and clean-install status

## Existing installation

- Installed entry point remains /Users/chaitu0608/.local/bin/chaitucodes, linked to the existing source executable.
- A direct installed-command --help smoke test passed, including the corrected -h/--help aliases.
- The application has no package.json. npm pack, package allowlisting, tarball install, npx behavior, and publish readiness were not tested and are not claimed.
- No clean Linux/macOS account or VM, second-host migration, old-state migration, uninstall/reinstall, or update-preservation test was performed.
- No versioned portable workflow export/import was demonstrated.
- No GitHub push, npm publication, deployment, or system-wide replacement occurred.

## Why Stage B is deferred

The supplied ship mission requires Stage A internal blockers to be repaired and honestly reported before packaging. Current blockers include provider connect/remove/disable lifecycle verification, an unproven broad live planner, live failure/recovery scenario, and a fresh full catalog. The distinct-model gate also remains blocked on an authenticated second backend. Building a package now would not resolve those functional and onboarding gaps.

## Safe local smoke and demo

Run from a disposable project directory after connecting an approved local worker:

    chaitucodes --help
    chaitucodes --confidential models health
    chaitucodes --workspace /path/to/disposable-project --confidential --budget free-only --isolated-workers --global-concurrency 2 --provider-concurrency 2

In the UI, enter an objective, review the queued plan, press Enter to start, use B for sanitized worker logs, G for the DAG, V for review/diff, then finish through the existing controls. For integration, use mission prepare, mission review, mission verify with an explicit command JSON array, and mission apply --approve only on a disposable project after reviewing the diff. Do not apply this demo to the ChaituCodes source repository.
