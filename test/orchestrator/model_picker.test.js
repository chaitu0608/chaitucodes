'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { modelPickerChoices } = require('../../orchestrator/model_picker');
const { modelWorkerRecords } = require('../../orchestrator/model_catalog');

function record(overrides = {}) {
  const now = new Date().toISOString();
  return {
    endpoint_id: 'local:verified-code',
    provider: 'local',
    model_id: 'verified-code',
    display_name: 'Verified Code',
    catalog_observed_at: now,
    catalog_status: 'listed',
    access_tier: 'local',
    advertised_capabilities: ['tool_calling'],
    observed_capabilities: [],
    inference_state: 'task_verified',
    last_checked_at: now,
    credential_state: 'not_required',
    supported_endpoint_type: 'chat',
    privacy_class: 'local',
    ...overrides
  };
}

test('model chooser includes only fresh, configured, task-capable workers allowed by session policy', () => {
  const snapshot = { records: [
    record(),
    record({ endpoint_id: 'free:free-code', provider: 'free', model_id: 'free-code', access_tier: 'free', credential_state: 'configured', privacy_class: 'remote_unknown' }),
    record({ endpoint_id: 'paid:paid-code', provider: 'paid', model_id: 'paid-code', access_tier: 'metered', credential_state: 'configured' }),
    record({ endpoint_id: 'unknown:unknown-code', provider: 'unknown', model_id: 'unknown-code', credential_state: 'missing' }),
    record({ endpoint_id: 'unverified:code', provider: 'unverified', model_id: 'code', inference_state: 'untested' }),
    record({ endpoint_id: 'image:vision', provider: 'image', model_id: 'vision', supported_endpoint_type: 'image' }),
    record({ endpoint_id: 'stale:code', provider: 'stale', model_id: 'code', catalog_observed_at: '2000-01-01T00:00:00.000Z' })
  ] };

  const localOnly = modelPickerChoices(snapshot, { budgetMode: 'configured-account' });
  assert.deepEqual(localOnly.map(choice => choice.id), [null, 'model:local:verified-code']);

  const freeOnly = modelPickerChoices(snapshot, { budgetMode: 'free-only', remoteWorkers: true });
  assert.deepEqual(freeOnly.map(choice => choice.id), [null, 'model:free:free-code', 'model:local:verified-code']);

  const confidential = modelPickerChoices(snapshot, { confidential: true, remoteWorkers: true });
  assert.deepEqual(confidential.map(choice => choice.id), [null, 'model:local:verified-code']);
  const noNewBilling = modelPickerChoices(snapshot, { budgetMode: 'no-new-api-billing', remoteWorkers: true });
  assert.deepEqual(noNewBilling.map(choice => choice.id), [null, 'model:local:verified-code']);
});

test('model chooser exact worker IDs match the existing gateway worker adapter IDs', () => {
  const model = {
    id: 'north-code', name: 'North Code', supportsTools: true, endpointType: 'chat',
    free: true, freeEligibility: 'provider-documented-free-variant', preference: { roles: ['code'] }
  };
  const gateway = {
    id: 'gateway', label: 'Gateway', status: 'available', costClass: 'free-tier',
    baseUrl: 'https://gateway.example/v1', models: [model]
  };
  const choices = modelPickerChoices({ records: [record({
    endpoint_id: 'gateway:north-code', provider: 'gateway', model_id: 'north-code', display_name: 'North Code',
    access_tier: 'free', credential_state: 'configured', privacy_class: 'remote_unknown'
  })] }, { budgetMode: 'free-only', remoteWorkers: true });
  const actualWorkerId = modelWorkerRecords([gateway])[0].id;
  assert.equal(choices.find(choice => choice.id)?.id, actualWorkerId);
});
