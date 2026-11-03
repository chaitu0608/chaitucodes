'use strict';

// These are routing preferences, not an availability list. Availability is read
// from the selected gateway's live catalogue each time discovery is requested.
const MODEL_PREFERENCES = [
  { name: 'NVIDIA Nemotron 3 Ultra', aliases: ['nvidia/nemotron-3-ultra'], roles: ['planning', 'reasoning'], priority: 'P0' },
  { name: 'NVIDIA Nemotron 3.5 Super VL', aliases: ['nvidia/nemotron-3.5-super-vl'], roles: ['vision', 'planning'], priority: 'P0' },
  { name: 'NVIDIA Nemotron 3.5 Lightning', aliases: ['nvidia/nemotron-3.5-lightning'], roles: ['routing', 'classification'], priority: 'P0' },
  { name: 'Cohere North Mini Code', aliases: ['cohere/north-mini-code'], roles: ['code', 'testing'], priority: 'P0' },
  { name: 'Recursive Flint', aliases: ['recursive/flint'], roles: ['code', 'review', 'testing'], priority: 'P1' },
  { name: 'Thinking Machines Inkling', aliases: ['thinking-machines/inkling'], roles: ['planning', 'reasoning'], priority: 'P1' },
  { name: 'Thinking Machines Inkling Small', aliases: ['thinking-machines/inkling-small'], roles: ['routing', 'classification'], priority: 'P1' },
  { name: 'Dots3-Note Preview', aliases: ['dots3-note-preview', 'dots-studio/dots3-note'], roles: ['code', 'planning'], priority: 'P1' },
  { name: 'Poolside Laguna S 2.1', aliases: ['poolside/laguna-s-2.1'], roles: ['code', 'testing'], priority: 'P1' },
  { name: 'Google Gemma 4 26B A4B', aliases: ['google/gemma-4-26b-a4b'], roles: ['code', 'planning'], priority: 'P1' },
  { name: 'Xing4.0 29B A4B', aliases: ['xingchen/xing4.0-29b-a4b', 'xing4.0-29b-a4b'], roles: ['planning', 'reasoning'], priority: 'P2' },
  { name: 'NVIDIA Nemotron 3 Nano Omni', aliases: ['nvidia/nemotron-3-nano-omni'], roles: ['vision', 'audio', 'video'], priority: 'P2' },
  { name: 'NVIDIA Llama Nemotron Rerank VL', aliases: ['nvidia/llama-nemotron-rerank-vl'], roles: ['rerank', 'vision'], priority: 'P2' },
  { name: 'Kimi K3 / K3.1', aliases: ['moonshot/kimi-k3', 'moonshotai/kimi-k3'], roles: ['code', 'planning'], priority: 'P2' },
  { name: 'DeepSeek V4 / V4 Flash', aliases: ['deepseek/deepseek-v4'], roles: ['code', 'reasoning'], priority: 'P2' },
  { name: 'Qwen 3.5', aliases: ['qwen/qwen3.5'], roles: ['code', 'planning'], priority: 'P2' },
  { name: 'GLM family', aliases: ['z-ai/glm'], roles: ['code', 'reasoning'], priority: 'P2' },
  { name: 'Hermes 4', aliases: ['nousresearch/hermes-4'], roles: ['tool-use', 'planning'], priority: 'P2' },
  { name: 'GPT-OSS', aliases: ['openai/gpt-oss'], roles: ['reasoning', 'code'], priority: 'P2' },
  { name: 'Mistral / Devstral', aliases: ['mistralai/devstral', 'mistralai/mistral'], roles: ['code', 'testing'], priority: 'P2' },
  { name: 'Meta Llama', aliases: ['meta-llama/llama'], roles: ['reasoning', 'code'], priority: 'P2' },
  { name: 'Meta Muse Spark Open', aliases: ['meta-models/muse-spark-open'], roles: ['planning', 'reasoning'], priority: 'P2' }
];

