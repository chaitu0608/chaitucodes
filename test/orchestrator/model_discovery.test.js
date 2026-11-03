'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CATALOG_PAGE_SIZE, discoverGateways, fetchCatalog, modelWorkerRecords, normalizeModel
} = require('../../orchestrator/model_catalog');

test('Gemini listing uses bounded nextPageToken pagination and provider-specific authentication', async () => {
  const calls = [];
  const gateways = await discoverGateways({
    env: { GEMINI_API_KEY: 'hidden' },
    providerIds: ['gemini'],
    fetchImpl: async (url, options) => {
      calls.push({ url: new URL(url), headers: options.headers });
      if (!calls.at(-1).url.searchParams.has('pageToken')) {
        return { ok: true, json: async () => ({
          models: [{ name: 'models/gemini-chat-alpha', displayName: 'Gemini Chat Alpha', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 10000 }],
          nextPageToken: 'next-1'
        }) };
      }
      return { ok: true, json: async () => ({
        models: [{ name: 'models/gemini-chat-beta', displayName: 'Gemini Chat Beta', supportedGenerationMethods: ['generateContent'] }]
      }) };
    }
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.searchParams.get('pageSize'), String(CATALOG_PAGE_SIZE));
  assert.equal(calls[1].url.searchParams.get('pageToken'), 'next-1');
  assert.equal(calls[0].headers['x-goog-api-key'], 'hidden');
  assert.equal(JSON.stringify(gateways).includes('hidden'), false);
  assert.equal(gateways[0].models.length, 2);
  assert.equal(gateways[0].models[0].endpointType, 'chat');
  assert.equal(gateways[0].models[0].supportsTools, false, 'generateContent support does not prove tool calling');
});

test('local Ollama workers are eligible only when /api/show reports actual tool capability', async () => {
  const calls = [];
  const gateways = await discoverGateways({
    env: {}, providerIds: ['ollama'], localOnly: true,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'gemma4:latest' }] }) };
      return { ok: true, json: async () => ({
        capabilities: ['completion', 'tools', 'vision'],
        model_info: { 'gemma4.context_length': 131072 }
      }) };
    }
  });
  assert.deepEqual(calls.map(call => call.method), ['GET', 'POST']);
  assert.equal(calls[1].body.model, 'gemma4:latest');
  const model = gateways[0].models[0];
  assert.equal(model.supportsTools, true);
  assert.equal(model.toolSupportEvidence, 'ollama-show-capabilities');
  assert.equal(model.contextLength, 131072);
  const workers = modelWorkerRecords(gateways);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].hosted, false);
  assert.equal(workers[0].costClass, 'local');

  const noTools = await discoverGateways({
    env: {}, providerIds: ['ollama'], localOnly: true,
    fetchImpl: async url => url.endsWith('/api/tags')
      ? { ok: true, json: async () => ({ models: [{ name: 'text-only:latest' }] }) }
      : { ok: true, json: async () => ({ capabilities: ['completion'] }) }
  });
  assert.equal(noTools[0].models[0].supportsTools, false);
  assert.equal(modelWorkerRecords(noTools).length, 0);
});

test('Cloudflare listing follows documented page/per_page pagination and preserves all IDs', async () => {
  const requestedPages = [];
  const gateways = await discoverGateways({
    env: { CLOUDFLARE_API_TOKEN: 'hidden', CLOUDFLARE_ACCOUNT_ID: 'acct-private' },
    providerIds: ['cloudflare'],
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      requestedPages.push({ page: parsed.searchParams.get('page'), perPage: parsed.searchParams.get('per_page'), auth: options.headers.authorization });
      const page = Number(parsed.searchParams.get('page'));
      if (page === 1) return { ok: true, json: async () => ({
        result: Array.from({ length: 100 }, (_, index) => ({ id: '@cf/model-' + index, task: 'Text Generation', supports_tools: true })),
        result_info: { total_pages: 2 }
      }) };
      return { ok: true, json: async () => ({ result: [{ id: '@cf/model-last', task: 'Text Generation', supports_tools: true }], result_info: { total_pages: 2 } }) };
    }
  });
  assert.deepEqual(requestedPages.map(item => item.page), ['1', '2']);
  assert.ok(requestedPages.every(item => item.perPage === String(CATALOG_PAGE_SIZE)));
  assert.ok(requestedPages.every(item => item.auth === 'Bearer hidden'));
  assert.equal(gateways[0].models.length, 101);
  assert.equal(gateways[0].models.at(-1).id, '@cf/model-last');
  assert.equal(JSON.stringify(gateways).includes('hidden'), false, 'the account credential never enters returned catalog state');
});

test('catalog failures return status without leaking secrets and non-chat tasks are classified', async () => {
  const failed = await discoverGateways({
    env: { GROQ_API_KEY: 'secret' },
    providerIds: ['groq'],
    fetchImpl: async () => ({ ok: false, status: 429 })
  });
  assert.equal(failed[0].status, 'unavailable');
  assert.equal(failed[0].error, 'HTTP 429');
  assert.equal(JSON.stringify(failed).includes('secret'), false);

  const groq = { id: 'groq', label: 'Groq', costClass: 'account' };
  assert.equal(normalizeModel({ id: 'vendor/embed-v1' }, groq).endpointType, 'embedding');
  assert.equal(normalizeModel({ id: 'vendor/reranker-v1' }, groq).endpointType, 'rerank');
  assert.equal(normalizeModel({ id: 'vendor/speech-v1' }, groq).endpointType, 'audio');
  assert.equal(normalizeModel({ id: 'vendor/custom' }, { id: 'mock', label: 'Mock', costClass: 'account' }).endpointType, 'unknown');
});

test('direct catalog pagination honors an exact stable-token stop and blocks unconfigured provider fetches', async () => {
  let count = 0;
  const kilo = { id: 'kilo', catalogKind: 'gemini' };
  const result = await fetchCatalog(kilo, 'https://example.invalid/models', {}, async () => {
    count += 1;
    return { ok: true, json: async () => ({ models: [{ name: 'models/alpha' }], nextPageToken: 'same' }) };
  });
  assert.equal(count, 2);
  assert.equal(result.pageCount, 2);
  assert.equal(result.models.length, 1);

  let called = false;
  const missing = await discoverGateways({ env: {}, providerIds: ['groq'], includeUnconfigured: true, fetchImpl: async () => { called = true; } });
  assert.equal(called, false);
  assert.equal(missing[0].status, 'unconfigured');
});

test('known-complete 100-page Cloudflare catalog is not falsely labeled truncated', async () => {
  const { fetchCatalog } = require('../../orchestrator/model_catalog');
  const gateway = { id: 'cloudflare', catalogKind: 'cloudflare' };
  let calls = 0;
  const result = await fetchCatalog(gateway, 'https://example.invalid/models', {}, async url => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get('page'));
    return {
      ok: true,
      json: async () => ({
        result: Array.from({ length: 100 }, (_, index) => ({ id: 'page-' + page + '/model-' + index })),
        result_info: { total_pages: 100 }
      })
    };
  });
  assert.equal(calls, 100);
  assert.equal(result.pageCount, 100);
  assert.equal(result.models.length, 10000);
  assert.equal(result.truncated, false);
});
