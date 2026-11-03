'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { MissionStore } = require('../../orchestrator/mission_store');
const { withoutGatewayCredentials } = require('../../orchestrator/gateway_env');

const cliPath = path.resolve(__dirname, '../../chaitucodes.js');

function runCli(args, env) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: {
      ...withoutGatewayCredentials({ ...process.env, ...env }),
      OLLAMA_HOST: env.OLLAMA_HOST || 'http://127.0.0.1:1',
      PATH: env.PATH || process.env.PATH || ''
    },
    timeout: 10000
  });
}

test('bare CLI opens a Codex-style coding entry with visible workflow tabs and a verified-model picker', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-home-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = runCli([], { HOME: root, CHAITUCODES_PLAIN_TUI: '1', TERM: 'dumb' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Ask ChaituCodes to work on your project/);
  assert.match(run.stdout, /\[Enter\] New coding task/);
  assert.match(run.stdout, /\[V\] Choose verified model/);
  assert.match(run.stdout, /\[M\] Model catalog/);
  assert.match(run.stdout, /\[P\] Connect providers/);
  for (const tab of ['[1] CODE', '[2] ORCHESTRATOR', '[3] DAG', '[4] REVIEW', '[5] HELP']) {
    assert.match(run.stdout, new RegExp(tab.replace(/[\[\]]/g, '\\$&')));
  }
  assert.doesNotMatch(run.stdout, /CHOOSE AN AGENT PLATFORM/);
});

