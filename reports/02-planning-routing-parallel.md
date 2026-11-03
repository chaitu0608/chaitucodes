# Planning, routing and measured parallel execution

## Planning behavior and repair

- A read-only README question produced one plan-mode task and no changed files.
- The two-document objective explicitly stated two independent deliverables and named README.md and ARCHITECTURE.md. The deterministic explicit-scope planner produced two edit tasks with empty dependency lists and disjoint allowed paths/ownership. This was a valid, inspectable two-task DAG; it was not an LLM-generated decomposition.
- A live one-file slugify objective was incorrectly classified as complex because the verb remove appeared inside acceptance criteria. The local planner then returned an invalid/duplicate task ID after its single bounded repair. The engine rejected that response and truthfully used one conservative task; it did not claim intelligent decomposition succeeded.
- The small-scope classifier is now fixed and covered by a test that proves the one-file objective does not make a planning request. Multi-bullet and sensitive-path cases retain their conservative fallback.
- A genuinely broad model-generated DAG has not yet passed a live acceptance run. This remains a release blocker.

## Automatic routing evidence

The two parallel tasks were assigned automatically to Ollama Local / gemma4:latest. The saved routing explanation considered three records and selected only the eligible local model worker. It recorded free-only, confidential=true, remote_workers_allowed=false, and explained that selection was based on task fit, health evidence, cost, latency, privacy, and load. The selection also explicitly recorded evidence_confidence=untested at selection time; no historical quality was invented. Later live execution updated the local-only registry to tool_verified.

The worker pool was sized to the useful task count: one worker for read-only and one-file objectives, two for the two explicitly independent file deliverables. No task was broadcast to all catalog entries.

## Comparable sequential and parallel measurement

Same disposable project, same local model, same two-document objective, isolated workspaces, free-only/confidential mode:

| Run | Configured slots | Start to last finish | Worker spans | Result |
| --- | ---: | ---: | --- | --- |
| Parallel mission bd5e8330-242d-4f08-abf7-f206d11f38dd | 2 | 98.970 s | README 98.970 s; architecture 87.885 s | Both completed |
| Sequential mission b079c2e6-78c2-4320-b050-aaac550eda6b | 1 | 81.751 s | README 37.245 s; architecture 44.498 s | Both completed |

Parallel task starts were 10 ms apart. The actual overlap was 87.885 s. Parallel took 17.219 s longer, approximately 21.1% slower than the measured sequential run. The local Ollama process was observed at 100% GPU during local work. This test shows genuine concurrency, not a speedup; the model output and GPU contention vary, and this is one comparison.

The two parallel task assignments were the same model identity, not two different models. They changed only README.md and ARCHITECTURE.md in private worker copies. No worker wrote into the original ChaituCodes source tree.

## Recorded worker usage

The local worker response counters for the parallel run were 2,006 tokens total (1,586 prompt; 420 completion). The sequential run reported 2,181 (1,643 prompt; 538 completion). The additional temporary read-only, terminal-log, and small-edit missions reported 556, 1,153, and 1,779 tokens. These five run categories account for the known 7,675-token subtotal across seven task executions; the later normal-profile read-only mission and planner calls are not included. Ollama supplied no price. These are provider counters, not cost estimates.
