'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MissionStore } = require('../../orchestrator/mission_store');

function fixture(root, options = {}) {
  const store = new MissionStore({ stateDir: root });
  const prompt = 'Private objective: keep this phrase out of default mission state.';
  const tasks = [{
    id: 'task-one', title: 'Inspect source', capability: 'review', mode: 'plan',
    readOnly: true, dependencies: [], agent: 'fake-local', prompt
  }];
  const mission = store.create({
    workspace: path.join(root, 'workspace'),
    prompt,
    plan: { planning: { source: 'deterministic' }, tasks },
    options
  });
  return { store, mission, task: tasks[0], prompt };
}

test('mission checkpoints omit prompts by default and recover running work as interrupted', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-mission-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, mission, task, prompt } = fixture(root);
  let data = fs.readFileSync(store.fileFor(mission.id), 'utf8');
  assert.equal(data.includes(prompt), false);
  assert.equal(data.includes(mission.objectiveHash), true);
  assert.equal(mission.tasks[0].promptStored, false);

  store.checkpointTask(mission, {
    ...task,
    status: 'RUNNING',
    attempts: [{ provider: 'fake-local', startedAt: new Date().toISOString() }]
  });
  data = fs.readFileSync(store.fileFor(mission.id), 'utf8');
  assert.equal(data.includes(prompt), false);
  const recovered = store.load(mission.id);
  assert.equal(recovered.state, 'INTERRUPTED');
  assert.equal(recovered.tasks[0].status, 'INTERRUPTED');
  assert.equal(recovered.tasks[0].attempts[0].status, 'INTERRUPTED');
});

test('mission state saves the provider concurrency cap for safe resume', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-provider-cap-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, mission } = fixture(root, { providerConcurrency: 3 });
  const saved = store.load(mission.id, { recoverInterrupted: false });
  assert.equal(saved.options.providerConcurrency, 3);
});

test('opt-in prompt persistence stores ordinary prompts and still withholds credential-like prompts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-persist-prompts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MissionStore({ stateDir: root });
  const ordinary = 'Add a harmless settings page.';
  const testCredential = 'fixture-secret-value';
  const secretPrompt = `Use OPENAI_API_KEY=${testCredential} to call the service.`;
  const plan = { tasks: [
    { id: 'ordinary', title: 'Add settings', capability: 'code', prompt: ordinary, dependencies: [] },
    { id: 'secret', title: 'Call service', capability: 'code', prompt: secretPrompt, dependencies: [] }
  ] };
  const mission = store.create({ workspace: root, prompt: ordinary, plan, options: { persistPrompts: true } });
  const data = fs.readFileSync(store.fileFor(mission.id), 'utf8');
  assert.equal(data.includes(ordinary), true);
  assert.equal(data.includes(testCredential), false);
  assert.equal(mission.tasks[0].promptStored, true);
  assert.equal(mission.tasks[1].promptStored, false);
});

test('mission state persists only safe changed-file names for isolated review results', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-review-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, mission, task } = fixture(root);
  store.checkpointTask(mission, {
    ...task,
    status: 'SUCCEEDED',
    attempts: [],
    result: {
      success: true,
      output: 'private worker response',
      workspacePath: path.join(root, 'worker'),
      baseWorkspacePath: path.join(root, 'base'),
      baseWorkspaceHash: 'fixture-base-hash',
      workspaceHash: 'fixture-hash',
      changedFiles: ['src/app.js']
    }
  });
  const saved = store.load(mission.id, { recoverInterrupted: false });
  assert.deepEqual(saved.tasks[0].result.changedFiles, ['src/app.js']);
  assert.equal(saved.tasks[0].result.baseWorkspacePath, path.join(root, 'base'));
  assert.equal(saved.tasks[0].result.baseWorkspaceHash, 'fixture-base-hash');
  assert.equal(fs.readFileSync(store.fileFor(mission.id), 'utf8').includes('private worker response'), false);
});

test('failed atomic checkpoint leaves the previous mission file intact and removes its temp file', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-atomic-checkpoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, mission } = fixture(root);
  const file = store.fileFor(mission.id);
  const before = fs.readFileSync(file, 'utf8');
  const originalRename = fs.renameSync;
  fs.renameSync = () => { throw new Error('simulated checkpoint crash'); };
  try {
    assert.throws(() => store.save({ ...mission, state: 'FAILED' }), /simulated checkpoint crash/);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.readdirSync(path.dirname(file)).some(name => name.includes('.tmp-')), false);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
});
