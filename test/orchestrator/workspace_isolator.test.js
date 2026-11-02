'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WorkspaceIsolator } = require('../../orchestrator/workspace_isolator');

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
