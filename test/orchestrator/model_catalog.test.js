'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  discoverGateways, hasToolSupport, modelWorkerRecords, normalizeModel, publicModelRows
} = require('../../orchestrator/model_catalog');

test('model shortlist is preference metadata and live catalogs determine availability', async () => {
  const env = { OPENROUTER_API_KEY: 'test-secret' };
  const gateways = await discoverGateways({
    env,
    providerIds: ['openrouter'],
    fetchImpl: async url => {
      assert.equal(url, 'https://openrouter.ai/api/v1/models');
      return { ok: true, json: async () => ({ data: [
        { id: 'cohere/north-mini-code', name: 'Cohere North Mini Code', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, context_length: 131072 },
        { id: 'cohere/north-mini-code:free', name: 'Cohere North Mini Code Free', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, context_length: 131072 },
        { id: 'nvidia/llama-nemotron-rerank-vl', name: 'Llama Nemotron Rerank VL', supported_parameters: ['tools'] },
        { id: 'nvidia/nemotron-3-nano-omni', name: 'NVIDIA Nemotron 3 Nano Omni', supported_parameters: ['tools'] },
        { id: 'thinking-machines/inkling-small', name: 'Thinking Machines Inkling Small', supported_parameters: ['tools'] },
        { id: 'vendor/unknown-chat', name: 'Unknown Chat' }
      ] }) };
    }
  });
  const openrouter = gateways.find(gateway => gateway.id === 'openrouter');
  assert.equal(openrouter.status, 'available');
  assert.equal(JSON.stringify(gateways).includes('test-secret'), false);
  assert.equal(openrouter.models[0].preference.name, 'Cohere North Mini Code');
  assert.equal(openrouter.models[0].free, false, 'zero catalog price alone is not free-tier proof');
  assert.equal(openrouter.models[1].free, true, 'an explicit provider free variant is classified separately');
  assert.equal(openrouter.models[1].freeEligibility, 'provider-documented-free-variant');
  assert.equal(openrouter.models[2].supportsRerank, true);
  assert.equal(openrouter.models[4].preference.name, 'Thinking Machines Inkling Small');
  assert.equal(hasToolSupport({ providers: [{ supports_tools: true }, { supports_tools: false }] }), false);

  const workers = modelWorkerRecords(gateways);
  assert.ok(workers.some(worker => worker.id === 'model:openrouter:cohere/north-mini-code'));
  assert.ok(workers.some(worker => worker.id === 'model:openrouter:free-router'));
  assert.ok(!workers.some(worker => worker.modelId === 'nvidia/llama-nemotron-rerank-vl'));
  assert.ok(!workers.some(worker => worker.modelId === 'nvidia/nemotron-3-nano-omni'));
  assert.ok(!workers.some(worker => worker.modelId === 'vendor/unknown-chat'));
  assert.deepEqual(workers.find(worker => worker.modelId === 'cohere/north-mini-code').capabilities, ['code', 'frontend', 'solidity']);

  const rows = publicModelRows(gateways);
  assert.equal(rows.preferences.find(row => row.name === 'Cohere North Mini Code').available, true);
  assert.equal(rows.preferences.find(row => row.name === 'NVIDIA Nemotron 3 Ultra').available, false);
});

test('unconfigured providers are not contacted; Kilo listing is anonymous and dynamic', async () => {
  const seen = [];
  const gateways = await discoverGateways({ env: {}, includeUnconfigured: true, fetchImpl: async (url, options) => {
    seen.push({ url, headers: options.headers });
    return { ok: true, json: async () => ({ data: [{ id: 'tool-model', supported_parameters: ['tools'] }] }) };
  } });
  assert.deepEqual(seen.filter(call => String(call.url).startsWith('https://')).map(call => call.url), ['https://ai-gateway.kilo.ai/api/v1/models']);
  assert.equal(seen.find(call => String(call.url).startsWith('https://')).headers.authorization, undefined);
  assert.ok(seen.some(call => String(call.url).startsWith('http://127.0.0.1:11434/')));
  assert.equal(gateways.find(gateway => gateway.id === 'groq').status, 'unconfigured');
  assert.equal(gateways.find(gateway => gateway.id === 'kilo').models[0].id, 'tool-model');
});

test('Cloudflare requires its account and token before catalog discovery', async () => {
  let cloudflareCalled = false;
  const missing = await discoverGateways({ env: { CLOUDFLARE_API_TOKEN: 'secret' }, includeUnconfigured: true, fetchImpl: async url => {
    if (String(url).includes('cloudflare.com')) cloudflareCalled = true;
    return { ok: true, json: async () => ({ data: [] }) };
  } });
  assert.equal(cloudflareCalled, false);
  assert.match(missing.find(item => item.id === 'cloudflare').error, /CLOUDFLARE_ACCOUNT_ID/);

  let requestedUrl = '';
  let auth = '';
  const gateways = await discoverGateways({
    env: { CLOUDFLARE_API_TOKEN: 'token-hidden', CLOUDFLARE_ACCOUNT_ID: 'account-123' },
    providerIds: ['cloudflare'],
    fetchImpl: async (url, options) => {
      requestedUrl = url;
      auth = options.headers.authorization;
      return { ok: true, json: async () => ({ result: [{ id: '@cf/tool-model', task: 'Text Generation', supports_tools: true }] }) };
    }
  });
  assert.match(requestedUrl, /accounts\/account-123\/ai\/models\/search/);
  assert.equal(auth, 'Bearer token-hidden');
  assert.equal(gateways[0].models.length, 1);
  assert.equal(JSON.stringify(gateways).includes('token-hidden'), false);
});

test('remote local-server discovery rejects an external vLLM URL', async () => {
  let vllmCalled = false;
  const gateways = await discoverGateways({
    env: { VLLM_BASE_URL: 'https://example.com/v1' },
    includeUnconfigured: true,
    fetchImpl: async url => {
      if (String(url).includes('example.com')) vllmCalled = true;
      return { ok: true, json: async () => ({ data: [] }) };
    }
  });
  assert.equal(vllmCalled, false);
  assert.equal(gateways.find(item => item.id === 'vllm').status, 'unconfigured');
  assert.equal(normalizeModel({ id: 'test' }, { id: 'x', label: 'x', costClass: 'account' }).supportsTools, false);
});

test('Groq chat models use documented function calling, while audio and moderation endpoints are excluded', () => {
  const groq = { id: 'groq', label: 'Groq', costClass: 'account' };
  assert.equal(normalizeModel({ id: 'openai/gpt-oss-120b' }, groq).supportsTools, true);
  assert.equal(normalizeModel({ id: 'whisper-large-v3' }, groq).supportsTools, false);
  assert.equal(normalizeModel({ id: 'meta-llama/prompt-guard-2-86m' }, groq).supportsTools, false);
});
