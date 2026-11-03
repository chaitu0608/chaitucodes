'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DAGScheduler, validateGraph } = require('../../orchestrator/scheduler');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function waitForState(scheduler, state) {
  return new Promise(resolve => {
    const listener = event => {
      if (event.state === state) {
        scheduler.removeListener('run', listener);
        resolve(event);
      }
    };
    scheduler.on('run', listener);
  });
}

test('runs independent read-only work in parallel and keeps writes exclusive', async () => {
  const scheduler = new DAGScheduler({ concurrency: 3, maxConcurrentWrites: 1 });
  let active = 0;
  let maxReaders = 0;
  let writeStartedAt = 0;
  const startTime = Date.now();
  const tasks = [
    { id: 'read-a', title: 'Read A', agent: 'codex', readOnly: true, dependencies: [] },
    { id: 'read-b', title: 'Read B', agent: 'agy', readOnly: true, dependencies: [] },
    { id: 'write', title: 'Write', agent: 'codex', readOnly: false, dependencies: [] }
  ];
  const result = await scheduler.start(tasks, async task => {
    active += 1;
    if (task.readOnly) maxReaders = Math.max(maxReaders, active);
    else writeStartedAt = Date.now();
    await wait(task.readOnly ? 35 : 5);
    active -= 1;
    return { success: true };
  });
  assert.equal(maxReaders, 2);
  assert.ok(writeStartedAt - startTime >= 30, 'writer starts after parallel readers finish');
  assert.deepEqual(result.map(task => task.status), ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);
});

test('enforces provider caps in the scheduler while allowing other providers to run', async () => {
  const scheduler = new DAGScheduler({
    concurrency: 3,
    providerConcurrency: 1,
    providerKeyForAgent: agent => agent.startsWith('codex-') ? 'codex' : agent
  });
  const active = new Map();
  const maximum = new Map();
  const started = new Map();
  const finished = new Map();
  const tasks = [
    { id: 'codex-a', title: 'Codex A', agent: 'codex-model-a', readOnly: true, dependencies: [] },
    { id: 'codex-b', title: 'Codex B', agent: 'codex-model-b', readOnly: true, dependencies: [] },
    { id: 'agy-a', title: 'Antigravity A', agent: 'agy', readOnly: true, dependencies: [] }
  ];
  const result = await scheduler.start(tasks, async task => {
    const key = task.agent.startsWith('codex-') ? 'codex' : task.agent;
    const count = (active.get(key) || 0) + 1;
    active.set(key, count);
    maximum.set(key, Math.max(maximum.get(key) || 0, count));
    started.set(task.id, Date.now());
    await wait(35);
    finished.set(task.id, Date.now());
    active.set(key, active.get(key) - 1);
    return { success: true };
  });
  assert.deepEqual(result.map(task => task.status), ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);
  assert.equal(maximum.get('codex'), 1);
  assert.equal(maximum.get('agy'), 1);
  assert.ok(started.get('agy-a') < finished.get('codex-a'), 'another provider starts while Codex work is active');
  assert.ok(started.get('codex-b') >= finished.get('codex-a'), 'same-provider work waits for its slot');
});

test('fails dependents closed, then allows a failed task to be reassigned and retried', async () => {
  const scheduler = new DAGScheduler();
  const firstIdle = waitForState(scheduler, 'IDLE');
  const promise = scheduler.start([
    { id: 'prepare', title: 'Prepare', agent: 'provider-a', dependencies: [] },
    { id: 'follow-up', title: 'Follow-up', agent: 'provider-a', dependencies: ['prepare'] }
  ], async task => ({ success: task.id !== 'prepare' || task.agent === 'provider-b' }), { paused: true, holdOpen: true });
  scheduler.resume();
  await firstIdle;
  assert.equal(scheduler.getSnapshot()[0].status, 'FAILED');
  assert.equal(scheduler.getSnapshot()[1].status, 'BLOCKED');

  const secondIdle = waitForState(scheduler, 'IDLE');
  scheduler.reassign('prepare', 'provider-b');
  await secondIdle;
  assert.deepEqual(scheduler.getSnapshot().map(task => task.status), ['SUCCEEDED', 'SUCCEEDED']);
  scheduler.complete();
  const result = await promise;
  assert.deepEqual(result.map(task => task.status), ['SUCCEEDED', 'SUCCEEDED']);
  assert.deepEqual(result[0].attempts.map(attempt => attempt.provider), ['provider-a', 'provider-b']);
  assert.deepEqual(result[0].attempts.map(attempt => attempt.status), ['FAILED', 'SUCCEEDED']);
});

test('propagates cancellation to running workers and distinguishes timeout from user cancel', async () => {
  const scheduler = new DAGScheduler({ defaultTimeoutMs: 500 });
  const running = new Promise(resolve => scheduler.on('task', task => { if (task.status === 'RUNNING') resolve(); }));
  const promise = scheduler.start([{ id: 'long', title: 'Long', agent: 'fake', dependencies: [] }], (_, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      const error = signal.reason;
      reject(error);
    }, { once: true })));
  await running;
  scheduler.cancel('long');
  const result = await promise;
  assert.equal(result[0].status, 'CANCELED');

  const timeoutScheduler = new DAGScheduler({ defaultTimeoutMs: 10 });
  const timed = await timeoutScheduler.start([{ id: 'timeout', title: 'Timeout', dependencies: [] }], (_, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  assert.equal(timed[0].status, 'FAILED');
  assert.match(timed[0].error, /timed out/i);
});

test('cancel-all prevents the scheduler from starting additional queued workers', async () => {
  const scheduler = new DAGScheduler({ concurrency: 1 });
  let calls = 0;
  const promise = scheduler.start([
    { id: 'active', title: 'Active', dependencies: [] },
    { id: 'queued', title: 'Queued', dependencies: [] }
  ], async () => { calls += 1; return { success: true }; });
  scheduler.cancelAll();
  const result = await promise;
  assert.equal(calls, 0);
  assert.deepEqual(result.map(task => task.status), ['CANCELED', 'CANCELED']);
});

test('validates missing dependency ids and cycles before any worker starts', () => {
  assert.throws(() => validateGraph([{ id: 'a', dependencies: ['missing'] }]), /missing task/);
  assert.throws(() => validateGraph([
    { id: 'a', dependencies: ['b'] }, { id: 'b', dependencies: ['a'] }
  ]), /cycle/i);
});

test('holds a paused plan open for edits and task additions', async () => {
  const scheduler = new DAGScheduler();
  const idle = waitForState(scheduler, 'IDLE');
  const promise = scheduler.start([{ id: 'first', title: 'First', prompt: 'old', dependencies: [] }],
    async () => ({ success: true }), { paused: true, holdOpen: true });
  scheduler.updateTask('first', { prompt: 'updated' });
  scheduler.addTask({ id: 'second', title: 'Second', prompt: 'new', dependencies: [] });
  assert.deepEqual(scheduler.getSnapshot().map(task => task.status), ['QUEUED', 'QUEUED']);
  scheduler.resume();
  await idle;
  scheduler.complete();
  const tasks = await promise;
  assert.equal(tasks[0].prompt, 'updated');
  assert.equal(tasks.length, 2);
});
