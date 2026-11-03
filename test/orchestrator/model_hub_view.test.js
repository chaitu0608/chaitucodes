'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FILTERS, renderModelHub } = require('../../ui/model_hub_view');

function fixtureSnapshot() {
  const observedAt = new Date().toISOString();
  const record = (id, access, tier) => ({
    endpoint_id: 'kilo:' + id,
    provider: 'kilo', model_id: id, display_name: id, catalog_observed_at: observedAt,
    catalog_status: 'listed', access_tier: tier, billing_eligibility: access,
    catalog_price: { input_per_million: null, output_per_million: null },
    context_tokens: null, modalities: ['text'], advertised_capabilities: ['tool_calling'],
    supported_endpoint_type: 'chat', credential_state: 'not_required',
    inference_state: 'untested', last_success_at: null, last_checked_at: null,
    privacy_class: 'remote_logging_disclosed', aliases: [],
    preference: { name: 'Coding model', priority: 'P1', roles: ['code'], match_confidence: 'exact-id' },
    task_profiles: { code: { score: null, sample_count: 0, status: 'untested' } }
  });
  return {
    schemaVersion: 1, snapshotId: 'snapshot-test', syncCompletedAt: observedAt, inferenceCallsMade: 0,
    providers: [{ id: 'kilo', status: 'available', model_count: 2 }],
    records: [record('vendor/alpha:free', 'provider_documented_free_variant', 'free'), record('vendor/beta', 'unknown', 'account')]
  };
}

test('Model Hub renders exact provider IDs, catalog-only health, and selected model evidence', () => {
  const view = renderModelHub(fixtureSnapshot(), { width: 100, selection: 0, limit: 2 });
  const text = view.lines.join('\n');
  assert.match(text, /MODEL HUB · CACHED CATALOG · NO INFERENCE/);
  assert.match(text, /kilo:vendor\/alpha:free/);
  assert.match(text, /billing evidence: provider_documented_free_variant/);
  assert.match(text, /inference: untested/);
  assert.match(text, /privacy: remote_logging_disclosed/);
  assert.equal(view.total, 2);
  assert.equal(view.selected.model_id, 'vendor/alpha:free');
  assert.equal(FILTERS.includes('free'), true);
});

test('Model Hub filters and searches cached rows offline with bounded paging', () => {
  const snapshot = fixtureSnapshot();
  const free = renderModelHub(snapshot, { filter: 'free', limit: 1 });
  assert.equal(free.total, 1);
  assert.equal(free.records[0].model_id, 'vendor/alpha:free');
  const page = renderModelHub(snapshot, { offset: 1, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.records[0].model_id, 'vendor/beta');
  assert.equal(page.pageCount, 2);
  const search = renderModelHub(snapshot, { search: 'beta', limit: 1 });
  assert.equal(search.total, 1);
  assert.equal(search.records[0].model_id, 'vendor/beta');
  const empty = renderModelHub(null);
  assert.match(empty.lines.join('\n'), /chaitucodes models sync/);
});
