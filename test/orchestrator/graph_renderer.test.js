'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { GraphRenderer } = require('../../ui/graph_renderer');
const { displayWidth } = require('../../orchestrator/telemetry_tui');

test('live graph stages independent tasks together and draws only declared dependency edges', () => {
  const graph = GraphRenderer.renderLiveDAG([
    { id: 'alpha', title: 'Build API', capability: 'code', status: 'RUNNING', dependencies: [] },
    { id: 'beta', title: 'Write docs', capability: 'docs', status: 'QUEUED', dependencies: [] },
    { id: 'gamma', title: 'Verify API', capability: 'testing', status: 'QUEUED', dependencies: ['alpha'] }
  ], { width: 150, plain: true });

  assert.match(graph, /STAGE 01 · 2 independent task/);
  assert.match(graph, /STAGE 02 · 1 independent task/);
  assert.match(graph, /alpha\s+──▶\s+gamma/);
  assert.doesNotMatch(graph, /beta\s+──▶\s+gamma/);
  assert.match(graph, /No dependency edges declared|DEPENDENCY EDGES/);
});

test('live graph shows worker/model identity and sanitizes credential-like labels and terminal controls', () => {
  const graph = GraphRenderer.renderLiveDAG([{
    id: 'secret-task',
    title: 'Write API_KEY=fixture-secret docs',
    capability: 'docs',
    status: 'SUCCEEDED',
    agent: 'local',
    dependencies: [],
    result: { model: 'gemma4:latest' }
  }], {
    width: 80,
    plain: true,
    providerLabels: { local: 'Ollama Local' }
  });

  assert.match(graph, /Ollama Local/);
  assert.match(graph, /gemma4:latest/);
  assert.match(graph, /API_KEY=\[redacted\]/);
  assert.doesNotMatch(graph, /fixture-secret|\u001b/);
});

test('live graph identifies missing prerequisites and cycles instead of drawing invented edges', () => {
  const graph = GraphRenderer.renderLiveDAG([
    { id: 'left', title: 'Left task', dependencies: ['right'] },
    { id: 'right', title: 'Right task', dependencies: ['left', 'not-in-plan'] }
  ], { width: 90, plain: true });

  assert.match(graph, /dependency cycle detected/);
  assert.match(graph, /missing prerequisite not-in-plan/);
  assert.match(graph, /left\s+──▶\s+right/);
  assert.match(graph, /right\s+──▶\s+left/);
});

test('live graph keeps the selected task visible in a bounded graph window and labels offscreen endpoints', () => {
  const graph = GraphRenderer.renderLiveDAG([
    { id: 'a', title: 'Root A', dependencies: [] },
    { id: 'b', title: 'Root B', dependencies: [] },
    { id: 'c', title: 'Selected child', dependencies: ['b'] }
  ], {
    width: 72,
    plain: true,
    selectedIndex: 2,
    selectedId: 'c',
    maxTasks: 1,
    compact: true
  });

  assert.match(graph, /Showing tasks 3-3 of 3/);
  assert.match(graph, /> ○ QUEUED · Selected child/);
  assert.match(graph, /b \(offscreen\)\s+──▶\s+c/);
});

test('live graph wraps node fields to the requested terminal width', () => {
  const graph = GraphRenderer.renderLiveDAG(Array.from({ length: 5 }, (_, index) => ({
    id: 'task-' + index,
    title: 'A deliberately long task title with readable details ' + index,
    capability: 'engineering',
    agent: 'provider-name',
    dependencies: index ? ['task-' + (index - 1)] : []
  })), { width: 64, plain: true, compact: true, maxTasks: 4 });

  for (const line of graph.split('\n')) assert.ok(displayWidth(line) <= 64, 'line exceeds width: ' + line);
});

test('Mission Control graph view uses real scheduler task and worker data', async t => {
  const { EventEmitter } = require('node:events');
  const { TelemetryTUI } = require('../../orchestrator/telemetry_tui');
  const scheduler = new EventEmitter();
  scheduler.tasks = [
    { id: 'ui', title: 'Build terminal screen', capability: 'frontend', agent: 'codex', status: 'RUNNING', dependencies: [] },
    { id: 'docs', title: 'Document command', capability: 'docs', agent: 'ollama', status: 'QUEUED', dependencies: [] },
    { id: 'verify', title: 'Verify screen', capability: 'testing', agent: 'codex', status: 'QUEUED', dependencies: ['ui'] }
  ];
  scheduler.getSnapshot = () => scheduler.tasks.map(task => ({ ...task }));
  const tui = new TelemetryTUI('Live graph integration', { embedded: true, plainMode: true });
  tui.attach(scheduler, [
    { id: 'codex', label: 'Codex CLI', modelId: 'gpt-6-luna' },
    { id: 'ollama', label: 'Ollama Local', modelId: 'gemma4:latest' }
  ]);
  t.after(() => tui.stop());
  tui.viewMode = 'dag';

  const panel = tui.renderPanel({ width: 160, rows: 45 }).join('\n');
  assert.match(panel, /LIVE ORCHESTRATION DAG/);
  assert.match(panel, /Codex CLI/);
  assert.match(panel, /gpt-6-luna/);
  assert.match(panel, /Ollama Local/);
  assert.match(panel, /STAGE 01 \| 2 independent task/);
  assert.match(panel, /ui\s+--▶\s+verify/);
  assert.doesNotMatch(panel, /docs\s+--▶\s+verify/);
});