const GATEWAYS = [
  {
    id: 'openrouter', label: 'OpenRouter', envKeys: ['OPENROUTER_API_KEY'],
    baseUrl: 'https://openrouter.ai/api/v1', modelsUrl: 'https://openrouter.ai/api/v1/models',
    costClass: 'account', priceUnit: 'usd-per-token', freeRoute: 'openrouter/free', privacy: 'hosted; upstream provider policies vary'
  },
  {
    id: 'kilo', label: 'Kilo Gateway', envKeys: ['KILO_API_KEY'], optionalAuth: true,
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1', modelsUrl: 'https://ai-gateway.kilo.ai/api/v1/models',
    costClass: 'account', freeRoute: 'kilo-auto/free', privacy: 'free auto route may log prompts and use them for provider improvement'
  },
  {
    id: 'groq', label: 'Groq', envKeys: ['GROQ_API_KEY'],
    baseUrl: 'https://api.groq.com/openai/v1', modelsUrl: 'https://api.groq.com/openai/v1/models',
    costClass: 'account', privacy: 'hosted provider; account quota and pricing apply'
  },
  {
    id: 'gemini', label: 'Google AI Studio', envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/models', catalogKind: 'gemini',
    costClass: 'account', privacy: 'free-tier data handling differs from paid tier'
  },
  {
    id: 'cloudflare', label: 'Cloudflare Workers AI', envKeys: ['CLOUDFLARE_API_TOKEN'], accountEnvKey: 'CLOUDFLARE_ACCOUNT_ID',
    costClass: 'metered', catalogKind: 'cloudflare', privacy: 'shared daily free allocation; paid usage can apply on eligible plans'
  },
  {
    id: 'huggingface', label: 'Hugging Face Inference Providers', envKeys: ['HF_TOKEN', 'HUGGINGFACEHUB_API_TOKEN'],
    baseUrl: 'https://router.huggingface.co/v1', modelsUrl: 'https://router.huggingface.co/v1/models',
    costClass: 'account', privacy: 'provider and model terms vary; credits may be limited'
  },
  {
    id: 'mistral', label: 'Mistral Studio', envKeys: ['MISTRAL_API_KEY'],
    baseUrl: 'https://api.mistral.ai/v1', modelsUrl: 'https://api.mistral.ai/v1/models',
    costClass: 'account', privacy: 'hosted provider; trial and account quotas can change'
  },
  {
    id: 'nvidia', label: 'NVIDIA Build / NIM', envKeys: ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'],
    baseUrl: 'https://integrate.api.nvidia.com/v1', costClass: 'trial',
    privacy: 'trial access; provider terms apply; no live public model-list endpoint configured'
  },
  {
    id: 'vllm', label: 'Local vLLM', envKeys: [],
    costClass: 'local', catalogKind: 'openai-local', privacy: 'local endpoint; user-managed hardware and models'
  },
  {
    id: 'ollama', label: 'Ollama Local', envKeys: [],
    costClass: 'local', catalogKind: 'ollama', privacy: 'local endpoint; user-managed hardware and models'
  }
];

const CATALOG_PAGE_SIZE = 100;
const MAX_CATALOG_PAGES = 100;
const MAX_MODELS_PER_GATEWAY = 20000;
const MAX_OLLAMA_CAPABILITY_SCANS = 512;
const OLLAMA_SHOW_CONCURRENCY = 4;

function firstEnv(env, names) {
  for (const name of names || []) if (env[name]) return { name, value: env[name] };
  return null;
}

