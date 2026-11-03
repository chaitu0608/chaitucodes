'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WorkspaceIsolator, findWorkspaceConflicts } = require('../../orchestrator/workspace_isolator');

test('parallel task workspaces are private copies, omit secrets and never merge to the project', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-workspace-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'project');
  const state = path.join(root, 'state');
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'src', 'app.js'), 'export const value = 0;\n');
  fs.writeFileSync(path.join(workspace, '.env'), 'API_KEY=never-copy-this\n');
  const outside = path.join(root, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(outside, path.join(workspace, 'outside-link'));
  const isolator = new WorkspaceIsolator({ stateDir: state });
  const missionId = randomUUID();
  const initialized = isolator.initialize(missionId, workspace);
  const taskA = isolator.createTaskWorkspace(missionId, { id: 'edit-a', attempts: [] }, [], initialized.base);
  const taskB = isolator.createTaskWorkspace(missionId, { id: 'edit-b', attempts: [] }, [], initialized.base);

  assert.notEqual(taskA.workspacePath, taskB.workspacePath);
  assert.equal(fs.existsSync(path.join(taskA.workspacePath, '.env')), false);
  assert.equal(fs.existsSync(path.join(taskA.workspacePath, 'outside-link')), false);
  fs.writeFileSync(path.join(taskA.workspacePath, 'src', 'app.js'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(taskB.workspacePath, 'src', 'app.js'), 'export const value = 2;\n');
  const endA = isolator.finishTaskWorkspace(taskA.workspacePath, taskA.baseHash);
  const endB = isolator.finishTaskWorkspace(taskB.workspacePath, taskB.baseHash);
  assert.equal(endA.changed, true);
  assert.equal(endB.changed, true);
  assert.deepEqual(endA.changedFiles, ['src/app.js']);
  assert.deepEqual(endB.changedFiles, ['src/app.js']);
  assert.equal(fs.readFileSync(path.join(workspace, 'src', 'app.js'), 'utf8'), 'export const value = 0;\n');
  assert.notEqual(fs.readFileSync(path.join(taskA.workspacePath, 'src', 'app.js'), 'utf8'), fs.readFileSync(path.join(taskB.workspacePath, 'src', 'app.js'), 'utf8'));
});

test('dependent task inherits one edit snapshot and refuses conflicting dependency outputs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-workspace-dependencies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'note.txt'), 'base');
  const isolator = new WorkspaceIsolator({ stateDir: path.join(root, 'state') });
  const missionId = randomUUID();
  const initialized = isolator.initialize(missionId, workspace);
  const first = isolator.createTaskWorkspace(missionId, { id: 'first', attempts: [] }, [], initialized.base);
  fs.writeFileSync(path.join(first.workspacePath, 'note.txt'), 'first edit');
  const firstResult = isolator.finishTaskWorkspace(first.workspacePath, first.baseHash);
  const child = isolator.createTaskWorkspace(missionId, { id: 'child', attempts: [] }, [{ result: firstResult }], initialized.base);
  assert.equal(fs.readFileSync(path.join(child.workspacePath, 'note.txt'), 'utf8'), 'first edit');

  const second = isolator.createTaskWorkspace(missionId, { id: 'second', attempts: [] }, [], initialized.base);
  fs.writeFileSync(path.join(second.workspacePath, 'other.txt'), 'second edit');
  const secondResult = isolator.finishTaskWorkspace(second.workspacePath, second.baseHash);
  assert.throws(() => isolator.createTaskWorkspace(
    missionId, { id: 'conflict', attempts: [] },
    [{ result: firstResult }, { result: secondResult }], initialized.base
  ), /will not merge them/);
});

test('isolation excludes its own state directory when the app workspace is the install tree', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-state-inside-workspace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'source.txt'), 'source');
  const state = path.join(root, 'state');
  const isolator = new WorkspaceIsolator({ stateDir: state });
  const initialized = isolator.initialize(randomUUID(), root);
  assert.equal(fs.existsSync(path.join(initialized.base, 'state')), false);
  assert.equal(fs.readFileSync(path.join(initialized.base, 'source.txt'), 'utf8'), 'source');
});

test('finishing an isolated task rejects a worker workspace redirected outside the managed root', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-workspace-escape-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(project);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, 'source.txt'), 'safe');
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'must not be inspected');
  const isolator = new WorkspaceIsolator({ stateDir: path.join(root, 'state') });
  const id = randomUUID();
  const initialized = isolator.initialize(id, project);
  const task = isolator.createTaskWorkspace(id, { id: 'escape', attempts: [] }, [], initialized.base);
  fs.rmSync(task.workspacePath, { recursive: true, force: true });
  fs.symlinkSync(outside, task.workspacePath, 'dir');
  assert.throws(() => isolator.finishTaskWorkspace(task.workspacePath, task.baseHash), /resolves outside its managed root/);
});

test('parallel diff review flags divergent sibling edits and ignores ordered dependency edits', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-workspace-conflicts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const isolation = path.join(root, 'isolation');
  const base = path.join(isolation, 'base');
  const workerA = path.join(isolation, 'workers', 'a');
  const workerB = path.join(isolation, 'workers', 'b');
  const workerChild = path.join(isolation, 'workers', 'child');
  for (const dir of [base, workerA, workerB, workerChild]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(base, 'shared.txt'), 'base\n');
  fs.writeFileSync(path.join(workerA, 'shared.txt'), 'agent A\n');
  fs.writeFileSync(path.join(workerB, 'shared.txt'), 'agent B\n');
  fs.writeFileSync(path.join(workerChild, 'shared.txt'), 'agent B\n');

  const tasks = [
    { id: 'a', status: 'SUCCEEDED', dependencies: [], result: { workspacePath: workerA } },
    { id: 'b', status: 'SUCCEEDED', dependencies: [], result: { workspacePath: workerB } },
    { id: 'child', status: 'SUCCEEDED', dependencies: ['a'], result: { workspacePath: workerChild } }
  ];
  assert.deepEqual(findWorkspaceConflicts(base, isolation, tasks), [{ path: 'shared.txt', tasks: ['a', 'b'] }]);

  fs.writeFileSync(path.join(workerB, 'shared.txt'), 'agent A\n');
  fs.writeFileSync(path.join(workerChild, 'shared.txt'), 'agent A\n');
  assert.deepEqual(findWorkspaceConflicts(base, isolation, tasks), []);
});
