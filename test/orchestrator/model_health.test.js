'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planModelProbes, runModelProbes, MAX_PROBE_REQUESTS } = require('../../orchestrator/model_health');

function record(provider, modelId, overrides = {}) {
  return {
    endpoint_id: provider + ':' + modelId,
    provider,
    model_id: modelId,
    catalog_status: 'listed',
    supported_endpoint_type: 'chat',
    access_tier: 'free',
    billing_eligibility: 'provider_documented_free_variant',
    privacy_class: 'remote_logging_disclosed',
    inference_state: 'untested',
    last_success_at: null,
    latency_ms_p50: null,
    latency_ms_p95: null,
    task_profiles: {},
    ...overrides
  };
}

function opts(overrides = {}) {
  return {
    tier: 'free', maxRequests: 5, confirm: true, acceptRemotePrivacy: true,
    confidential: false, env: {}, ...overrides
  };
}

test('health planning fails closed on missing confirmation, non-free classes, non-chat endpoints, and private mode', () => {
  const snapshot = { records: [record('kilo', 'one:free')] };
  assert.throws(() => planModelProbes(snapshot, ['kilo:one:free'], opts({ confirm: false })), /--confirm/);
  assert.throws(() => planModelProbes(snapshot, ['kilo:one:free'], opts({ tier: 'account' })), /Only free-tier/);
  assert.throws(() => planModelProbes(snapshot, ['kilo:one:free'], opts({ confidential: true })), /local-only/);
  assert.throws(() => planModelProbes(snapshot, ['kilo:one:free'], opts({ maxRequests: MAX_PROBE_REQUESTS + 1 })), /--max-requests/);
  const skipped = planModelProbes({ records: [
    record('kilo', 'zero-price', { billing_eligibility: 'unknown' }),
    record('kilo', 'embed:free', { supported_endpoint_type: 'embedding' }),
    record('openrouter', 'chat:free', { privacy_class: 'remote_unknown' })
  ] }, ['kilo:zero-price', 'kilo:embed:free', 'openrouter:chat:free'], opts({ acceptRemotePrivacy: false }));
  assert.equal(skipped.selected.length, 0);
  assert.match(skipped.skipped[0].reason, /not backed/);
  assert.match(skipped.skipped[1].reason, /not verified as chat/);
  assert.match(skipped.skipped[2].reason, /explicit/);
});

test('health probes run sequentially with a synthetic prompt and persist bounded evidence only', async () => {
  const snapshot = { schemaVersion: 1, records: Array.from({ length: 3 }, (_, index) => record('kilo', 'model-' + index + ':free')) };
  let active = 0;
  let maxActive = 0;
  const seenBodies = [];
  const updated = [];
  const result = await runModelProbes({
    snapshot,
    modelIds: snapshot.records.map(item => item.endpoint_id),
    options: opts(),
    registry: { save(value) { updated.push(value); } },
    now: () => new Date('2026-11-02T00:00:00.000Z'),
    fetchImpl: async (_url, request) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      seenBodies.push(JSON.parse(request.body));
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return {
        ok: true, status: 200,
        json: async () => ({ model: 'kilo/model:free', choices: [{ message: { content: 'READY' } }], usage: { total_tokens: 3 } })
      };
    }
  });
  assert.equal(maxActive, 1);
  assert.equal(seenBodies.length, 3);
  assert.ok(seenBodies.every(body => body.max_tokens <= 8 && body.messages.some(message => message.content.includes('Reply with exactly: READY'))));
  assert.equal(result.evidence.every(item => item.state === 'callable' && item.compliant), true);
  assert.equal(result.snapshot.inferenceCallsMade, 3);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].records[0].last_probe.prompt_persisted, false);
  assert.equal(JSON.stringify(updated).includes('private task'), false);
});

test('health batch stops after provider rate limiting and never falls back', async () => {
  const snapshot = { schemaVersion: 1, records: [record('kilo', 'first:free'), record('kilo', 'second:free')] };
  let calls = 0;
  const result = await runModelProbes({
    snapshot, modelIds: snapshot.records.map(row => row.endpoint_id), options: opts(),
    fetchImpl: async () => { calls += 1; return { ok: false, status: 429 }; }
  });
  assert.equal(calls, 1);
  assert.equal(result.evidence[0].state, 'rate_limited');
  assert.match(result.skipped[0].reason, /circuit/);
  assert.equal(result.summary.stopped_on_provider_failure, true);
});

test('probe planner only uses exact unique IDs within the explicit request cap', () => {
  const snapshot = { records: [record('kilo', 'a:free'), record('kilo', 'b:free')] };
  const result = planModelProbes(snapshot, ['kilo:a:free', 'kilo:a:free', 'kilo:b:free'], opts({ maxRequests: 2 }));
  assert.equal(result.requested_count, 2);
  assert.equal(result.selected.length, 2);
});

test('health maps authorization, balance, forbidden, unsupported, and server errors precisely', async () => {
  for (const [status, expected] of [[401, 'auth_failed'], [402, 'insufficient_balance'], [403, 'blocked'], [404, 'unsupported'], [500, 'error']]) {
    const snapshot = { schemaVersion: 1, records: [record('kilo', 'one:free')] };
    const result = await runModelProbes({
      snapshot, modelIds: ['kilo:one:free'], options: opts(),
      fetchImpl: async () => ({ ok: false, status })
    });
    assert.equal(result.evidence[0].state, expected, 'HTTP ' + status);
    assert.equal(result.summary.attempted_count, 1);
  }
});
