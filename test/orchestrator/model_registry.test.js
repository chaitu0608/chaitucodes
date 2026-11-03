'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CATALOG_TTL_MS, HEALTH_TTL_MS, ModelRegistry, evaluateFreshness, listRecords, normalizeRecord, summarizeSnapshot } = require('../../orchestrator/model_registry');
const { normalizeModel } = require('../../orchestrator/model_catalog');

function model(id, gateway) {
  return normalizeModel({
    id,
    name: id,
    supported_parameters: ['tools'],
    pricing: { prompt: '0', completion: '0' },
    context_length: 32768,
    architecture: { input_modalities: ['text'] }
  }, gateway);
}

function gateway(id, models, extra = {}) {
  return {
    id, label: id.toUpperCase(), status: 'available', configured: true,
    costClass: id === 'local' ? 'local' : 'account', models,
    catalogPageCount: 1, privacy: 'fixture policy', ...extra
  };
}

function tempRegistry(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-model-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new ModelRegistry({ stateDir: root });
}

test('normalizes and stores all 365 synthetic catalog rows without collapsing providers or variants', t => {
  const registry = tempRegistry(t);
  const catalog = gateway('mock', Array.from({ length: 365 }, (_, index) => model('family/model-' + index, { id: 'mock', label: 'Mock', costClass: 'account' })));
  catalog.models.push(model('family/shared', { id: 'mock', label: 'Mock', costClass: 'account' }));
  const second = gateway('other', [model('family/shared', { id: 'other', label: 'Other', costClass: 'account' })]);
  const snapshot = registry.syncFromGateways([catalog, second], { observedAt: '2026-11-02T00:00:00.000Z' });
  assert.equal(snapshot.records.length, 367);
  assert.equal(snapshot.records.find(row => row.endpoint_id === 'mock:family/model-0').access_tier, 'account');
  assert.equal(snapshot.records.find(row => row.endpoint_id === 'other:family/shared').provider, 'other');
  assert.equal(snapshot.records.every(row => row.catalog_price.verified === false), true);
  assert.equal(snapshot.records.every(row => row.inference_state === 'untested'), true);
  assert.equal(listRecords(snapshot, { provider: 'mock', limit: 200 }).total, 366);
  assert.equal(summarizeSnapshot(snapshot).total_records, 367);
  assert.equal(snapshot.inferenceCallsMade, 0);
});

test('saves least-privilege atomic snapshots and carries forward only safe health fields', t => {
  const registry = tempRegistry(t);
  const first = registry.syncFromGateways([gateway('mock', [model('alpha', { id: 'mock', label: 'Mock', costClass: 'account' })])]);
  const record = { ...first.records[0], last_checked_at: '2026-11-02T00:00:00.000Z', last_probe: {
    kind: 'synthetic-chat-health', http_status: 200, compliant: true, returned_model_id: 'alpha',
    usage: { total_tokens: 3 }, reported_cost_usd: null, cost_verified: false, error_code: null,
    latency_ms: 20, observed_at: '2026-11-02T00:00:00.000Z', prompt_persisted: false
  } };
  registry.save({ ...first, records: [record] });
  const next = registry.syncFromGateways([gateway('mock', [model('alpha', { id: 'mock', label: 'Mock', costClass: 'account' })])]);
  assert.equal(next.records[0].last_probe.compliant, true);
  assert.equal(next.records[0].last_probe.prompt_persisted, false);
  assert.equal(fs.statSync(registry.latestFile).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(registry.previousFile), true);
  assert.deepEqual(fs.readdirSync(registry.directory).filter(name => name.includes('.tmp-')), []);
  assert.equal(JSON.parse(fs.readFileSync(registry.previousFile, 'utf8')).snapshotId, first.snapshotId);
});

test('records real model task results without persisting prompt or output and serializes parallel evidence writes', async t => {
  const registry = tempRegistry(t);
  registry.syncFromGateways([gateway('mock', [model('alpha', { id: 'mock', label: 'Mock', costClass: 'account' })])]);
  const results = await Promise.all(Array.from({ length: 8 }, (_, index) => registry.recordExecutionEvidence({
    provider: 'mock', modelId: 'alpha', capability: 'code', success: true, verified: true, latencyMs: 20 + index, toolCalls: 2
  })));
  assert.equal(results.every(result => result.recorded), true);
  const snapshot = registry.load();
  const record = snapshot.records[0];
  assert.equal(record.inference_state, 'task_verified');
  assert.equal(record.task_profiles.code.status, 'task_verified');
  assert.equal(record.task_profiles.code.sample_count, 8);
  assert.equal(record.task_profiles.code.score, 1);
  assert.equal(record.latency_sample_count, 8);
  assert.equal(record.last_execution.outcome, 'task_verified');
  assert.equal(record.observed_capabilities.includes('tool_calling'), true);
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE_PROMPT_SENTINEL'), false);
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE_OUTPUT_SENTINEL'), false);
});

