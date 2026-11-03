'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createSimulatedDemo } = require('../../orchestrator/simulated_demo');

test('SIMULATED demo runs through the real engine: workers overlap, dependency waits, and outputs stay isolated', async t => {
  const demo = createSimulatedDemo();
  t.after(() => demo.cleanup());
  t.mock.method(console, 'log', () => {});
  const intervals = new Map();
  const originalRunner = demo.engine.workerRunner;
  let fetchCalls = 0;
  demo.engine.fetchImpl = async () => {
    fetchCalls += 1;
    throw new Error('A deterministic demo must not make a network request.');
  };
  demo.engine.workerRunner = async (task, provider, workspace, context) => {
    const span = { startedAt: performance.now(), workspace, provider: provider.id };
    intervals.set(task.id, span);
    const result = await originalRunner(task, provider, workspace, context);
    span.endedAt = performance.now();
    return result;
  };

  let ready = null;
  const result = await demo.engine.runPipeline(demo.objective, {
    ...demo.options,
    missionObjective: demo.objective,
    missionController: {
      onReady: value => { ready = value; },
      onUpdate() {}
    }
  });

  assert.ok(ready, 'engine exposed its actual TUI and scheduler to the controller');
  assert.equal(ready.plan.tasks.length, 3);
  assert.equal(result.success, true);
  assert.equal(result.missionState, 'COMPLETED');
  assert.ok(result.tasks.every(task => task.status === 'SUCCEEDED'));
  assert.equal(fetchCalls, 0, 'no network or model request was made');

  const backend = intervals.get('demo-backend-review');
  const frontend = intervals.get('demo-frontend-review');
  const verify = intervals.get('demo-verify');
  assert.ok(backend && frontend && verify);
  assert.ok(backend.startedAt < frontend.endedAt && frontend.startedAt < backend.endedAt,
    'the two independent fake workers had a measured overlap');
  assert.ok(verify.startedAt >= Math.max(backend.endedAt, frontend.endedAt),
    'the dependent worker starts only after both prerequisite workers finish');

  const taskRows = new Map(result.tasks.map(task => [task.id, task]));
  const workspaces = [...intervals.values()].map(item => item.workspace);
  assert.equal(new Set(workspaces).size, 3, 'each task used a separate workspace');
  for (const task of result.tasks) {
    assert.equal(task.result.workspacePath, intervals.get(task.id).workspace);
    assert.ok(path.resolve(task.result.workspacePath).startsWith(path.resolve(demo.root) + path.sep));
  }
  const artifact = path.join(taskRows.get('demo-verify').result.workspacePath, 'MISSION_CONTROL_DEMO_RESULT.md');
  assert.equal(fs.existsSync(artifact), true);
  assert.equal(fs.existsSync(path.join(demo.workspaceDir, 'MISSION_CONTROL_DEMO_RESULT.md')), false,
    'simulated file output did not modify the real source workspace');
  const mission = demo.engine.missionStore.load(result.missionId, { recoverInterrupted: false });
  assert.equal(mission.options.simulated, true, 'saved mission is clearly marked as simulated');
});