function compact(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function matchPreference(model) {
  const haystack = compact([model.id, model.name, model.description].join(' '));
  const specificFirst = [...MODEL_PREFERENCES].sort((a, b) =>
    Math.max(...b.aliases.map(alias => alias.length)) - Math.max(...a.aliases.map(alias => alias.length)));
  return specificFirst.find(preference => preference.aliases.some(alias => {
    const needle = compact(alias);
    return needle && haystack.includes(needle);
  })) || null;
}

function firstPrice(source, keys) {
  for (const key of keys) {
    const value = key.split('.').reduce((current, part) => current?.[part], source);
    if (value === 0 || value === '0' || value === '0.0') return 0;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

function hasToolSupport(raw, gateway) {
  const supported = raw.supported_parameters || raw.supportedParameters || raw.capabilities || raw.features || [];
  if (Array.isArray(supported) && supported.some(item => /^(tools?|tool[_ -]?calling|function[_ -]?calling)$/i.test(String(item)))) return true;
  if (typeof supported === 'object' && (supported.tools === true || supported.function_calling === true || supported.functionCalling === true)) return true;
  if (raw.supports_tools === true || raw.supportsTools === true || raw.tool_calling === true || raw.function_calling === true) return true;
  if (Array.isArray(raw.providers) && raw.providers.length &&
      raw.providers.every(provider => provider.supports_tools === true || provider.supportsTools === true)) return true;
  if (gateway?.id === 'groq') {
    const modelScope = `${raw.id || ''} ${raw.name || ''} ${raw.task || raw.task_type || ''}`.toLowerCase();
    if (/whisper|orpheus|speech|transcri|text-to-speech|\btts\b|prompt-guard|moderation/.test(modelScope)) return false;
    return true;
  }
  return false;
}

function extractModels(payload) {
  if (Array.isArray(payload)) return payload;
  for (const value of [payload?.data, payload?.models, payload?.result, payload?.result?.data, payload?.result?.models]) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function normalizeModel(raw, gateway) {
  const id = String(raw.id || raw.model_id || raw.name || raw.slug || '').replace(/^models\//, '').trim();
  if (!id || id.length > 180 || !/^[a-zA-Z0-9@._:/-]+$/.test(id)) return null;
  const name = String(raw.name || raw.displayName || raw.label || id).replace(/^models\//, '').slice(0, 160);
  const description = String(raw.description || raw.summary || '').slice(0, 512);
  const pricing = raw.pricing || raw.price || {};
  const inputPrice = firstPrice({ pricing, raw }, ['pricing.prompt', 'pricing.input', 'pricing.inputToken', 'pricing.input_per_million', 'raw.input_price', 'raw.inputPrice']);
  const outputPrice = firstPrice({ pricing, raw }, ['pricing.completion', 'pricing.output', 'pricing.outputToken', 'pricing.output_per_million', 'raw.output_price', 'raw.outputPrice']);
  const explicitFreeLabel = raw.free === true || raw.is_free === true || raw.isFree === true || /:free$/i.test(id);
  const providerDocumentedFreeVariant = explicitFreeLabel && ['kilo', 'openrouter'].includes(gateway.id);
  // A $0 catalog price is not, by itself, proof of free access or billing eligibility.
  const free = providerDocumentedFreeVariant;
  const rawModalities = raw.architecture?.input_modalities || raw.input_modalities || raw.modalities || [];
  const modalities = Array.isArray(rawModalities) ? rawModalities : typeof rawModalities === 'string' ? [rawModalities] : [];
  const contextLength = Number(raw.context_length || raw.contextLength || raw.max_context_length || raw.inputTokenLimit || raw.context_window || 0) || null;
  const preference = matchPreference({ id, name, description });
  const supportsTools = hasToolSupport(raw, gateway);
  const task = String(raw.task || raw.task_type || raw.pipeline_tag || '').toLowerCase();
  const isReranker = /rerank|re-ranking/.test(task + ' ' + id + ' ' + name);
  const isVision = modalities.some?.(item => /image|video|audio/i.test(String(item))) || /vision|\bvl\b|omni|multimodal/i.test(`${id} ${name} ${description}`);
  const endpointScope = `${task} ${id} ${name} ${description}`.toLowerCase();
  const advertisedEndpoint = String(raw.supported_endpoint_type || raw.endpoint_type || raw.endpointType || '').toLowerCase();
  const endpointType = isReranker || /rerank/.test(advertisedEndpoint) ? 'rerank'
    : /embed/.test(advertisedEndpoint) || /embed|embedding/.test(endpointScope) ? 'embedding'
      : /audio|speech/.test(advertisedEndpoint) || /speech|transcri|text-to-speech|whisper|audio/.test(endpointScope) ? 'audio'
        : /image/.test(advertisedEndpoint) || /image-generation|text-to-image|image-to-image/.test(endpointScope) ? 'image'
          : /chat|completion|responses/.test(advertisedEndpoint) || supportsTools || /chat|conversational|text[\s_-]?generation|text[\s_-]?completion|generatecontent/.test(endpointScope) ? 'chat' : 'unknown';
  const explicitlyAdvertisedTools = raw.supported_parameters || raw.supportedParameters || raw.capabilities || raw.features ||
    raw.supports_tools === true || raw.supportsTools === true || raw.tool_calling === true || raw.function_calling === true;
  const toolSupportEvidence = supportsTools ? String(raw.toolSupportEvidence || (explicitlyAdvertisedTools ? 'catalog-advertised' : 'provider-contract')).slice(0, 80) : String(raw.toolSupportEvidence || 'unknown').slice(0, 80);
  const aliases = Array.isArray(raw.aliases) ? raw.aliases : Array.isArray(raw.alias_ids) ? raw.alias_ids : [];
  const exactPreferenceId = preference?.aliases?.some(alias => compact(id) === compact(alias)) === true;
  const idSuffix = isReranker ? ` · rerank${free ? ' · free' : ''}` : supportsTools ? ` · tools${free ? ' · free' : ''}` : free ? ' · free' : '';
  return {
    id,
    name,
    description,
    gatewayId: gateway.id,
    gatewayLabel: gateway.label,
    contextLength,
    modalities: Array.isArray(modalities) ? modalities : [],
    aliases: aliases.filter(alias => typeof alias === 'string' && alias.length <= 180).slice(0, 32),
    endpointType,
    supportsTools,
    toolSupportEvidence,
    supportsVision: Boolean(isVision),
    supportsRerank: Boolean(isReranker),
    free,
    explicitFreeLabel,
    freeEligibility: providerDocumentedFreeVariant ? 'provider-documented-free-variant' : 'unknown',
    inputPrice,
    outputPrice,
    priceUnit: gateway.priceUnit || (pricing.input_per_million !== undefined || pricing.output_per_million !== undefined ? 'usd-per-million-tokens' : 'unknown'),
    preference,
    preferenceMatchConfidence: preference ? (exactPreferenceId ? 'exact-id' : 'family-or-name') : null,
    role: preference?.roles?.join(', ') || (supportsTools ? 'general tool-using agent' : isVision ? 'multimodal candidate' : 'chat/planning candidate'),
    priority: preference?.priority || '—',
    costClass: free ? 'free-tier' : gateway.costClass,
    summary: `${gateway.label} · ${id}${contextLength ? ` · ${contextLength.toLocaleString()} ctx` : ''}${idSuffix}`
  };
}

function gatewayUrl(definition, env) {
  if (definition.id === 'cloudflare') {
    const account = env[definition.accountEnvKey];
    return account
      ? `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/models/search`
      : null;
  }
  if (definition.id === 'vllm') {
    const base = env.VLLM_BASE_URL;
    if (!base) return null;
    try {
      const parsed = new URL(base);
      if (!['http:', 'https:'].includes(parsed.protocol)) return null;
      if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) return null;
      return `${base.replace(/\/+$/, '')}/models`;
    } catch { return null; }
  }
  if (definition.id === 'ollama') {
    const configured = env.OLLAMA_HOST || 'http://127.0.0.1:11434';
    try {
      const parsed = new URL(configured);
      if (parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) return null;
      return `${parsed.origin}/api/tags`;
    } catch { return null; }
  }
  return definition.modelsUrl || null;
}

function gatewayHeaders(definition, env) {
  const headers = { accept: 'application/json' };
  const key = firstEnv(env, definition.envKeys);
  if (key) {
    if (definition.id === 'gemini') headers['x-goog-api-key'] = key.value;
    else headers.authorization = 'Bearer ' + key.value;
  }
  return headers;
}

async function getJson(url, headers, fetchImpl, timeoutMs = 3000) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch API unavailable.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { headers, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

async function fetchCatalog(definition, url, headers, fetchImpl) {
  if (definition.catalogKind === 'ollama') {
    const payload = await getJson(url, headers, fetchImpl);
    const rawModels = extractModels(payload).slice(0, MAX_MODELS_PER_GATEWAY);
    const scanCount = Math.min(rawModels.length, MAX_OLLAMA_CAPABILITY_SCANS);
    const showUrl = new URL('/api/show', url).toString();
    let cursor = 0;
    const enriched = new Array(rawModels.length);
    const workerCount = Math.min(OLLAMA_SHOW_CONCURRENCY, scanCount);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < scanCount) {
        const index = cursor++;
        const raw = rawModels[index];
        const modelName = String(raw.name || raw.model || raw.id || '');
        if (!modelName) { enriched[index] = raw; continue; }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        try {
          const response = await fetchImpl(showUrl, {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ model: modelName }), signal: controller.signal
          });
          if (!response.ok) throw new Error('model metadata unavailable');
          const details = await response.json();
          const capabilities = Array.isArray(details.capabilities) ? details.capabilities.map(String) : [];
          const modelInfo = details.model_info && typeof details.model_info === 'object' ? details.model_info : {};
          const contextLength = Object.entries(modelInfo).find(([key, value]) => /(?:^|\.)context_length$/i.test(key) && Number.isSafeInteger(Number(value)) && Number(value) > 0)?.[1];
          enriched[index] = {
            ...raw,
            capabilities,
            modalities: ['text', ...(capabilities.includes('vision') ? ['image'] : []), ...(capabilities.includes('audio') ? ['audio'] : [])],
            ...(contextLength ? { context_length: Number(contextLength) } : {}),
            toolSupportEvidence: capabilities.includes('tools') ? 'ollama-show-capabilities' : 'ollama-show-no-tools-capability'
          };
        } catch {
          enriched[index] = { ...raw, toolSupportEvidence: 'ollama-show-unavailable' };
        } finally { clearTimeout(timer); }
      }
    }));
    for (let index = scanCount; index < rawModels.length; index += 1) {
      enriched[index] = { ...rawModels[index], toolSupportEvidence: 'ollama-show-scan-limit' };
    }
    return { models: enriched, pageCount: 1, truncated: rawModels.length < extractModels(payload).length };
  }
  const models = [];
  const seenIds = new Set();
  let pageCount = 0;
  let truncated = false;
  let nextPageToken = null;
  let hasMorePages = false;
  let page = 1;
  const maxPages = ['gemini', 'cloudflare'].includes(definition.catalogKind) ? MAX_CATALOG_PAGES : 1;
  while (pageCount < maxPages && models.length < MAX_MODELS_PER_GATEWAY) {
    const pageUrl = new URL(url);
    if (definition.catalogKind === 'gemini') {
      pageUrl.searchParams.set('pageSize', String(CATALOG_PAGE_SIZE));
      if (nextPageToken) pageUrl.searchParams.set('pageToken', nextPageToken);
    } else if (definition.catalogKind === 'cloudflare') {
      pageUrl.searchParams.set('page', String(page));
      pageUrl.searchParams.set('per_page', String(CATALOG_PAGE_SIZE));
    }
    const payload = await getJson(pageUrl.toString(), headers, fetchImpl);
    pageCount += 1;
    const pageRecords = extractModels(payload);
    for (const raw of pageRecords) {
      const normalized = normalizeModel(raw, definition);
      if (!normalized || seenIds.has(normalized.id)) continue;
      seenIds.add(normalized.id);
      models.push(raw);
      if (models.length >= MAX_MODELS_PER_GATEWAY) { truncated = true; break; }
    }
    if (definition.catalogKind === 'gemini') {
      const token = payload?.nextPageToken;
      if (typeof token !== 'string' || !token || token === nextPageToken) { hasMorePages = false; break; }
      nextPageToken = token;
      hasMorePages = true;
    } else if (definition.catalogKind === 'cloudflare') {
      const pageInfo = payload?.result_info || payload?.resultInfo || {};
      const totalPages = Number(pageInfo.total_pages || pageInfo.totalPages || 0);
      if (totalPages && page >= totalPages) { hasMorePages = false; break; }
      if (pageRecords.length < CATALOG_PAGE_SIZE) { hasMorePages = false; break; }
      page += 1;
      hasMorePages = true;
    } else { hasMorePages = false; break; }
  }
  if (pageCount >= maxPages && hasMorePages) truncated = true;
  return { models, pageCount, truncated };
}

