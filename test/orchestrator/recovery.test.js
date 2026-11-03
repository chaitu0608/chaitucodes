'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MissionStore } = require('../../orchestrator/mission_store');
const { OrchestrationEngine } = require('../../orchestrator/engine');

const fakeProvider = {
  id: 'fake-local', label: 'Deterministic local worker', status: 'ready',
  configured: true, mode: 'cli', costClass: 'local', orchestratable: true,
  capabilities: ['code', 'review', 'testing', 'docs'],
  toolCapabilities: ['list_files', 'read_file', 'write_file', 'local_test_runner']
};

test('resume runs only queued work, preserves completed results, and never repeats interrupted side effects', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-recovery-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'source.txt'), 'original');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MissionStore({ stateDir });
  const prompt = 'deterministic task instructions';
  const tasks = [
    { id: 'completed', title: 'Completed first', capability: 'code', mode: 'edit', readOnly: false, dependencies: [], agent: fakeProvider.id, prompt },
    { id: 'queued', title: 'Queued safe work', capability: 'code', mode: 'edit', readOnly: false, dependencies: ['completed'], agent: fakeProvider.id, prompt },
    { id: 'interrupted', title: 'External side effect was uncertain', capability: 'code', mode: 'edit', readOnly: false, dependencies: [], agent: fakeProvider.id, prompt },
    { id: 'blocked-child', title: 'Depends on interrupted work', capability: 'code', mode: 'edit', readOnly: false, dependencies: ['interrupted'], agent: fakeProvider.id, prompt }
  ];
  const mission = store.create({
    workspace, prompt, plan: { planning: { source: 'test' }, tasks },
    options: { globalConcurrency: 2, providerConcurrency: 3, persistPrompts: true }
  });
  store.checkpointTask(mission, {
    ...tasks[0], status: 'SUCCEEDED',
    startedAt: new Date(Date.now() - 1000).toISOString(), finishedAt: new Date().toISOString(),
    attempts: [{ provider: fakeProvider.id, startedAt: new Date(Date.now() - 1000).toISOString(), status: 'SUCCEEDED' }],
    result: { success: true, provider: fakeProvider.id, output: 'sensitive result text must not be stored' }
  });
  store.checkpointTask(mission, {
    ...tasks[2], status: 'RUNNING', startedAt: new Date().toISOString(),
    attempts: [{ provider: fakeProvider.id, startedAt: new Date().toISOString() }]
  });

  const calls = [];
  const engine = new OrchestrationEngine(workspace, {
    env: { ...process.env, HOME: root, PATH: '' },
    stateDir,
    providerProbe: async () => [fakeProvider],
    workerRunner: async (task, provider, workerWorkspace) => {
      calls.push(task.id);
      fs.writeFileSync(path.join(workerWorkspace, task.id + '.done'), provider.id);
      return { success: true, provider: provider.id, output: 'simulated ' + task.id };
    }
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const result = await engine.resumeMission(mission.id, { dashboard: false, globalConcurrency: 2 });

  assert.deepEqual(calls, ['queued']);
  assert.equal(result.tasks.find(task => task.id === 'completed').status, 'SUCCEEDED');
  assert.equal(result.tasks.find(task => task.id === 'queued').status, 'SUCCEEDED');
  assert.equal(result.tasks.find(task => task.id === 'interrupted').status, 'INTERRUPTED');
  assert.equal(result.tasks.find(task => task.id === 'blocked-child').status, 'BLOCKED');
  const saved = store.load(mission.id);
  assert.equal(saved.tasks.find(task => task.id === 'completed').status, 'COMPLETED');
  assert.equal(saved.tasks.find(task => task.id === 'interrupted').status, 'INTERRUPTED');
  assert.equal(saved.options.providerConcurrency, 3, 'resume keeps the saved cap when no override is supplied');
  const persisted = fs.readFileSync(store.fileFor(mission.id), 'utf8');
  assert.equal(persisted.includes('sensitive result text must not be stored'), false);
});

test('independent edit workers run concurrently in separate workspaces without merging', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-parallel-isolated-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'src', 'shared.txt'), 'base');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let active = 0;
  let maxActive = 0;
  const planner = {
    createExecutionDAG: async () => ({
      planning: { source: 'test planner' },
      tasks: ['edit-one', 'edit-two'].map(id => ({
        id, title: id, capability: 'code', mode: 'edit', readOnly: false,
        dependencies: [], prompt: 'Write an isolated edit.'
      }))
    })
  };
  const engine = new OrchestrationEngine(workspace, {
    env: { ...process.env, HOME: root, PATH: '' },
    stateDir,
    planner,
    providerProbe: async () => [fakeProvider],
    workerRunner: async (task, provider, workerWorkspace) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 80));
      fs.writeFileSync(path.join(workerWorkspace, 'src', 'shared.txt'), task.id);
      active -= 1;
      return { success: true, provider: provider.id, output: task.id };
    }
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const result = await engine.runPipeline('Create two independent edits.', {
    dashboard: false, concurrency: 2, globalConcurrency: 2, isolatedWorkers: true
  });
  assert.equal(maxActive, 2);
  assert.ok(result.tasks.every(task => task.status === 'SUCCEEDED'));
  assert.notEqual(result.tasks[0].result.workspacePath, result.tasks[1].result.workspacePath);
  assert.equal(fs.readFileSync(path.join(workspace, 'src', 'shared.txt'), 'utf8'), 'base');
  assert.equal(result.tasks[0].result.changed, true);
  assert.equal(result.tasks[1].result.changed, true);
});

test('default recovery asks for missing prompts in memory and does not persist them', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-prompt-reentry-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MissionStore({ stateDir });
  const task = {
    id: 'needs-prompt', title: 'Queued work', capability: 'code', mode: 'edit',
    readOnly: false, dependencies: [], agent: fakeProvider.id, prompt: 'original private task prompt'
  };
  const mission = store.create({
    workspace, prompt: 'private objective', plan: { tasks: [task] },
    options: { globalConcurrency: 1, persistPrompts: false }
  });
  let workerCalls = 0;
  const engine = new OrchestrationEngine(workspace, {
    env: { ...process.env, HOME: root, PATH: '' },
    stateDir,
    providerProbe: async () => [fakeProvider],
    workerRunner: async () => { workerCalls += 1; return { success: true, output: 'done' }; }
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  await assert.rejects(engine.resumeMission(mission.id, { dashboard: false }), /Re-enter prompts/);
  assert.equal(workerCalls, 0);
  const result = await engine.resumeMission(mission.id, {
    dashboard: false,
    promptForTask: async () => 're-entered private instructions'
  });
  assert.equal(workerCalls, 1);
  assert.equal(result.tasks[0].status, 'SUCCEEDED');
  const data = fs.readFileSync(store.fileFor(mission.id), 'utf8');
  assert.equal(data.includes('original private task prompt'), false);
  assert.equal(data.includes('re-entered private instructions'), false);
  assert.equal(JSON.parse(data).tasks[0].promptStored, false);
});