test('selected-provider sync preserves other providers; successful catalog removal becomes withdrawn', t => {
  const registry = tempRegistry(t);
  const first = registry.syncFromGateways([
    gateway('kilo', [model('kilo/item:free', { id: 'kilo', label: 'Kilo', costClass: 'account' })]),
    gateway('openrouter', [model('router/item', { id: 'openrouter', label: 'OpenRouter', costClass: 'account' })])
  ]);
  const partial = registry.syncFromGateways([
    gateway('kilo', [model('kilo/item:free', { id: 'kilo', label: 'Kilo', costClass: 'account' })])
  ], { selectedProviderIds: ['kilo'] });
  assert.equal(partial.records.some(row => row.endpoint_id === 'openrouter:router/item'), true);
  assert.equal(partial.records.find(row => row.endpoint_id === 'kilo:kilo/item:free').access_tier, 'free');
  const withdrawn = registry.syncFromGateways([
    gateway('kilo', [], { status: 'empty-catalog' })
  ], { selectedProviderIds: ['kilo'] });
  assert.equal(withdrawn.records.find(row => row.endpoint_id === 'kilo:kilo/item:free').catalog_status, 'withdrawn');
  assert.ok(withdrawn.comparison.withdrawn_endpoint_ids.includes('kilo:kilo/item:free'));
  assert.ok(withdrawn.records.some(row => row.endpoint_id === 'openrouter:router/item'));
  assert.ok(first.snapshotId);
});

test('unavailable provider metadata is retained as stale and cannot be counted as currently listed', t => {
  const registry = tempRegistry(t);
  registry.syncFromGateways([gateway('mock', [model('alpha', { id: 'mock', label: 'Mock', costClass: 'account' })])]);
  const stale = registry.syncFromGateways([gateway('mock', [], { status: 'unavailable', error: 'HTTP 503' })]);
  assert.equal(stale.records[0].catalog_status, 'stale');
  assert.equal(stale.records[0].inference_state, 'untested');
  assert.equal(stale.staleEndpointCount, 1);
});

test('catalog metadata and cache retain no credentials or prompt content', t => {
  const registry = tempRegistry(t);
  const token = 'sk-or-v1-abcdefghijklmnopqr';
  const exposedGateway = gateway('mock', [normalizeModel({
    id: 'vendor/tool', name: 'vendor/tool', description: 'authorization: Bearer ' + token,
    supported_parameters: ['tools']
  }, { id: 'mock', label: 'Mock', costClass: 'account', modelsUrl: 'https://example.invalid/models', apiEnvKey: 'MOCK_API_KEY' })]);
  exposedGateway.apiEnvKey = 'MOCK_API_KEY';
  exposedGateway.modelsUrl = 'https://example.invalid/models';
  const snapshot = registry.syncFromGateways([exposedGateway]);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /abcdefghijklmnopqr/);
  assert.doesNotMatch(serialized, /MOCK_API_KEY/);
  assert.match(serialized, /authorization: Bearer \[redacted\]/);
  assert.doesNotMatch(serialized, /prompt/i);
});


test('offline reads mark aged catalog and inference evidence stale', () => {
  const now = Date.now();
  const old = new Date(now - Math.max(CATALOG_TTL_MS, HEALTH_TTL_MS) - 1000).toISOString();
  const snapshot = { records: [{
    endpoint_id: 'provider:model', provider: 'provider', model_id: 'model', display_name: 'Model',
    catalog_status: 'listed', catalog_observed_at: old, inference_state: 'healthy', last_checked_at: old,
    notes: [], access_tier: 'account', modalities: ['text'], advertised_capabilities: [],
    preference: { roles: [] }, supported_endpoint_type: 'chat'
  }] };
  const evaluated = evaluateFreshness(snapshot, now);
  assert.equal(evaluated.records[0].catalog_status, 'stale');
  assert.equal(evaluated.records[0].inference_state, 'stale');
  assert.equal(snapshot.records[0].catalog_status, 'listed', 'freshness display is read-only');
});
