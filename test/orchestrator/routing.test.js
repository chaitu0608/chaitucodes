'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectProvider, PROVIDERS } = require('../../orchestrator/provider_registry');
const { TaskPlanner } = require('../../orchestrator/planner');
const { commandFor } = require('../../orchestrator/worker_runner');
const { safeText } = require('../../orchestrator/telemetry_tui');
const { tableCell } = require('../../orchestrator/auto_logger');

test('routes only to verified, task-capable worker adapters', () => {
  const providers = [
    { id: 'cursor', status: 'interactive-only', orchestratable: false, capabilities: ['code'], costClass: 'account' },
    { id: 'openrouter-free', status: 'configured-unverified', orchestratable: false, capabilities: ['planning'], costClass: 'free-tier' },
    { id: 'codex', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' },
    { id: 'agy', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' }
  ];
  assert.equal(selectProvider({ capability: 'code' }, providers).provider.id, 'agy');
  const balanced = selectProvider({ capability: 'code' }, providers, { providerLoads: { agy: 2, codex: 1 } });
  assert.equal(balanced.provider.id, 'codex');
  assert.match(balanced.reason, /Least-assigned compatible provider/);
  assert.equal(selectProvider({ capability: 'code', agent: 'cursor' }, providers).provider, null);
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'free-only' }).provider, null);
  assert.equal(selectProvider({ capability: 'code', agent: 'codex' }, providers, { budgetMode: 'free-only' }).provider, null);
  assert.equal(selectProvider({ capability: 'planning' }, providers).provider, null);
  assert.ok(PROVIDERS.some(provider => provider.id === 'ollama'));
  assert.ok(PROVIDERS.some(provider => provider.id === 'openrouter-free'));
});

test('respects model shortlist priority and strict free/account budget guards', () => {
  const providers = [
    { id: 'codex', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' },
    { id: 'model:p1', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'free-tier', hosted: true, free: true, modelPriority: 'P1' },
    { id: 'model:p0', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'free-tier', hosted: true, free: true, modelPriority: 'P0' },
    { id: 'model:metered', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'metered', hosted: true, free: false }
  ];
  assert.equal(selectProvider({ capability: 'code' }, providers).provider.id, 'model:p0');
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'free-only' }).provider.id, 'model:p0');
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
  assert.equal(selectProvider({ capability: 'code', agent: 'model:metered' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
});

test('builds project-neutral fallback tasks with a valid dependency graph', async () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('must not call'); } });
  const plan = await planner.createExecutionDAG('Add an export command', { providers: [] });
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.ok(plan.tasks.some(task => task.id === 'implement-objective'));
  assert.ok(plan.tasks.every(task => task.prompt.includes('Add an export command')));
  assert.ok(!plan.tasks.some(task => /Solidity|Ethereum|Foundry/.test(task.title + task.prompt)));
});

test('uses local Ollama only when available, and sends metadata rather than source contents', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-planner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js' } }));
  fs.writeFileSync(path.join(root, 'secret-source.js'), 'NEVER_SEND_THIS_SOURCE_CONTENT');
  let request;
  const planner = new TaskPlanner(root, {
    env: {},
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({ message: { content: JSON.stringify({ tasks: [
          { id: 'inspect', title: 'Inspect project', capability: 'planning', mode: 'plan', prompt: 'Read the project instructions.', dependencies: [] },
          { id: 'implement', title: 'Implement change', capability: 'code', mode: 'edit', prompt: 'Make the change.', dependencies: ['inspect'] }
        ] }) } })
      };
    }
  });
  const plan = await planner.createExecutionDAG('Add a report', {
    providers: [{ id: 'ollama', status: 'ready', model: 'qwen-local', endpoint: 'http://127.0.0.1:11434' }]
  });
  assert.equal(plan.planning.source, 'ollama/qwen-local');
  assert.match(request.url, /127\.0\.0\.1/);
  assert.equal(JSON.stringify(request.body).includes('NEVER_SEND_THIS_SOURCE_CONTENT'), false);
  assert.ok(JSON.stringify(request.body).includes('secret-source.js'));
});

test('never contacts OpenRouter unless free API planning is explicitly enabled', async () => {
  let called = false;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async () => { called = true; throw new Error('network call not expected'); }
  });
  const plan = await planner.createExecutionDAG('Analyze a project', { providers: [], allowFreeApi: false });
  assert.equal(called, false);
  assert.equal(plan.planning.source, 'deterministic-fallback');
});

test('no-new-api-billing disables hosted planning even when the free route was requested', async () => {
  let called = false;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async () => { called = true; throw new Error('hosted API must not be contacted'); }
  });
  const plan = await planner.createExecutionDAG('Map the project', {
    providers: [], allowFreeApi: true, budgetMode: 'no-new-api-billing'
  });
  assert.equal(called, false);
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.match(plan.planning.reason, /disabled by --budget no-new-api-billing/);
});

