'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { DAGScheduler } = require('../../orchestrator/scheduler');
const { TelemetryTUI, displayWidth } = require('../../orchestrator/telemetry_tui');

function fakeScheduler(tasks) {
  const scheduler = new EventEmitter();
  scheduler.tasks = tasks.map(task => ({ ...task }));
  scheduler.paused = false;
  scheduler.settled = false;
  scheduler.getSnapshot = () => scheduler.tasks.map(task => ({ ...task }));
  scheduler.cancelled = [];
  scheduler.cancelledAll = 0;
  scheduler.cancel = id => scheduler.cancelled.push(id);
  scheduler.cancelAll = () => { scheduler.cancelledAll += 1; };
  scheduler.reassign = () => {};
  scheduler.updateTask = () => {};
  scheduler.addTask = task => scheduler.tasks.push(task);
  return scheduler;
}

test('Mission Cockpit renders scheduler lifecycle, worker slots, narrow layout, and sanitized output', async t => {
  const scheduler = new DAGScheduler({ concurrency: 1 });
  const running = new Promise(resolve => scheduler.on('task', task => {
    if (task.status === 'RUNNING') resolve();
  }));
  const taskPromise = scheduler.start([{
    id: 'read-task', title: 'Inspect source safely', capability: 'review', agent: 'fake-local',
    dependencies: [], readOnly: true
  }], async (_task, { emit }) => {
    emit('worker-start', { provider: 'fake-local', startedAt: new Date().toISOString() });
    emit('worker-process', { provider: 'fake-local', pid: 43210, workspaceDir: '/tmp/private-worker-workspace' });
    emit('output', { channel: 'stdout', text: 'API_KEY=fixture-secret\n\u001b[31mworker alive\u001b[0m\n' });
    await new Promise(resolve => setTimeout(resolve, 60));
    emit('worker-end', { provider: 'fake-local', finishedAt: new Date().toISOString() });
    return { success: true };
  }, { paused: true, holdOpen: true });
  const tui = new TelemetryTUI('Mission demo', { embedded: true });
  tui.attach(scheduler, [{ id: 'fake-local', label: 'Local deterministic fake', status: 'ready' }], {
    mission: { id: 'mission-test', objective: 'Review a small fixture', planningSource: 'test plan' },
    simulated: true,
    globalConcurrency: 2,
    providerConcurrency: 3,
    capacityProvider: () => ({ active: 1, limit: 2 })
  });

  assert.equal(tui.tasks.length, 1);
  scheduler.resume();
  await running;
  const panel = tui.renderPanel({ width: 52, rows: 24 }).join('\n');
  assert.match(panel, /SIMULATED/);
  assert.match(panel, /slots 1\/2/);
  assert.match(panel, /per-provider cap 3/);
  assert.match(panel, /RUNNING/);
  assert.match(panel, /Local determinis/);
  assert.match(panel, /PID 43210/);
  assert.match(panel, /Working directory/);
  assert.match(panel, /API_KEY=\[redacted\]/);
  assert.match(panel, /worker alive/);
  assert.doesNotMatch(panel, /fixture-secret|\u001b\[31m/);
  assert.ok(panel.length > 0);

  scheduler.complete();
  const result = await taskPromise;
  assert.equal(result[0].status, 'SUCCEEDED');
  const finished = tui.renderPanel({ width: 52, rows: 24 }).join('\n');
  assert.match(finished, /SUCCEEDED/);
  assert.match(finished, /duration/);
  assert.match(finished.replace(/\u001b\[[0-9;]*m/g, ''), /Q return to presets/);
  tui.stop();
});

test('Mission Cockpit exposes interactive controls against the existing scheduler', async t => {
  const scheduler = new DAGScheduler();
  let runs = 0;
  const idle = new Promise(resolve => scheduler.on('run', event => { if (event.state === 'IDLE') resolve(); }));
  const promise = scheduler.start([{
    id: 'queued-task', title: 'Queued task', capability: 'docs', agent: 'fake-local', prompt: 'old', dependencies: []
  }], async () => { runs += 1; return { success: true }; }, { paused: true, holdOpen: true });
  const tui = new TelemetryTUI('Mission controls', { embedded: true });
  tui.attach(scheduler, [{ id: 'fake-local', label: 'Fake', status: 'ready', orchestratable: true, capabilities: ['docs'], costClass: 'local' }]);
  scheduler.addTask({ id: 'queued-second', title: 'Second queued task', capability: 'docs', agent: 'fake-local', dependencies: [] });
  assert.match(tui.renderPanel({ width: 64, rows: 20 }).join('\n').replace(/\u001b\[[0-9;]*m/g, ''), /E edit/);
  await tui.handleKey('', { name: 'down' });
  assert.equal(tui.selectedIndex, 1);
  await tui.handleKey('', { name: 'up' });
  assert.equal(tui.selectedIndex, 0);
  await tui.handleKey('p', { name: 'p' });
  assert.equal(scheduler.paused, false);
  await idle;
  scheduler.complete();
  const result = await promise;
  assert.deepEqual(result.map(task => task.status), ['SUCCEEDED', 'SUCCEEDED']);
  assert.equal(runs, 2);
  tui.stop();
});

test('live multipane layout adapts across terminal sizes and never invents workers', async t => {
  const tasks = Array.from({ length: 9 }, (_, index) => ({
    id: `task-${index}`, title: `Parallel task ${index}`, capability: 'code', agent: 'local',
    status: index === 1 ? 'RUNNING' : 'QUEUED', dependencies: index === 0 ? ['not-finished'] : []
  }));
  const scheduler = fakeScheduler(tasks);
  const tui = new TelemetryTUI('Adaptive panes', { embedded: true, plainMode: true });
  tui.attach(scheduler, [{ id: 'local', label: 'Local fake', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'local' }], {
    globalConcurrency: 8,
    capacityProvider: async () => ({ activeWorkers: 1, globalConcurrency: 8, providerSlots: { local: { active: 1, limit: 3 } }, providerLimits: { local: 3 } })
  });
  t.after(() => tui.stop());
  await new Promise(resolve => setImmediate(resolve));

  for (const [width, rows, expectedColumns] of [[80, 24, 1], [100, 30, 2], [160, 45, 3], [213, 64, 4]]) {
    const panel = tui.renderPanel({ width, rows });
    assert.match(panel.join('\n'), new RegExp(`terminal grid ${expectedColumns} column`));
    for (const line of panel) assert.ok(displayWidth(line) <= width - 2, `line exceeds ${width} columns: ${line}`);
  }

  tui.layoutIndex = 0;
  assert.match(tui.renderPanel({ width: 213, rows: 64 }).join('\n'), /layout 1/);
  await tui.handleKey(']', { name: ']' });
  assert.match(tui.renderPanel({ width: 213, rows: 64 }).join('\n'), /layout 2/);
  await tui.handleKey(']', { name: ']' });
  assert.match(tui.renderPanel({ width: 213, rows: 64 }).join('\n'), /layout 4/);
  await tui.handleKey(']', { name: ']' });
  assert.match(tui.renderPanel({ width: 213, rows: 64 }).join('\n'), /layout 6/);
  await tui.handleKey(']', { name: ']' });
  const eightPane = tui.renderPanel({ width: 213, rows: 64 }).join('\n');
  assert.match(eightPane, /layout 8/);
  assert.match(eightPane, /8 pane\(s\) shown/);
  assert.match(eightPane, /WAITING FOR DEPENDENCIES.*Parallel task 0/); // blocked prerequisite is separated from runnable panes
  assert.equal(scheduler.tasks.length, 9);
  assert.equal(scheduler.startCalls || 0, 0);
  assert.match(tui.renderPanel({ width: 80, rows: 24 }).join('\n'), /budget account \| cost unknown \| confidential OFF \| remote OFF/);
});

test('worker panes distinguish simulated, live-attempt, configured-model, auth, and privacy states', async t => {
  const scheduler = fakeScheduler([
    { id: 'live-task', title: 'Live task', capability: 'code', agent: 'local', status: 'RUNNING', dependencies: [] },
    { id: 'waiting-task', title: 'Waiting task', capability: 'code', agent: 'hosted', status: 'RUNNING', dependencies: [] }
  ]);
  const providers = [
    { id: 'local', label: 'Local worker', status: 'ready', authStatus: 'authenticated', orchestratable: true, capabilities: ['code'], costClass: 'local', modelId: 'local-coder' },
    { id: 'hosted', label: 'Hosted worker', status: 'ready', authStatus: 'authenticated', orchestratable: true, hosted: true, capabilities: ['code'], costClass: 'free-tier', modelId: 'hosted-coder' },
    { id: 'catalog', label: 'Catalog only', status: 'catalog', catalogOnly: true, capabilities: ['code'], free: true, costClass: 'free-tier', modelId: 'catalog-coder' }
  ];
  const tui = new TelemetryTUI('Live labels', { embedded: true, plainMode: true });
  tui.attach(scheduler, providers, { budgetMode: 'free-only', globalConcurrency: 2 });
  t.after(() => tui.stop());
  scheduler.emit('worker-start', { taskId: 'live-task', provider: 'local', model: 'local-coder', executionMode: 'live', startedAt: new Date().toISOString() });
  scheduler.emit('worker-process', { taskId: 'live-task', provider: 'local', model: 'local-coder', executionMode: 'live', pid: 24680, workspaceDir: '/private/task-copy' });
  scheduler.emit('worker-waiting', { taskId: 'waiting-task', provider: 'hosted' });

  tui.viewMode = 'workers';
  let panel = tui.renderPanel({ width: 160, rows: 45 }).join('\n');
  assert.match(panel, /LIVE ATTEMPT/);
  assert.match(panel, /configured local-coder/);
  assert.match(panel, /runtime not confirmed/);
  assert.match(panel, /PID 24680/);
  assert.match(panel, /WAITING SLOT/);
  assert.doesNotMatch(panel, /reported local-coder/);

  tui.viewMode = 'details';
  panel = tui.renderPanel({ width: 160, rows: 45 }).join('\n');
  assert.match(panel, /CLI login verified; inference\/quota unverified/);
  assert.match(panel, /usage\/cost: not reported/);

  tui.viewMode = 'providers';
  panel = tui.renderPanel({ width: 213, rows: 64 }).join('\n');
  assert.match(panel, /Local worker/);
  assert.doesNotMatch(panel, /Hosted worker/); // free-only budget guard filters unverified free-tier pricing
  assert.doesNotMatch(panel, /Catalog only/); // Catalog inventory is in Model Hub, not in the runnable worker list.
});

test('manual reassignment applies router billing, privacy, and remote opt-in policy', async t => {
  const scheduler = fakeScheduler([{ id: 'edit', title: 'Edit safely', capability: 'code', status: 'QUEUED', agent: 'local', dependencies: [] }]);
  let assigned = null;
  scheduler.reassign = (_taskId, providerId) => { assigned = providerId; };
  const providers = [
    { id: 'local', label: 'Local', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'local' },
    { id: 'hosted-unverified-free', label: 'Hosted unverified free', status: 'ready', orchestratable: true, hosted: true, free: true, costClass: 'free-tier', capabilities: ['code'] },
    { id: 'hosted-verified-free', label: 'Hosted documented free', status: 'ready', orchestratable: true, hosted: true, free: true, freeEligibility: 'provider-documented-free-variant', costClass: 'free-tier', capabilities: ['code'] }
  ];
  const tui = new TelemetryTUI('Policy picker', { embedded: true, plainMode: true });
  tui.attach(scheduler, providers, { budgetMode: 'free-only', remoteWorkers: true });
  t.after(() => tui.stop());
  let choices = '';
  tui.promptLine = async question => { choices = question; return 'local'; };
  await tui.reassignSelected();
  assert.match(choices, /Local/);
  assert.doesNotMatch(choices, /Hosted unverified free/);
  assert.match(choices, /Hosted documented free/);
  assert.equal(assigned, 'local');

  assigned = null;
  tui.attach(scheduler, providers, { budgetMode: 'configured-account', remoteWorkers: false, confidential: true });
  tui.promptLine = async question => { choices = question; return '1'; };
  await tui.reassignSelected();
  assert.doesNotMatch(choices, /Hosted/);
  assert.equal(assigned, 'local');
});

test('worker output is bounded, separated, sanitized, and cancellation requires confirmation', async t => {
  const scheduler = fakeScheduler([
    { id: 'worker-a', title: 'Worker A', capability: 'code', agent: 'local', status: 'RUNNING', dependencies: [] },
    { id: 'worker-b', title: 'Worker B', capability: 'code', agent: 'local', status: 'RUNNING', dependencies: [] }
  ]);
  const tui = new TelemetryTUI('Bounded telemetry', { embedded: true, plainMode: true, confirmAction: async () => false });
  tui.attach(scheduler, [{ id: 'local', label: 'Local fake', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'local' }]);
  t.after(() => tui.stop());
  const streamStarted = performance.now();
  for (let index = 0; index < 2000; index += 1) {
    scheduler.emit('output', { taskId: 'worker-a', channel: 'stdout', text: `API_KEY=secret-${index}\n\u001b]0;secret-title\u0007\u001b[31mmessage-${index}\u001b[0m\n` });
  }
  const streamTimeMs = performance.now() - streamStarted;
  t.diagnostic(`Sanitized 2,000 streamed output events in ${streamTimeMs.toFixed(1)} ms; one coalesced render timer pending: ${Boolean(tui.updateTimer)}.`);
  assert.ok(streamTimeMs < 5000, `high-volume log processing took ${streamTimeMs.toFixed(1)} ms`);
  assert.ok(tui.updateTimer, 'burst output should coalesce redraw requests instead of scheduling one per line');
  scheduler.emit('output', { taskId: 'worker-b', channel: 'stderr', text: 'worker-b-only\n' });
  assert.ok(tui.logs.length <= 100);
  assert.ok(tui.workerLogs.get('worker-a').length <= 100);
  assert.ok(tui.workerLogs.get('worker-b').length > 0);
  assert.doesNotMatch(JSON.stringify(tui.logs), /secret-\d+|secret-title|\u001b/);
  assert.match(JSON.stringify(tui.workerLogs.get('worker-a')), /API_KEY=\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(tui.workerLogs.get('worker-a')), /worker-b-only/);

  tui.viewMode = 'logs';
  const logPanel = tui.renderPanel({ width: 100, rows: 30 }).join('\n');
  assert.match(logPanel, /logs are not persisted by default/);
  assert.doesNotMatch(logPanel, /secret-\d+|\u001b/);
  await tui.handleKey('', { name: 'up' });
  assert.equal(tui.logScrollOffset, 1);
  await tui.handleKey('', { name: 'down' });
  assert.equal(tui.logScrollOffset, 0);
  tui.viewMode = 'workers';
  const resizedPanel = tui.renderPanel({ width: 213, rows: 64 }).join('\n');
  assert.match(resizedPanel, /terminal grid 4 column/);
  assert.doesNotMatch(resizedPanel, /secret-\d+|\u001b/);
  assert.equal(await tui.handleKey('c', { name: 'c' }), undefined);
  await tui.handleKey('x', { name: 'x' });
  assert.deepEqual(scheduler.cancelled, []);
  assert.equal(scheduler.cancelledAll, 0);

  const confirmed = new TelemetryTUI('Confirmed controls', { embedded: true, plainMode: true, confirmAction: async () => true });
  confirmed.attach(scheduler, []);
  t.after(() => confirmed.stop());
  await confirmed.handleKey('c', { name: 'c' });
  await confirmed.handleKey('x', { name: 'x' });
  assert.deepEqual(scheduler.cancelled, ['worker-a']);
  assert.equal(scheduler.cancelledAll, 1);
});

test('plain-screen mode emits bounded ASCII text without terminal color controls', () => {
  const scheduler = fakeScheduler([{ id: 'plain', title: 'Plain task', capability: 'docs', agent: 'local', dependencies: [] }]);
  const tui = new TelemetryTUI('Plain screen', { embedded: true, plainMode: true });
  tui.attach(scheduler, []);
  const panel = tui.renderPanel({ width: 80, rows: 24 });
  assert.match(panel.join('\n'), /\[QUEUED\] Plain task/);
  assert.doesNotMatch(panel.join('\n'), /undefined/);
  assert.doesNotMatch(panel.join('\n'), /\u001b\[/);
  for (const line of panel) assert.ok(displayWidth(line) <= 78);
  tui.stop();
});

test('isolated task review shows a bounded diff and blocks symlink escapes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-mission-diff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const isolationRoot = path.join(root, 'isolated');
  const base = path.join(isolationRoot, 'base');
  const worker = path.join(isolationRoot, 'workers', 'task');
  const parallelWorker = path.join(isolationRoot, 'workers', 'parallel');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(worker, { recursive: true });
  fs.mkdirSync(parallelWorker, { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(base, 'note.txt'), 'before\n');
  fs.writeFileSync(path.join(worker, 'note.txt'), 'after\n');
  fs.writeFileSync(path.join(parallelWorker, 'note.txt'), 'different parallel edit\n');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-only-content');

  const tui = new TelemetryTUI('Review isolated output', { embedded: true });
  tui.baseWorkspacePath = base;
  tui.isolationRoot = isolationRoot;
  tui.tasks = [{
    id: 'finished', title: 'Finished task', status: 'SUCCEEDED', capability: 'code', dependencies: [],
    result: { workspacePath: worker, changed: true }
  }, {
    id: 'parallel', title: 'Parallel task', status: 'SUCCEEDED', capability: 'code', dependencies: [],
    result: { workspacePath: parallelWorker, changed: true }
  }];
  tui.viewMode = 'diff';
  const diff = tui.renderPanel({ width: 80, rows: 24 }).join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  assert.match(diff, /MODIFIED note\.txt/);
  assert.match(diff, /\+ after/);
  assert.match(diff, /DIVERGENT PARALLEL EDITS/);
  assert.match(diff, /no files applied/i);
  assert.match(diff, /mission prepare, review, verify; apply --approve/i);

  const escape = path.join(isolationRoot, 'workers', 'escape');
  fs.symlinkSync(outside, escape, 'dir');
  tui.tasks[0].result.workspacePath = escape;
  const blocked = tui.renderPanel({ width: 80, rows: 24 }).join('\n');
  assert.match(blocked, /outside the managed isolation root; blocked/);
  assert.doesNotMatch(blocked, /outside-only-content/);
  tui.stop();
});
