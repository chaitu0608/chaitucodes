'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { copySafeTree } = require('../../orchestrator/workspace_isolator');
const { IntegrationManager } = require('../../orchestrator/integration_manager');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-integration-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  const id = randomUUID();
  const isolationRoot = path.join(stateDir, 'isolated-workspaces', id);
  const baseWorkspacePath = path.join(isolationRoot, 'base');
  const workerA = path.join(isolationRoot, 'workers', 'a');
  const workerB = path.join(isolationRoot, 'workers', 'b');
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'src', 'a.txt'), 'base-a\n');
  fs.writeFileSync(path.join(workspace, 'src', 'b.txt'), 'base-b\n');
  fs.writeFileSync(path.join(workspace, 'verify.test.js'), "const test = require('node:test'); const assert = require('node:assert/strict'); test('staged output', () => assert.equal(require('node:fs').readFileSync('src/a.txt', 'utf8'), 'worker-a\\n'));\n");
  fs.mkdirSync(baseWorkspacePath, { recursive: true });
  copySafeTree(workspace, baseWorkspacePath);
  fs.mkdirSync(path.dirname(workerA), { recursive: true });
  copySafeTree(baseWorkspacePath, workerA);
  fs.writeFileSync(path.join(workerA, 'src', 'a.txt'), 'worker-a\n');
  copySafeTree(workerA, workerB);
  fs.writeFileSync(path.join(workerB, 'src', 'b.txt'), 'worker-b\n');
  const mission = {
    id,
    workspace,
    isolationRoot,
    baseWorkspacePath,
    tasks: [
      { id: 'task-a', status: 'COMPLETED', dependencies: [], result: { success: true, workspacePath: workerA, baseWorkspacePath } },
      { id: 'task-b', status: 'COMPLETED', dependencies: ['task-a'], result: { success: true, workspacePath: workerB, baseWorkspacePath: workerA } }
    ]
  };
  const manager = new IntegrationManager({ stateDir });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, workspace, stateDir, isolationRoot, baseWorkspacePath, workerA, workerB, mission, manager };
}

test('prepares dependent task deltas in a private workspace and requires verification plus approval', t => {
  const f = fixture(t);
  const plan = f.manager.prepare(f.mission);
  assert.equal(plan.status, 'PREPARED');
  assert.deepEqual(plan.changes.map(change => change.path), ['src/a.txt', 'src/b.txt']);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'base-a\n');
  assert.equal(fs.readFileSync(path.join(plan.stagedWorkspace, 'src', 'a.txt'), 'utf8'), 'worker-a\n');
  assert.equal(fs.readFileSync(path.join(plan.stagedWorkspace, 'src', 'b.txt'), 'utf8'), 'worker-b\n');
  assert.throws(() => f.manager.apply(f.mission.id, { approve: true }), /Successful verification is required/);

  const verifyReady = f.manager.prepare(f.mission);
  assert.equal(verifyReady.status, 'PREPARED');
  const verification = f.manager.verify(f.mission.id, ['node', '--test', 'verify.test.js']);
  assert.equal(verification.plan.verification.status, 'passed', verification.output);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'base-a\n');
  const reviewed = f.manager.review(f.mission.id);
  assert.deepEqual(reviewed.diff.files.sort(), ['src/a.txt', 'src/b.txt']);
  const applied = f.manager.apply(f.mission.id, { approve: true });
  assert.equal(applied.appliedFiles, 2);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'worker-a\n');
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'b.txt'), 'utf8'), 'worker-b\n');
  assert.equal(fs.existsSync(path.join(applied.transactionDir, 'transaction.json')), true);
  const rolledBack = f.manager.rollback(f.mission.id, { approve: true });
  assert.equal(rolledBack.restoredFiles, 2);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'base-a\n');
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'b.txt'), 'utf8'), 'base-b\n');
});

test('a dependent descendant resolves its ancestor edit while independent divergent edits conflict', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.workerB, 'src', 'a.txt'), 'worker-b-final\n');
  const leafOnly = f.manager.prepare(f.mission, ['task-b']);
  assert.deepEqual(leafOnly.selectedTaskIds, ['task-a', 'task-b']);
  const dependent = f.manager.prepare(f.mission, ['task-a', 'task-b']);
  assert.equal(dependent.status, 'PREPARED');
  assert.equal(dependent.changes.find(change => change.path === 'src/a.txt').afterHash, require('node:crypto').createHash('sha256').update('worker-b-final\n').digest('hex'));

  const sibling = path.join(f.isolationRoot, 'workers', 'sibling');
  copySafeTree(f.baseWorkspacePath, sibling);
  fs.writeFileSync(path.join(sibling, 'src', 'a.txt'), 'sibling-different\n');
  f.mission.tasks.push({ id: 'task-sibling', status: 'COMPLETED', dependencies: [], result: { success: true, workspacePath: sibling, baseWorkspacePath: f.baseWorkspacePath } });
  const conflicting = f.manager.prepare(f.mission, ['task-a', 'task-sibling']);
  assert.equal(conflicting.status, 'CONFLICTED');
  assert.ok(conflicting.conflicts.some(conflict => conflict.path === 'src/a.txt' && conflict.reason === 'different-worker-results'));
  assert.equal(conflicting.stagedWorkspace, undefined);
});