function isConfigured(definition, env) {
  if (definition.id === 'kilo') return true; // The free route and catalog support anonymous access.
  if (definition.id === 'vllm') return Boolean(env.VLLM_BASE_URL);
  if (definition.id === 'ollama') return true; // Catalog probing is restricted to loopback.
  const hasKey = Boolean(firstEnv(env, definition.envKeys));
  if (definition.accountEnvKey) return hasKey && Boolean(env[definition.accountEnvKey]);
  return hasKey;
}

async function discoverGateways({ env = process.env, fetchImpl = globalThis.fetch, includeUnconfigured = false, localOnly = false, providerIds = null } = {}) {
  let definitions = localOnly ? GATEWAYS.filter(definition => ['vllm', 'ollama'].includes(definition.id)) : GATEWAYS;
  if (Array.isArray(providerIds) && providerIds.length) {
    const wanted = new Set(providerIds);
    definitions = definitions.filter(definition => wanted.has(definition.id));
    const known = new Set(definitions.map(definition => definition.id));
    const unknown = providerIds.filter(id => !known.has(id));
    if (unknown.length) throw new Error('Unknown model catalog provider: ' + unknown.join(', '));
  }
  return Promise.all(definitions.map(async definition => {
    const configured = isConfigured(definition, env);
    const url = gatewayUrl(definition, env);
    if (!configured || !url) {
      if (includeUnconfigured) return {
        id: definition.id, label: definition.label, status: definition.id === 'nvidia' && configured ? 'manual-model-required' : 'unconfigured',
        configured, costClass: definition.costClass, freeRoute: definition.freeRoute || null,
        privacy: definition.privacy, models: [],
        error: definition.id === 'cloudflare' && firstEnv(env, definition.envKeys) && !env[definition.accountEnvKey]
          ? 'Set CLOUDFLARE_ACCOUNT_ID to discover account models.' : undefined
      };
      return null;
    }
    const gateway = {
      ...definition,
      configured: true,
      models: [],
      status: 'catalog-unverified',
      requestHeaders: gatewayHeaders(definition, env),
      apiEnvKey: firstEnv(env, definition.envKeys)?.name || null,
      catalogUrl: url,
      baseUrl: definition.id === 'cloudflare'
        ? `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/ai/v1`
        : definition.id === 'vllm' ? String(env.VLLM_BASE_URL).replace(/\/+$/, '') : definition.baseUrl
    };
    if (definition.id === 'ollama') gateway.baseUrl = new URL(url).origin + '/v1';
    try {
      const catalog = await fetchCatalog(definition, url, gateway.requestHeaders, fetchImpl);
      gateway.models = catalog.models.map(raw => normalizeModel(raw, definition)).filter(Boolean);
      gateway.catalogPageCount = catalog.pageCount;
      gateway.catalogTruncated = catalog.truncated;
      gateway.status = gateway.models.length ? (catalog.truncated ? 'available-partial' : 'available') : 'empty-catalog';
    } catch (error) {
      gateway.status = 'unavailable';
      gateway.error = String(error?.message || error).slice(0, 160);
    }
    // Never return API keys or raw request headers to callers or terminal views.
    delete gateway.requestHeaders;
    return gateway;
  })).then(gateways => gateways.filter(Boolean));
}

