'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OrchestrationEngine } = require('../../orchestrator/engine');
const { ModelRegistry } = require('../../orchestrator/model_registry');

test('uses one selected remote worker for one bounded objective and records its real tool execution', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-remote-engine-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'remote-engine-test' }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const engine = new OrchestrationEngine(workspace, {
    env: { PATH: '', HOME: root, OPENROUTER_API_KEY: 'test-key' },
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url === 'https://openrouter.ai/api/v1/models') {
        return { ok: true, json: async () => ({ data: [{ id: 'vendor/general-tool-model', name: 'General Tool Model', supported_parameters: ['tools'] }] }) };
      }
      if (url === 'https://ai-gateway.kilo.ai/api/v1/models') return { ok: true, json: async () => ({ data: [] }) };
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      const body = JSON.parse(options.body);
      const canWrite = body.tools.some(tool => tool.function.name === 'write_file');
      const hasToolResult = body.messages.some(message => message.role === 'tool');
      if (canWrite && !hasToolResult) {
        return { ok: true, json: async () => ({ model: 'vendor/actual-route', choices: [{ message: { tool_calls: [{
          id: 'write-new', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'remote-result.txt', content: 'written by fake model' }) }
        }] } }] }) };
      }
      return { ok: true, json: async () => ({ model: 'vendor/actual-route', choices: [{ message: { content: 'Finished this task.' } }] }) };
    }
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const result = await engine.runPipeline('Create one harmless output file.', {
    dashboard: false, concurrency: 3, remoteWorkers: true
  });
  const modelCalls = calls.filter(call => call.url.endsWith('/chat/completions'));
  assert.equal(modelCalls.length, 2);
  assert.ok(result.providers.some(provider => provider.kind === 'api-model' && provider.gatewayId === 'openrouter'));
  assert.ok(result.providers.some(provider => provider.kind === 'gateway-catalog' && provider.id === 'catalog:openrouter'));
  const remoteTasks = result.tasks.filter(task => task.startedAt && task.agent?.startsWith('model:'));
  assert.equal(remoteTasks.length, 1);
  assert.equal(remoteTasks[0].status, 'SUCCEEDED');
  assert.ok(remoteTasks.every(task => task.result?.model === 'vendor/actual-route'));
  assert.equal(fs.readFileSync(path.join(workspace, 'remote-result.txt'), 'utf8'), 'written by fake model');
  assert.equal(result.tasks.length, 1);
  assert.ok(!result.providers.find(provider => provider.kind === 'api-model')?.capabilities.includes('testing'));
  const registry = new ModelRegistry({ stateDir: engine.stateDir }).load();
  const selectedProvider = result.providers.find(provider => provider.id === result.tasks[0].agent);
  const evidence = registry.records.find(record => record.endpoint_id === selectedProvider.gatewayId + ':' + selectedProvider.modelId);
  assert.ok(evidence, 'execution evidence must attach to the exact selected provider/model route');
  assert.equal(evidence.inference_state, 'tool_verified');
  assert.equal(evidence.task_profiles.code.sample_count, 0, 'tool use alone does not verify semantic task completion');
  assert.equal(evidence.last_execution.outcome, 'worker_succeeded');
});

test('remote model catalog is not contacted without explicit worker opt-in', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-remote-optin-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const urls = [];
  const engine = new OrchestrationEngine(workspace, {
    env: { PATH: '', HOME: root, OPENROUTER_API_KEY: 'test-key' },
    fetchImpl: async url => {
      urls.push(url);
      throw new Error('Unexpected request.');
    }
  });
  t.mock.method(console, 'log', () => {});
  const result = await engine.runPipeline('Review the project.', { dashboard: false });
  assert.equal(result.plan.planning.source, 'deterministic-fallback');
  assert.deepEqual(urls, []);
});