test('project edits made after review stop application without overwriting them', t => {
  const f = fixture(t);
  const plan = f.manager.prepare(f.mission, ['task-a']);
  fs.writeFileSync(path.join(f.workspace, 'src', 'a.txt'), 'human edit after review\n');
  assert.throws(() => f.manager.apply(f.mission.id, { approve: true, allowUnverified: true }), /changed since mission|changed after review/);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'human edit after review\n');
  assert.equal(plan.status, 'PREPARED');
});

test('integration refuses symlink replacement and credential-like worker output', t => {
  const f = fixture(t);
  f.manager.prepare(f.mission, ['task-a']);
  const outside = path.join(f.root, 'outside.txt');
  fs.writeFileSync(outside, 'outside-original\n');
  fs.unlinkSync(path.join(f.workspace, 'src', 'a.txt'));
  fs.symlinkSync(outside, path.join(f.workspace, 'src', 'a.txt'));
  assert.throws(() => f.manager.apply(f.mission.id, { approve: true, allowUnverified: true }), /symlink|regular file/i);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside-original\n');

  const secretFixture = fixture(t);
  fs.writeFileSync(path.join(secretFixture.workerA, 'src', 'a.txt'), 'OPENAI_API_KEY=not-a-real-key\n');
  assert.throws(() => secretFixture.manager.prepare(secretFixture.mission, ['task-a']), /Credential-like content/);
});

test('rollback preserves a human edit made after integration', t => {
  const f = fixture(t);
  f.manager.prepare(f.mission, ['task-a']);
  f.manager.verify(f.mission.id, ['node', '--version']);
  f.manager.apply(f.mission.id, { approve: true });
  fs.writeFileSync(path.join(f.workspace, 'src', 'a.txt'), 'new human edit\n');
  assert.throws(() => f.manager.rollback(f.mission.id, { approve: true }), /changed after integration/);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'new human edit\n');
});

test('rollback recovers an interrupted multi-file apply from its durable journal', t => {
  const f = fixture(t);
  f.manager.prepare(f.mission);
  f.manager.verify(f.mission.id, ['node', '--version']);
  const { plan: savedPlan, planDir, planFile } = f.manager.loadLatest(f.mission.id);
  const transactionId = randomUUID();
  const transactionDir = path.join(planDir, 'transactions', transactionId);
  const backupRoot = path.join(transactionDir, 'files');
  fs.mkdirSync(backupRoot, { recursive: true });
  const entries = savedPlan.changes.map(change => {
    const live = fs.readFileSync(path.join(f.workspace, change.path));
    const backupPath = path.join(backupRoot, ...change.path.split('/'));
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.writeFileSync(backupPath, live);
    const output = change.deleted ? null : fs.readFileSync(path.join(change.workerWorkspace, change.path));
    return {
      path: change.path,
      existed: true,
      originalHash: require('node:crypto').createHash('sha256').update(live).digest('hex'),
      originalMode: 0o644,
      backupPath,
      appliedHash: output ? require('node:crypto').createHash('sha256').update(output).digest('hex') : null
    };
  });
  fs.writeFileSync(path.join(transactionDir, 'transaction.json'), JSON.stringify({ schemaVersion: 1, transactionId, missionId: f.mission.id, status: 'APPLYING', entries }));
  savedPlan.status = 'APPLYING';
  savedPlan.transactionId = transactionId;
  fs.writeFileSync(planFile, JSON.stringify(savedPlan));
  fs.writeFileSync(path.join(f.workspace, savedPlan.changes[0].path), fs.readFileSync(path.join(savedPlan.changes[0].workerWorkspace, savedPlan.changes[0].path)));

  const recovery = f.manager.rollback(f.mission.id, { approve: true });
  assert.equal(recovery.restoredFiles, 1);
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'base-a\n');
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'b.txt'), 'utf8'), 'base-b\n');
});

test('verification child receives no API key environment and failed checks block application', t => {
  const f = fixture(t);
  f.manager.prepare(f.mission, ['task-a']);
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'unit-test-placeholder';
  try {
    const result = f.manager.verify(f.mission.id, ['node', '-e', 'process.exit(process.env.OPENAI_API_KEY ? 8 : 0)']);
    assert.equal(result.plan.verification.status, 'passed');
    const failed = f.manager.verify(f.mission.id, ['node', '--test', 'missing.test.js']);
    assert.equal(failed.plan.verification.status, 'failed');
    assert.throws(() => f.manager.apply(f.mission.id, { approve: true }), /Successful verification is required/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
  assert.equal(fs.readFileSync(path.join(f.workspace, 'src', 'a.txt'), 'utf8'), 'base-a\n');
});

test('cross-process integration locks reject active owners and reclaim dead local owners', t => {
  const f = fixture(t);
  const secondManager = new IntegrationManager({ stateDir: f.stateDir });
  assert.equal(f.manager.withLock(f.mission.id, () => {
    assert.throws(() => secondManager.prepare(f.mission), /Another ChaituCodes process/);
    return 'held';
  }), 'held');

  const lockFile = secondManager.lockFile(f.mission.id);
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ token: 'stale', pid: 2147483647, host: os.hostname() }));
  assert.equal(secondManager.withLock(f.mission.id, () => 'reclaimed'), 'reclaimed');
  assert.equal(fs.existsSync(lockFile), false);
});