function modelWorkerRecords(gateways) {
  const workers = [];
  for (const gateway of gateways) {
    if (!['available', 'available-partial'].includes(gateway.status)) continue;
    for (const model of gateway.models) {
      if (!model.supportsTools || model.supportsRerank) continue;
      const local = gateway.costClass === 'local';
      const hintedRoles = model.preference?.roles || [];
      const hasCodeRole = hintedRoles.some(role => ['code', 'testing'].includes(role));
      const hasTextAgentRole = hintedRoles.some(role => ['planning', 'reasoning', 'routing', 'classification', 'tool-use'].includes(role));
      const capabilities = !model.preference
        ? ['code', 'planning', 'review', 'docs', 'frontend', 'solidity']
        : hasCodeRole
          ? ['code', 'frontend', 'solidity']
          : hasTextAgentRole ? ['planning', 'review', 'docs'] : [];
      if (!capabilities.length) continue;
      workers.push({
        id: `model:${gateway.id}:${model.id}`,
        label: `${gateway.label} · ${model.name}`,
        gatewayId: gateway.id,
        mode: 'api-worker',
        kind: 'api-model',
        status: 'ready',
        configured: true,
        orchestratable: true,
        hosted: !local,
        free: model.free,
        costClass: model.costClass,
        freeEligibility: model.freeEligibility,
        inferenceState: 'untested',
        endpointType: model.endpointType,
        privacyClass: local ? 'local' : gateway.id === 'kilo' ? 'remote_logging_disclosed' : 'remote_unknown',
        capabilities,
        toolCapabilities: ['list_files', 'read_file', 'write_file'],
        evidence: 'Live catalog reports function/tool calling support',
        baseUrl: gateway.baseUrl,
        modelId: model.id,
        modelName: model.name,
        modelPriority: model.priority,
        modelRole: model.role,
        contextLength: model.contextLength,
        apiPrivacy: gateway.privacy,
        apiEnvKey: gateway.apiEnvKey || null,
        optionalAuth: gateway.id === 'kilo' || local,
        accountIdEnvKey: gateway.id === 'cloudflare' ? 'CLOUDFLARE_ACCOUNT_ID' : null,
        cost: { input: model.inputPrice, output: model.outputPrice, unit: model.priceUnit || 'unknown' }
      });
    }
    if (gateway.id === 'openrouter' && gateway.apiEnvKey) {
      workers.push({
        id: 'model:openrouter:free-router',
        label: 'OpenRouter · free model router',
        gatewayId: 'openrouter',
        mode: 'api-worker',
        kind: 'api-model',
        status: 'ready',
        configured: true,
        orchestratable: true,
        hosted: true,
        free: true,
        costClass: 'free-tier',
        freeEligibility: 'provider-documented-free-route',
        inferenceState: 'untested',
        endpointType: 'chat',
        privacyClass: 'remote_logging_disclosed',
        capabilities: ['code', 'planning', 'review', 'docs', 'frontend', 'solidity'],
        toolCapabilities: ['list_files', 'read_file', 'write_file'],
        evidence: 'Official free router accepts tool-capable model selection; returned model identity is recorded per response',
        baseUrl: gateway.baseUrl,
        modelId: gateway.freeRoute,
        modelName: 'Free model router',
        modelPriority: '—',
        modelRole: 'general tool-using agent',
        contextLength: null,
        apiPrivacy: gateway.privacy,
        apiEnvKey: gateway.apiEnvKey,
        optionalAuth: false,
        cost: { input: 0, output: 0 }
      });
    }
  }
  return workers;
}