test('uses only the free OpenRouter route after explicit opt-in and falls back from provider failure', async () => {
  let request;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({ model: 'provider/free-model', choices: [{ message: { content: JSON.stringify({ tasks: [
          { id: 'review', title: 'Review project', capability: 'review', mode: 'edit', prompt: 'Inspect the repository.', dependencies: [] },
          { id: 'change', title: 'Implement change', capability: 'code', mode: 'edit', prompt: 'Implement the requested improvement.', dependencies: ['review'] }
        ] }) } }] })
      };
    }
  });
  const plan = await planner.createExecutionDAG('Add safe output', { providers: [], allowFreeApi: true });
  assert.equal(request.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(request.body.model, 'openrouter/free');
  assert.equal(request.options.headers.authorization, 'Bearer test-secret');
  assert.equal(plan.planning.source, 'provider/free-model');
  assert.equal(plan.tasks.find(task => task.id === 'review').readOnly, true);
  assert.ok(plan.tasks.every(task => task.prompt.includes('do not deploy')));
});

test('uses Kilo Auto Free for planning when opted in and no OpenRouter key is configured', async () => {
  let request;
  const planner = new TaskPlanner(process.cwd(), {
    env: {},
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ model: 'kilo-auto/free', choices: [{ message: { content: JSON.stringify({ tasks: [
        { id: 'review', title: 'Review project', capability: 'review', mode: 'plan', prompt: 'Inspect the structure.', dependencies: [] },
        { id: 'change', title: 'Implement change', capability: 'code', mode: 'edit', prompt: 'Make a small improvement.', dependencies: ['review'] }
      ] }) } }] }) };
    }
  });
  const plan = await planner.createExecutionDAG('Add a summary file', { allowFreeApi: true });
  assert.equal(request.url, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
  assert.equal(request.body.model, 'kilo-auto/free');
  assert.equal(request.options.headers.authorization, undefined);
  assert.equal(plan.planning.source, 'kilo-auto/free');
});

test('AI disclosure table fields redact common credential formats', () => {
  const fakeOpenRouterToken = ['sk-or-v1-', 'abcdefghijklmnopqr'].join('');
  const cell = tableCell(`OPENROUTER_API_KEY=${fakeOpenRouterToken} | AWS_SECRET_ACCESS_KEY=aws-secret-value | Bearer abc.def.ghi`);
  assert.doesNotMatch(cell, /abcdefghijklmnopqr|abc\.def\.ghi|aws-secret-value/);
  assert.match(cell, /\[redacted\]/);
  assert.match(cell, /\\\|/);
});

test('builds provider arguments without shell interpolation or elevated permission bypass', () => {
  const prompt = 'Change this file; $(touch /tmp/not-run)';
  const codex = commandFor({ id: 'codex', executable: '/usr/bin/codex' }, { prompt, mode: 'edit' }, '/project with spaces');
  assert.equal(codex.args.at(-1), prompt);
  assert.ok(codex.args.includes('/project with spaces'));
  const agy = commandFor({ id: 'agy', executable: '/usr/bin/agy' }, { prompt, mode: 'edit' }, '/project');
  assert.ok(agy.args.includes('--sandbox'));
  assert.ok(!agy.args.includes('--dangerously-skip-permissions'));
  const openCode = commandFor({ id: 'opencode', executable: '/usr/bin/opencode' }, { prompt, mode: 'plan' }, '/project');
  assert.ok(openCode.args.includes('--format'));
  assert.ok(openCode.args.includes('json'));
  assert.ok(openCode.args.includes('--agent'));
  assert.equal(openCode.args.at(-1), prompt);
  assert.equal(safeText('api_key=topsecret \u001b[2Jvisible'), 'api_key=[redacted] visible');
  const fakePrivateKeyBlock = ['-----BEGIN ', 'PRIVATE KEY-----\nsecret-material\n-----END ', 'PRIVATE KEY-----'].join('');
  assert.doesNotMatch(safeText(fakePrivateKeyBlock), /secret-material/);
  const fakeGitHubToken = ['ghp_', '123456789012345678901234567890123456'].join('');
  const fakeLiveToken = ['sk_', 'live_', '12345678901234567890'].join('');
  const fakeHuggingFaceToken = ['hf_', '12345678901234567890'].join('');
  assert.doesNotMatch(safeText(fakeGitHubToken), /123456789012345678901234567890123456/);
  assert.doesNotMatch(safeText(fakeLiveToken), /12345678901234567890/);
  assert.doesNotMatch(safeText(fakeHuggingFaceToken), /12345678901234567890/);
});
