'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ModelRegistry } = require('../../orchestrator/model_registry');
const { runModelCommand } = require('../../orchestrator/model_commands');

function capture() {
  return { value: '', write(text) { this.value += String(text); } };
}

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-model-commands-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('models sync is metadata-only and supports a provider-scoped offline registry', async t => {
  const root = tempRoot(t);
  const out = capture();
  const err = capture();
  const snapshot = await runModelCommand({
    args: ['sync', '--provider', 'kilo'],
    env: { HOME: root },
    stateDir: path.join(root, '.chaitucodes', 'state'),
    stdout: out, stderr: err,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://ai-gateway.kilo.ai/api/v1/models');
      assert.equal(options.method, undefined);
      assert.equal(options.headers.authorization, undefined);
      return { ok: true, json: async () => ({ data: [
        { id: 'vendor/explicit:free', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
        { id: 'vendor/zero-unknown', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } }
      ] }) };
    }
  });
  assert.equal(snapshot, 0);
  assert.equal(err.value, '');
  assert.match(out.value, /Catalog records: 2/);
  const registry = new ModelRegistry({ stateDir: path.join(root, '.chaitucodes', 'state') });
  assert.equal(registry.load().inferenceCallsMade, 0);
  assert.equal(registry.load().records.find(row => row.model_id === 'vendor/zero-unknown').access_tier, 'account');
  assert.equal(registry.load().records.find(row => row.model_id === 'vendor/explicit:free').access_tier, 'free');
});

test('models list, report and health work offline against the cached snapshot', async t => {
  const root = tempRoot(t);
  const stateDir = path.join(root, '.chaitucodes', 'state');
  await new ModelRegistry({ stateDir }).sync({
    env: {}, providerIds: ['kilo'],
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: 'catalog/model:free', supported_parameters: ['tools'] }] }) })
  });
  const listed = capture();
  const listCode = await runModelCommand({
    args: ['list', '--provider', 'kilo', '--format', 'json'], env: { HOME: root }, stateDir,
    stdout: listed, stderr: capture(), fetchImpl: async () => { throw new Error('offline command made a request'); }
  });
  assert.equal(listCode, 0);
  assert.equal(JSON.parse(listed.value).total, 1);
  const report = capture();
  await runModelCommand({ args: ['report', '--format', 'json'], env: { HOME: root }, stateDir, stdout: report, stderr: capture(), fetchImpl: async () => { throw new Error('offline command made a request'); } });
  assert.equal(JSON.parse(report.value).records.length, 1);
  const health = capture();
  await runModelCommand({ args: ['health'], env: { HOME: root }, stateDir, stdout: health, stderr: capture(), fetchImpl: async () => { throw new Error('health reads cache only'); } });
  assert.match(health.value, /no health request was made/);
});

test('confidential metadata sync is loopback-only and remote probe needs two explicit opt-ins', async t => {
  const root = tempRoot(t);
  let calls = 0;
  const blockedSync = await runModelCommand({
    args: ['sync', '--provider', 'kilo'], options: { confidential: true }, env: { HOME: root },
    stateDir: path.join(root, '.chaitucodes', 'state'), stdout: capture(), stderr: capture(),
    fetchImpl: async () => { calls += 1; }
  });
  assert.equal(blockedSync, 2);
  assert.equal(calls, 0);

  const registry = new ModelRegistry({ stateDir: path.join(root, '.chaitucodes', 'state') });
  registry.syncFromGateways([{
    id: 'kilo', label: 'Kilo', status: 'available', configured: true, costClass: 'account',
    models: [{ id: 'test:free', name: 'test', description: '', preference: null, preferenceMatchConfidence: null,
      modalities: ['text'], supportsTools: true, supportsVision: false, supportsRerank: false, endpointType: 'chat',
      free: true, freeEligibility: 'provider-documented-free-variant', priceUnit: 'usd-per-token',
      inputPrice: 0, outputPrice: 0, aliases: [], toolSupportEvidence: 'catalog-advertised', contextLength: null, role: 'test', priority: '—' }]
  }]);
  const probeOutput = capture();
  const probeError = capture();
  const noRemoteConsent = await runModelCommand({
    args: ['probe', '--model', 'kilo:test:free', '--confirm', '--accept-remote-privacy'],
    options: {}, env: { HOME: root }, stateDir: path.join(root, '.chaitucodes', 'state'),
    stdout: probeOutput, stderr: probeError, fetchImpl: async () => { calls += 1; }
  });
  assert.equal(noRemoteConsent, 2);
  assert.equal(calls, 0);
  assert.match(probeError.value, /--remote-workers/);
  const noPrivacyConsent = await runModelCommand({
    args: ['probe', '--model', 'kilo:test:free', '--confirm'],
    options: { remoteWorkers: true }, env: { HOME: root }, stateDir: path.join(root, '.chaitucodes', 'state'),
    stdout: capture(), stderr: probeError, fetchImpl: async () => { calls += 1; }
  });
  assert.equal(noPrivacyConsent, 2);
  assert.equal(calls, 0);
});

test('CLI models list subcommand is available without changing the legacy models entrypoint', t => {
  const root = tempRoot(t);
  const stateDir = path.join(root, '.chaitucodes', 'state');
  new ModelRegistry({ stateDir }).syncFromGateways([{
    id: 'kilo', label: 'Kilo', status: 'available', configured: true, costClass: 'account',
    models: [{ id: 'catalog/model:free', name: 'Catalog model', description: '', preference: null, preferenceMatchConfidence: null,
      modalities: ['text'], supportsTools: true, supportsVision: false, supportsRerank: false, endpointType: 'chat',
      free: true, freeEligibility: 'provider-documented-free-variant', priceUnit: 'unknown', inputPrice: null,
      outputPrice: null, aliases: [], toolSupportEvidence: 'catalog-advertised', contextLength: null, role: 'agent', priority: '—' }]
  }]);
  const cli = path.resolve(__dirname, '../../chaitucodes.js');
  const result = spawnSync(process.execPath, [cli, 'models', 'list', '--provider', 'kilo'], {
    encoding: 'utf8', timeout: 5000,
    env: { ...process.env, HOME: root, PATH: process.env.PATH || '', NO_COLOR: '1', CHAITUCODES_PLAIN_TUI: '1' }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('catalog/model:free'));
});