function publicModelRows(gateways) {
  const allModels = gateways.flatMap(gateway => gateway.models.map(model => ({ ...model, status: gateway.status })));
  return {
    gateways: gateways.map(({ id, label, status, configured, costClass, freeRoute, privacy, error, models }) => ({
      id, label, status, configured, costClass, freeRoute, privacy, error, modelCount: models?.length || 0
    })),
    preferences: MODEL_PREFERENCES.map(preference => {
      const matches = allModels.filter(model => model.preference?.name === preference.name);
      return { ...preference, available: matches.length > 0, providers: [...new Set(matches.map(model => model.gatewayLabel))], modelIds: matches.map(model => model.id) };
    }),
    otherToolModels: allModels.filter(model => model.supportsTools && !model.preference).map(model => ({
      name: model.name, id: model.id, gateway: model.gatewayLabel, contextLength: model.contextLength, free: model.free
    })),
    discoveredPreferences: allModels.filter(model => model.preference).map(model => ({
      name: model.name, id: model.id, preference: model.preference.name, priority: model.preference.priority,
      gateway: model.gatewayLabel, supportsTools: model.supportsTools, supportsVision: model.supportsVision,
      supportsRerank: model.supportsRerank, free: model.free, contextLength: model.contextLength
    }))
  };
}

module.exports = {
  CATALOG_PAGE_SIZE,
  GATEWAYS,
  MAX_CATALOG_PAGES,
  MAX_MODELS_PER_GATEWAY,
  MODEL_PREFERENCES,
  discoverGateways,
  extractModels,
  fetchCatalog,
  gatewayHeaders,
  gatewayUrl,
  hasToolSupport,
  matchPreference,
  modelWorkerRecords,
  normalizeModel,
  publicModelRows
};