test('one-command objective explains remote opt-in and fails closed without a local worker', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-objective-'));
  const bin = path.join(root, 'bin');
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(workspace);
  const fakeCodex = path.join(bin, 'codex');
  fs.writeFileSync(fakeCodex, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex fake 1.0'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] === 'exec' && args.includes('--json')) {
  fs.writeFileSync(path.join(process.cwd(), 'README.md'), 'Generated in isolated workspace\\n');
  process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',content:[{type:'output_text',text:'created README.md'}]}})+'\\n');
  process.exit(0);
}
process.exit(3);
`);
  fs.chmodSync(fakeCodex, 0o755);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const run = runCli([
    '--workspace', workspace,
    '--isolated-workers',
    'Create a concise README.md for this project.'
  ], { HOME: root, PATH: bin, CHAITUCODES_STATE_DIR: stateDir });

  assert.equal(run.status, 0, run.stderr + '\n' + run.stdout);
  assert.match(run.stdout, /state: NEEDS_ATTENTION/);
  assert.match(run.stdout, /Hosted workers require --remote-workers/);
  assert.equal(fs.readdirSync(workspace).length, 0, 'a blocked remote task must not modify the project');
});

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

  const listed = runCli(['missions'], { CHAITUCODES_STATE_DIR: stateDir, CHAITUCODES_GLOBAL_CONCURRENCY: '1' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(mission.id));
  assert.match(listed.stdout, /INTERRUPTED/);

  const resumed = runCli(['--workspace', workspace, 'resume', mission.id], { CHAITUCODES_STATE_DIR: stateDir, CHAITUCODES_GLOBAL_CONCURRENCY: '1' });
  assert.equal(resumed.status, 1);
  assert.match(resumed.stderr, /Re-enter prompts/);
  assert.equal(fs.readFileSync(file, 'utf8').includes('private task prompt'), false);
});

test('mission explain-routing reads persisted policy evidence without changing recovery state', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-routing-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, '.chaitucodes', 'state');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MissionStore({ stateDir });
  const mission = store.create({
    workspace,
    prompt: 'private objective',
    plan: { tasks: [{
      id: 'route-task', title: 'Implement safely', capability: 'coder', mode: 'edit',
      readOnly: false, dependencies: [], agent: null, prompt: 'private task prompt',
      routingReason: 'No eligible worker until remote opt-in.',
      routingExplanation: {
        required_capability: 'coder', budget_mode: 'free-only', confidential: false,
        remote_workers_allowed: false, candidates_considered: 1,
        selected_provider_id: null, selection_reason: 'no_eligible_candidate',
        candidates: [{ provider_id: 'hosted-example', status: 'ready', inference_state: 'untested',
          cost_class: 'free-tier', preference_priority: 'P0', planned_load: 0, eligible: false,
          filter_reasons: ['remote-workers-opt-in-required'] }]
      }
    }] },
    options: { globalConcurrency: 1, persistPrompts: false }
  });
  const file = store.fileFor(mission.id);
  const before = fs.readFileSync(file, 'utf8');
  const result = runCli(['mission', 'explain-routing', mission.id], { HOME: root });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no eligible worker/i);
  assert.match(result.stdout, /remote-workers-opt-in-required/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'inspection must not mutate persisted mission state');
});

test('mission integration commands require explicit apply and rollback approval', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-integration-'));
  const workspace = path.join(root, 'project');
  const stateDir = path.join(root, '.chaitucodes', 'state');
  const missionId = 'aaaa1111-1111-4111-8111-111111111111';
  const isolationRoot = path.join(stateDir, 'isolated-workspaces', missionId);
  const base = path.join(isolationRoot, 'base');
  const worker = path.join(isolationRoot, 'workers', 'task-one');
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.mkdirSync(path.join(base, 'src'), { recursive: true });
  fs.mkdirSync(path.join(worker, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'src', 'app.js'), 'before\n');
  fs.writeFileSync(path.join(base, 'src', 'app.js'), 'before\n');
  fs.writeFileSync(path.join(worker, 'src', 'app.js'), 'after\n');
  const store = new MissionStore({ stateDir });
  const mission = store.create({ workspace, prompt: 'objective', options: { isolatedWorkers: true }, plan: { tasks: [{
    id: 'task-one', title: 'Edit app', capability: 'code', mode: 'edit', readOnly: false, dependencies: [], prompt: 'edit'
  }] } });
  mission.id = missionId;
  store.save(mission);
  mission.workspace = workspace;
  mission.baseWorkspacePath = base;
  mission.isolationRoot = isolationRoot;
  mission.tasks[0].status = 'COMPLETED';
  mission.tasks[0].result = { success: true, workspacePath: worker, baseWorkspacePath: base, changedFiles: ['src/app.js'] };
  store.save(mission);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const prepared = runCli(['mission', 'prepare', missionId], { HOME: root });
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /INTEGRATION PREPARATION · PREPARED/);
  const denied = runCli(['mission', 'apply', missionId], { HOME: root });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /explicit `--approve`/);
  assert.equal(fs.readFileSync(path.join(workspace, 'src', 'app.js'), 'utf8'), 'before\n');
  const approved = runCli(['mission', 'apply', missionId, '--approve', '--allow-unverified'], { HOME: root });
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(fs.readFileSync(path.join(workspace, 'src', 'app.js'), 'utf8'), 'after\n');
  const rollbackDenied = runCli(['mission', 'rollback', missionId], { HOME: root });
  assert.equal(rollbackDenied.status, 1);
  assert.match(rollbackDenied.stderr, /Rollback requires explicit/);
  const rolledBack = runCli(['mission', 'rollback', missionId, '--approve'], { HOME: root });
  assert.equal(rolledBack.status, 0, rolledBack.stderr);
  assert.equal(fs.readFileSync(path.join(workspace, 'src', 'app.js'), 'utf8'), 'before\n');
});

test('demo runs the existing engine and isolated DAG without any provider calls', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-demo-'));
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = runCli(['--workspace', workspace, 'demo'], { HOME: root, CHAITUCODES_GLOBAL_CONCURRENCY: '2' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /deterministic SIMULATED demo; no model\/API calls/);
  assert.match(run.stdout, /state: COMPLETED/);
  assert.match(run.stdout, /Review backend requirements — SUCCEEDED \[simulated:worker-a\]/);
  assert.match(run.stdout, /Review frontend requirements — SUCCEEDED \[simulated:worker-b\]/);
  assert.match(run.stdout, /Verify after both reviews — SUCCEEDED/);
  assert.match(run.stdout, /Isolated workspace: .*changes saved, not merged/);
  assert.equal(fs.readdirSync(workspace).length, 0, 'simulation must not write into the selected project');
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
  const providerCap = runCli(['--provider-concurrency', '3', 'help'], { HOME: root });
  assert.equal(providerCap.status, 0, providerCap.stderr);
  const invalidProviderCap = runCli(['--provider-concurrency', '0', 'help'], { HOME: root });
  assert.notEqual(invalidProviderCap.status, 0);
  assert.match(invalidProviderCap.stderr, /Provider concurrency must be an integer from 1 to 8/);
});

test('standard --help and -h flags open the existing guide successfully', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-cli-help-flags-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const flag of ['--help', '-h']) {
    const result = runCli([flag], { HOME: root, CHAITUCODES_PLAIN_TUI: '1', TERM: 'dumb' });
    assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
    assert.match(result.stdout, /HOW TASK ROUTING WORKS/);
    assert.match(result.stdout, /chaitucodes resume MISSION_ID/);
  }
});

test('status and help remain readable in NO_COLOR plain-text mode with five clear work tabs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-plain-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plainEnv = { HOME: root, NO_COLOR: '1', CHAITUCODES_PLAIN_TUI: '1', TERM: 'dumb' };
  const status = runCli(['status'], plainEnv);
  assert.equal(status.status, 0, status.stderr);
  assert.doesNotMatch(status.stdout, /\u001b\[/);
  assert.doesNotMatch(status.stdout, /\p{Extended_Pictographic}/u);
  for (const tab of ['[1] CODE', '[2] ORCHESTRATOR', '[3] DAG', '[4] REVIEW', '[5] HELP']) {
    assert.match(status.stdout, new RegExp(tab.replace(/[\[\]]/g, '\\$&')));
  }
  const plainWithoutNoColor = runCli(['status'], { HOME: root, CHAITUCODES_PLAIN_TUI: '1', TERM: 'xterm' });
  assert.equal(plainWithoutNoColor.status, 0, plainWithoutNoColor.stderr);
  assert.doesNotMatch(plainWithoutNoColor.stdout, /\u001b\[/);
  assert.doesNotMatch(plainWithoutNoColor.stdout, /\p{Extended_Pictographic}/u);
  const help = runCli(['help'], plainEnv);
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(help.stdout, /\u001b\[/);
  assert.doesNotMatch(help.stdout, /\p{Extended_Pictographic}/u);
  const noColorOnly = runCli(['help'], { HOME: root, NO_COLOR: '1', TERM: 'xterm' });
  assert.equal(noColorOnly.status, 0, noColorOnly.stderr);
  assert.doesNotMatch(noColorOnly.stdout, /\u001b\[/);
});
