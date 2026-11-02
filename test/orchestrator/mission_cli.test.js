'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { MissionStore } = require('../../orchestrator/mission_store');

const cliPath = path.resolve(__dirname, '../../chaitucodes.js');

function runCli(args, env) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env, PATH: process.env.PATH || '' },
    timeout: 10000
  });
}

test('missions and resume commands expose interrupted state without auto-retrying it', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-missions-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, '.chaitucodes', 'state');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MissionStore({ stateDir });
  const mission = store.create({
    workspace,
    prompt: 'private objective',
    plan: { tasks: [{
      id: 'running-task', title: 'Uncertain task', capability: 'code', mode: 'edit',
      readOnly: false, dependencies: [], agent: 'codex', prompt: 'private task prompt'
    }] },
    options: { globalConcurrency: 1, persistPrompts: false }
  });
  store.checkpointTask(mission, {
    id: 'running-task', title: 'Uncertain task', capability: 'code', mode: 'edit',
    readOnly: false, dependencies: [], agent: 'codex', prompt: 'private task prompt',
    status: 'RUNNING', attempts: [{ provider: 'codex', startedAt: new Date().toISOString() }]
  });
  const file = store.fileFor(mission.id);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.owner = { pid: 2147483647, host: os.hostname() };
  fs.writeFileSync(file, JSON.stringify(raw));

  const listed = runCli(['missions'], { HOME: root, CHAITUCODES_GLOBAL_CONCURRENCY: '1' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(mission.id));
  assert.match(listed.stdout, /INTERRUPTED/);

  const resumed = runCli(['--workspace', workspace, 'resume', mission.id], { HOME: root, CHAITUCODES_GLOBAL_CONCURRENCY: '1' });
  assert.equal(resumed.status, 1);
  assert.match(resumed.stderr, /Re-enter prompts/);
  assert.equal(fs.readFileSync(file, 'utf8').includes('private task prompt'), false);
});

test('CLI rejects a confidential remote-worker combination and accepts free-only help', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-flags-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const denied = runCli(['--confidential', '--remote-workers', 'help'], { HOME: root });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /cannot be combined/);
  const help = runCli(['--budget', 'free-only', '--global-concurrency', '2', 'help'], { HOME: root });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /chaitucodes resume MISSION_ID/);
});
