'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { redactSensitive } = require('./redaction');
const { MODEL_PREFERENCES, discoverGateways } = require('./model_catalog');
const { providerCapabilitiesFor } = require('./task_contract');

const REGISTRY_SCHEMA_VERSION = 1;
const MAX_REGISTRY_RECORDS = 40000;
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const HEALTH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const TASK_PROFILE_ROLES = ['planning', 'reasoning', 'routing', 'classification', 'code', 'frontend', 'backend', 'solidity', 'testing', 'review', 'vision', 'rerank', 'embeddings', 'summarization'];

function safeText(value, limit = 512) {
  return redactSensitive(String(value ?? ''))
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function sourceUrl(gateway) {
  if (gateway.id === 'cloudflare') return 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/models/search';
  if (gateway.id === 'ollama') return 'local://ollama/api/tags';
  if (gateway.id === 'vllm') return 'local://vllm/v1/models';
  return safeText(gateway.modelsUrl || gateway.catalogUrl || '', 500) || null;
}

function preferenceFor(model) {
  if (!model.preference) return { name: null, priority: null, roles: [], match_confidence: 'none' };
  return {
    name: safeText(model.preference.name, 120),
    priority: ['P0', 'P1', 'P2'].includes(model.preference.priority) ? model.preference.priority : null,
    roles: (Array.isArray(model.preference.roles) ? model.preference.roles : []).map(role => safeText(role, 40)).slice(0, 12),
    match_confidence: model.preferenceMatchConfidence || 'family-or-name'
  };
}

function pricePerMillion(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (unit === 'usd-per-token') return value * 1_000_000;
  if (unit === 'usd-per-million-tokens') return value;
  return null;
}

function accessTier(gateway, model) {
  if (gateway.costClass === 'local') return 'local';
  if (['provider-documented-free-variant', 'provider-documented-free-route'].includes(model.freeEligibility)) return 'free';
  if (gateway.costClass === 'trial') return 'trial';
  if (gateway.costClass === 'metered') return 'metered';
  if (['account', 'paid-api', 'subscription'].includes(gateway.costClass)) return 'account';
  return 'unknown';
}

function taskProfiles(preference, model) {
  const intended = new Set(preference.roles || []);
  if (model.supportsTools) for (const role of ['code', 'review', 'planning']) intended.add(role);
  if (model.supportsVision) intended.add('vision');
  if (model.supportsRerank) intended.add('rerank');
  if (model.endpointType === 'embedding') intended.add('embeddings');
  return Object.fromEntries(TASK_PROFILE_ROLES.filter(role => intended.has(role)).map(role => [role, {
    score: null,
    sample_count: 0,
    status: 'untested',
    evidence_source: null,
    observed_at: null
  }]));
}

function priorHealth(prior, now = Date.now()) {
  if (!prior) return null;
  const state = ['healthy', 'callable', 'tool_verified', 'task_verified', 'degraded', 'rate_limited', 'auth_failed', 'insufficient_balance', 'unsupported', 'timeout', 'error', 'untested', 'stale', 'blocked'].includes(prior.inference_state)
    ? prior.inference_state : 'untested';
  if (state === 'healthy' && prior.last_success_at) {
    const age = now - Date.parse(prior.last_success_at);
    if (!Number.isFinite(age) || age > HEALTH_TTL_MS) return { ...prior, inference_state: 'stale' };
  }
  return prior;
}

function normalizeTaskProfiles(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const output = {};
  for (const [role, profile] of Object.entries(value).slice(0, TASK_PROFILE_ROLES.length)) {
    if (!TASK_PROFILE_ROLES.includes(role) || !profile || typeof profile !== 'object') continue;
    output[role] = {
      score: Number.isFinite(profile.score) ? Math.max(0, Math.min(1, profile.score)) : null,
      sample_count: Number.isInteger(profile.sample_count) ? Math.max(0, Math.min(1000, profile.sample_count)) : 0,
      status: ['untested', 'tested', 'task_verified', 'tool_verified', 'stale', 'blocked'].includes(profile.status) ? profile.status : 'untested',
      evidence_source: safeText(profile.evidence_source, 160) || null,
      observed_at: safeText(profile.observed_at, 40) || null
    };
  }
  return output;
}

function normalizeRecord(gateway, model, observedAt, prior) {
  const preference = preferenceFor(model);
  const old = priorHealth(prior);
  const modalities = Array.isArray(model.modalities) && model.modalities.length
    ? model.modalities.map(item => safeText(item, 40)).filter(Boolean).slice(0, 12) : ['unknown'];
  const advertisedCapabilities = [];
  if (model.supportsTools) advertisedCapabilities.push('tool_calling');
  if (model.supportsVision) advertisedCapabilities.push('vision');
  if (model.supportsRerank) advertisedCapabilities.push('rerank');
  if (model.endpointType === 'embedding') advertisedCapabilities.push('embeddings');
  const priceUnit = model.priceUnit || 'unknown';
  const inputPerMillion = pricePerMillion(model.inputPrice, priceUnit);
  const outputPerMillion = pricePerMillion(model.outputPrice, priceUnit);
  const local = gateway.costClass === 'local';
  const explicitFree = model.freeEligibility === 'provider-documented-free-variant';
  const documentedFreeRoute = model.freeEligibility === 'provider-documented-free-route';
  const notes = [];
  if (!model.supportsTools) notes.push('Tool calling is not advertised or confirmed for this catalog record.');
  if (model.free && !explicitFree) notes.push('Catalog price/label does not prove free billing eligibility.');
  if (gateway.catalogTruncated) notes.push('Provider catalog pagination reached the safety cap; inventory is partial.');
  if (model.description) notes.push(safeText(model.description, 512));
  return {
    endpoint_id: `${safeText(gateway.id, 80)}:${safeText(model.id, 180)}`,
    provider: safeText(gateway.id, 80),
    model_id: safeText(model.id, 180),
    display_name: safeText(model.name, 160),
    source_url: sourceUrl(gateway),
    catalog_observed_at: observedAt,
    catalog_status: gateway.status === 'available-partial' ? 'listed_partial' : 'listed',
    catalog_price: {
      input_per_million: inputPerMillion,
      output_per_million: outputPerMillion,
      currency: 'USD',
      source_unit: safeText(priceUnit, 40),
      verified: false
    },
    access_tier: accessTier(gateway, model),
    billing_eligibility: explicitFree ? 'provider_documented_free_variant' : documentedFreeRoute ? 'provider_documented_free_route' : local ? 'local_compute_cost_user_managed' : 'unknown',
    context_tokens: Number.isSafeInteger(model.contextLength) && model.contextLength > 0 ? model.contextLength : null,
    modalities,
    advertised_capabilities: advertisedCapabilities,
    observed_capabilities: old?.observed_capabilities || [],
    supported_endpoint_type: ['chat', 'responses', 'embedding', 'rerank', 'audio', 'image', 'other', 'unknown'].includes(model.endpointType) ? model.endpointType : 'unknown',
    credential_state: local ? 'not_required' : gateway.apiEnvKey ? 'configured' : gateway.optionalAuth ? 'not_required' : gateway.configured ? 'unknown' : 'missing',
    inference_state: old?.inference_state || 'untested',
    last_success_at: old?.last_success_at || null,
    last_checked_at: old?.last_checked_at || null,
    last_execution: old?.last_execution && typeof old.last_execution === 'object' ? {
      outcome: ['worker_succeeded', 'task_verified', 'worker_failed'].includes(old.last_execution.outcome) ? old.last_execution.outcome : 'worker_failed',
      capability: safeText(old.last_execution.capability, 40) || null,
      tool_calls: Number.isInteger(old.last_execution.tool_calls) ? Math.max(0, old.last_execution.tool_calls) : 0,
      latency_ms: Number.isFinite(old.last_execution.latency_ms) ? Math.max(0, old.last_execution.latency_ms) : null,
      observed_at: safeText(old.last_execution.observed_at, 40) || null,
      prompt_persisted: false
    } : null,
    last_probe: old?.last_probe && typeof old.last_probe === 'object' ? {
      kind: safeText(old.last_probe.kind, 80), http_status: Number.isInteger(old.last_probe.http_status) ? old.last_probe.http_status : null,
      compliant: old.last_probe.compliant === true, returned_model_id: safeText(old.last_probe.returned_model_id, 180) || null,
      usage: old.last_probe.usage && typeof old.last_probe.usage === 'object' ? old.last_probe.usage : null,
      reported_cost_usd: Number.isFinite(old.last_probe.reported_cost_usd) ? old.last_probe.reported_cost_usd : null,
      cost_verified: old.last_probe.cost_verified === true, error_code: safeText(old.last_probe.error_code, 80) || null,
      latency_ms: Number.isFinite(old.last_probe.latency_ms) ? old.last_probe.latency_ms : null,
      observed_at: safeText(old.last_probe.observed_at, 40) || null, prompt_persisted: false
    } : null,
    latency_ms_p50: Number.isFinite(old?.latency_ms_p50) ? old.latency_ms_p50 : null,
    latency_ms_p95: Number.isFinite(old?.latency_ms_p95) ? old.latency_ms_p95 : null,
    latency_sample_count: Number.isInteger(old?.latency_sample_count) ? Math.max(0, old.latency_sample_count) : 0,
    privacy_class: local ? 'local' : gateway.id === 'kilo' ? 'remote_logging_disclosed' : 'remote_unknown',
    quota_metadata: old?.quota_metadata && typeof old.quota_metadata === 'object' ? {
      source: safeText(old.quota_metadata.source || 'unknown', 80),
      observed_at: safeText(old.quota_metadata.observed_at, 40) || null,
      requests_per_minute: Number.isFinite(old.quota_metadata.requests_per_minute) ? old.quota_metadata.requests_per_minute : null,
      tokens_per_minute: Number.isFinite(old.quota_metadata.tokens_per_minute) ? old.quota_metadata.tokens_per_minute : null,
      remaining_requests: Number.isFinite(old.quota_metadata.remaining_requests) ? Math.max(0, old.quota_metadata.remaining_requests) : null,
      remaining_tokens: Number.isFinite(old.quota_metadata.remaining_tokens) ? Math.max(0, old.quota_metadata.remaining_tokens) : null,
      status: ['available', 'exhausted', 'unknown', 'rate_limited'].includes(old.quota_metadata.status) ? old.quota_metadata.status : 'unknown',
      reset_at: safeText(old.quota_metadata.reset_at, 40) || null
    } : { source: 'unknown', observed_at: null, remaining_requests: null, remaining_tokens: null, status: 'unknown', reset_at: null },
    aliases: Array.isArray(model.aliases) ? model.aliases.map(alias => safeText(alias, 180)).filter(Boolean).slice(0, 32) : [],
    preference,
    task_profiles: normalizeTaskProfiles(old?.task_profiles) || taskProfiles(preference, model),
    free_variant_evidence: explicitFree ? 'provider model ID/metadata explicitly identifies a free variant; this is not inference evidence' : null,
    free_route_evidence: documentedFreeRoute ? 'provider gateway exposes this named free route; each response still needs cost/access verification' : null,
    tool_support_evidence: safeText(model.toolSupportEvidence || 'unknown', 80),
    gateway_status: safeText(gateway.status, 40),
    notes: notes.map(note => safeText(note, 512)).filter(Boolean).slice(0, 8)
  };
}

function normalizeProvider(gateway, observedAt) {
  const local = gateway.costClass === 'local';
  return {
    id: safeText(gateway.id, 80),
    label: safeText(gateway.label, 120),
    status: safeText(gateway.status, 40),
    configured: gateway.configured === true,
    credential_state: local ? 'not_required' : gateway.apiEnvKey ? 'configured' : gateway.optionalAuth ? 'not_required' : gateway.configured ? 'unknown' : 'missing',
    cost_class: ['local', 'free-tier', 'account', 'paid-api', 'metered', 'trial', 'subscription'].includes(gateway.costClass) ? gateway.costClass : 'unknown',
    privacy_class: local ? 'local' : gateway.id === 'kilo' ? 'remote_logging_disclosed' : 'remote_unknown',
    observed_at: ['available', 'available-partial', 'empty-catalog'].includes(gateway.status) ? observedAt : null,
    model_count: Array.isArray(gateway.models) ? gateway.models.length : 0,
    page_count: Number.isInteger(gateway.catalogPageCount) ? gateway.catalogPageCount : 0,
    truncated: gateway.catalogTruncated === true,
    error: gateway.error ? safeText(gateway.error, 160) : null
  };
}

function compareSnapshots(previous, currentProviders, currentRecords) {
  if (!previous || !Array.isArray(previous.records)) return { new_endpoint_ids: [], withdrawn_endpoint_ids: [], comparison: 'no_previous_snapshot' };
  const currentIds = new Set(currentRecords.filter(record => ['listed', 'listed_partial'].includes(record.catalog_status)).map(record => record.endpoint_id));
  const previousIds = new Set(previous.records.filter(record => ['listed', 'listed_partial'].includes(record.catalog_status)).map(record => record.endpoint_id));
  const successfulProviders = new Set(currentProviders.filter(provider => ['available', 'available-partial', 'empty-catalog'].includes(provider.status)).map(provider => provider.id));
  return {
    new_endpoint_ids: [...currentIds].filter(id => !previousIds.has(id)).sort(),
    withdrawn_endpoint_ids: previous.records.filter(record => ['listed', 'listed_partial'].includes(record.catalog_status) && successfulProviders.has(record.provider) && !currentIds.has(record.endpoint_id)).map(record => record.endpoint_id).sort(),
    comparison: 'compared_by_provider_and_model_id'
  };
}

class ModelRegistry {
  constructor({ stateDir = path.join(os.homedir(), '.chaitucodes', 'state'), confidential = false } = {}) {
    this.rootDir = path.join(path.resolve(stateDir), 'model-registry');
    this.mode = confidential ? 'local-only' : 'all';
    this.directory = path.join(this.rootDir, this.mode);
    this.latestFile = path.join(this.directory, 'latest.json');
    this.previousFile = path.join(this.directory, 'previous.json');
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.rootDir, 0o700); } catch {}
    try { fs.chmodSync(this.directory, 0o700); } catch {}
  }

  load(file = this.latestFile) {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) throw new Error('Registry snapshot exceeds the safe read limit.');
      const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (snapshot.schemaVersion !== REGISTRY_SCHEMA_VERSION || !Array.isArray(snapshot.records) || snapshot.records.length > MAX_REGISTRY_RECORDS) {
        throw new Error('Registry snapshot version or record count is invalid.');
      }
      return snapshot;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  save(snapshot) {
    if (!snapshot || snapshot.schemaVersion !== REGISTRY_SCHEMA_VERSION || !Array.isArray(snapshot.records) || snapshot.records.length > MAX_REGISTRY_RECORDS) throw new Error('Registry snapshot version or record count is invalid.');
    const payload = JSON.stringify(snapshot, null, 2) + '\n';
    if (Buffer.byteLength(payload) > MAX_SNAPSHOT_BYTES) throw new Error('Registry snapshot is larger than the safe storage limit.');
    const temporary = `${this.latestFile}.tmp-${process.pid}-${randomUUID()}`;
    let fd;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      const previous = this.load();
      if (previous) {
        const previousTemp = this.previousFile + '.tmp-' + process.pid + '-' + randomUUID();
        try {
          const previousFd = fs.openSync(previousTemp, 'wx', 0o600);
          try { fs.writeFileSync(previousFd, JSON.stringify(previous, null, 2) + '\n', 'utf8'); fs.fsyncSync(previousFd); } finally { fs.closeSync(previousFd); }
          fs.renameSync(previousTemp, this.previousFile);
          try { fs.chmodSync(this.previousFile, 0o600); } catch {}
        } catch (error) { try { fs.unlinkSync(previousTemp); } catch {} throw error; }
      }
      fs.renameSync(temporary, this.latestFile);
      try {
        const dirFd = fs.openSync(this.directory, 'r');
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
      } catch {}
    } catch (error) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
    try { fs.chmodSync(this.latestFile, 0o600); } catch {}
    return snapshot;
  }

  syncFromGateways(gateways, { observedAt = new Date().toISOString(), confidential = this.mode === 'local-only', selectedProviderIds = null } = {}) {
    const previous = this.load();
    const previousById = new Map((previous?.records || []).map(record => [record.endpoint_id, record]));
    const providerRecords = gateways
      .filter(gateway => !confidential || gateway.costClass === 'local')
      .map(gateway => normalizeProvider(gateway, observedAt));
    const currentRecords = [];
    const selectedIds = selectedProviderIds?.length ? new Set(selectedProviderIds) : null;
    const selectedGatewayIds = new Set(gateways.map(gateway => gateway.id));
    for (const gateway of gateways) {
      if (confidential && gateway.costClass !== 'local') continue;
      const available = ['available', 'available-partial', 'empty-catalog'].includes(gateway.status);
      if (available) {
        for (const model of gateway.models || []) {
          const record = normalizeRecord(gateway, model, observedAt, previousById.get(`${gateway.id}:${model.id}`));
          currentRecords.push(record);
        }
      } else if (['unavailable', 'unconfigured'].includes(gateway.status)) {
        for (const old of previous?.records || []) {
          if (old.provider !== gateway.id) continue;
          currentRecords.push({ ...old, catalog_status: 'stale', gateway_status: gateway.status, notes: [...(old.notes || []).slice(0, 6), gateway.status === 'unavailable' ? 'Latest catalog request failed; previous metadata retained and marked stale.' : 'Provider is not configured in this environment; previous metadata retained as stale.'] });
        }
      }
    }
    for (const gateway of gateways) {
      if (confidential || !gateway.freeRoute || gateway.id !== 'openrouter' || !gateway.apiEnvKey || !['available', 'available-partial'].includes(gateway.status)) continue;
      const routeId = gateway.freeRoute;
      const route = normalizeRecord(gateway, {
        id: routeId, name: 'Free model router', supportsTools: true, supportsVision: false, supportsRerank: false,
        endpointType: 'chat', modalities: ['text'], toolSupportEvidence: 'provider-contract',
        free: true, freeEligibility: 'provider-documented-free-route', inputPrice: 0, outputPrice: 0,
        priceUnit: 'usd-per-million-tokens', preference: null, aliases: []
      }, observedAt, previousById.get(`${gateway.id}:${routeId}`));
      route.access_tier = 'free';
      route.free_variant_evidence = null;
      currentRecords.push(route);
    }
    const successfullyQueried = new Set(providerRecords.filter(provider => ['available', 'available-partial', 'empty-catalog'].includes(provider.status)).map(provider => provider.id));
    const liveEndpointIds = new Set(currentRecords.filter(record => ['listed', 'listed_partial'].includes(record.catalog_status)).map(record => record.endpoint_id));
    for (const old of previous?.records || []) {
      if (!successfullyQueried.has(old.provider) || !['listed', 'listed_partial'].includes(old.catalog_status) || liveEndpointIds.has(old.endpoint_id)) continue;
      currentRecords.push({ ...old, catalog_status: 'withdrawn', gateway_status: 'available', notes: [...(old.notes || []).slice(0, 6), 'Provider catalog responded successfully but no longer lists this endpoint.'] });
    }
    if (selectedIds) {
      for (const old of previous?.records || []) {
        if (!selectedIds.has(old.provider) && !currentRecords.some(record => record.endpoint_id === old.endpoint_id)) currentRecords.push(old);
      }
    } else {
      for (const old of previous?.records || []) {
        if (!selectedGatewayIds.has(old.provider) && !currentRecords.some(record => record.endpoint_id === old.endpoint_id)) currentRecords.push({ ...old, catalog_status: 'stale', gateway_status: 'not-selected', notes: [...(old.notes || []).slice(0, 6), 'Provider was omitted from this registry sync; prior record retained as stale.'] });
      }
    }
    if (currentRecords.length > MAX_REGISTRY_RECORDS) throw new Error('Registry record safety cap exceeded.');
    const comparison = compareSnapshots(previous, providerRecords, currentRecords);
    const staleEndpointIds = new Set(currentRecords.filter(record => record.catalog_status === 'stale').map(record => record.endpoint_id));
    const snapshot = {
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      registryVersion: '1.0.0',
      snapshotId: randomUUID(),
      mode: confidential ? 'local-only' : 'all-configured-catalogs',
      syncStartedAt: observedAt,
      syncCompletedAt: new Date().toISOString(),
      inferenceCallsMade: 0,
      providers: providerRecords,
      records: currentRecords.slice(0, MAX_REGISTRY_RECORDS),
      staleEndpointCount: staleEndpointIds.size,
      comparison
    };
    return this.save(snapshot);
  }

  async sync({ env = process.env, fetchImpl = globalThis.fetch, confidential = this.mode === 'local-only', providerIds = null } = {}) {
    const gateways = await discoverGateways({ env, fetchImpl, includeUnconfigured: true, localOnly: confidential, providerIds });
    return this.syncFromGateways(gateways, { confidential, selectedProviderIds: providerIds });
  }

  async recordExecutionEvidence({ provider, modelId, capability, success, verified = false, latencyMs, toolCalls = 0, errorState = 'error', observedAt = new Date().toISOString() } = {}) {
    const lockPath = this.latestFile + '.execution-lock';
    let locked = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        fs.mkdirSync(lockPath, { mode: 0o700 });
        locked = true;
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 120000) fs.rmSync(lockPath, { recursive: true, force: true });
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    if (!locked) return { recorded: false, reason: 'another registry update held the lock too long' };
    try {
      const snapshot = this.load();
      if (!snapshot) return { recorded: false, reason: 'model registry has no catalog snapshot' };
      const endpointId = `${safeText(provider, 80)}:${safeText(modelId, 180)}`;
      const record = snapshot.records.find(item => item.endpoint_id === endpointId && ['listed', 'listed_partial'].includes(item.catalog_status));
      if (!record) return { recorded: false, reason: 'exact provider/model is not listed in the saved registry' };
      const elapsed = Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : null;
      const successful = success === true;
      const taskVerified = successful && verified === true;
      const normalizedCapability = safeText(capability, 40);
      const profileRole = providerCapabilitiesFor(normalizedCapability).find(role => record.task_profiles?.[role]) || normalizedCapability;
      const prior = record.task_profiles?.[profileRole] || { score: null, sample_count: 0, status: 'untested', evidence_source: null, observed_at: null };
      const sampleCount = Math.min(1000, Math.max(0, prior.sample_count || 0));
      const priorScore = Number.isFinite(prior.score) && sampleCount > 0 ? prior.score : 0;
      const nextCount = Math.min(1000, sampleCount + 1);
      if (taskVerified) record.task_profiles = { ...(record.task_profiles || {}), [profileRole]: {
        score: Number((((priorScore * sampleCount) + 1) / (sampleCount + 1)).toFixed(4)),
        sample_count: nextCount,
        status: 'task_verified',
        evidence_source: 'controlled-task-verification',
        observed_at: safeText(observedAt, 40)
      } };
      record.last_checked_at = safeText(observedAt, 40);
      record.last_execution = {
        outcome: successful ? taskVerified ? 'task_verified' : 'worker_succeeded' : 'worker_failed',
        capability: normalizedCapability,
        tool_calls: Number.isFinite(toolCalls) ? Math.max(0, Math.min(1000, Math.floor(toolCalls))) : 0,
        latency_ms: elapsed,
        observed_at: record.last_checked_at,
        prompt_persisted: false
      };
      if (successful) {
        record.last_success_at = record.last_checked_at;
        record.inference_state = taskVerified ? 'task_verified' : Number.isFinite(toolCalls) && toolCalls > 0 ? 'tool_verified' : 'callable';
        if (Number.isFinite(toolCalls) && toolCalls > 0) record.observed_capabilities = [...new Set([...(record.observed_capabilities || []), 'tool_calling'])].slice(0, 16);
      } else {
        const allowedFailures = new Set(['auth_failed', 'insufficient_balance', 'rate_limited', 'timeout', 'unsupported', 'blocked', 'error']);
        record.inference_state = allowedFailures.has(errorState) ? errorState : 'error';
      }
      if (elapsed !== null) {
        const oldCount = Math.max(0, Number.isFinite(record.latency_sample_count) ? record.latency_sample_count : 0);
        const oldP50 = Number.isFinite(record.latency_ms_p50) ? record.latency_ms_p50 : elapsed;
        record.latency_ms_p50 = Math.round((oldP50 * oldCount + elapsed) / Math.max(1, oldCount + 1));
        record.latency_ms_p95 = Math.max(Number.isFinite(record.latency_ms_p95) ? record.latency_ms_p95 : 0, elapsed);
        record.latency_sample_count = Math.min(1000, oldCount + 1);
      }
      snapshot.syncCompletedAt = new Date().toISOString();
      snapshot.executionEvidenceUpdatedAt = snapshot.syncCompletedAt;
      this.save(snapshot);
      return { recorded: true, endpoint_id: endpointId, inference_state: record.inference_state, task_profile: record.task_profiles[profileRole] };
    } finally {
      if (locked) { try { fs.rmdirSync(lockPath); } catch {} }
    }
  }
}

function evaluateFreshness(snapshot, now = Date.now()) {
  if (!snapshot || !Array.isArray(snapshot.records)) return snapshot;
  return {
    ...snapshot,
    records: snapshot.records.map(record => {
      const next = { ...record, notes: [...(record.notes || [])] };
      const catalogAge = now - Date.parse(record.catalog_observed_at || '');
      if (['listed', 'listed_partial'].includes(record.catalog_status) && (!Number.isFinite(catalogAge) || catalogAge > CATALOG_TTL_MS)) {
        next.catalog_status = 'stale';
        next.notes = [...next.notes.slice(0, 7), 'Cached catalog entry is older than its 24-hour freshness window; refresh before routing.'];
      }
      const checkedAt = record.last_checked_at || record.last_success_at;
      const healthAge = now - Date.parse(checkedAt || '');
      if (record.inference_state !== 'untested' && record.inference_state !== 'stale' && (!Number.isFinite(healthAge) || healthAge > HEALTH_TTL_MS)) {
        next.inference_state = 'stale';
      }
      return next;
    })
  };
}

function listRecords(snapshot, { provider = null, search = '', filter = null, offset = 0, limit = 50 } = {}) {
  const normalizedSearch = safeText(search, 180).toLowerCase();
  const normalizedFilter = safeText(filter, 40).toLowerCase();
  const rows = (snapshot?.records || []).filter(record => {
    if (provider && record.provider !== provider) return false;
    if (normalizedSearch && ![record.provider, record.model_id, record.display_name, ...(record.aliases || [])].join(' ').toLowerCase().includes(normalizedSearch)) return false;
    if (!normalizedFilter) return true;
    if (['free', 'trial', 'account', 'metered', 'local', 'unknown'].includes(normalizedFilter)) return record.access_tier === normalizedFilter;
    if (normalizedFilter === 'configured') return ['configured', 'verified'].includes(record.credential_state);
    if (normalizedFilter === 'tool_verified') return record.inference_state === 'tool_verified';
    if (normalizedFilter === 'task_verified') return record.inference_state === 'task_verified';
    if (normalizedFilter === 'vision') return record.modalities.some(value => /image|video/i.test(value)) || record.advertised_capabilities.includes('vision');
    if (normalizedFilter === 'coding') return ['code', 'frontend', 'backend', 'solidity', 'testing'].some(role => record.preference.roles.includes(role)) || record.advertised_capabilities.includes('tool_calling');
    if (normalizedFilter === 'reasoning') return ['reasoning', 'planning', 'routing'].some(role => record.preference.roles.includes(role));
    if (normalizedFilter === 'text_only') return record.modalities.length === 1 && record.modalities[0] === 'text';
    if (normalizedFilter === 'inactive') return ['withdrawn', 'stale', 'unavailable'].includes(record.catalog_status);
    return false;
  });
  const start = Math.max(0, Number.isInteger(offset) ? offset : 0);
  const count = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 50));
  return { total: rows.length, offset: start, limit: count, records: rows.slice(start, start + count) };
}

function summarizeSnapshot(snapshot) {
  const providers = (snapshot?.providers || []).map(provider => ({ ...provider }));
  const accessTiers = {};
  const endpointTypes = {};
  const priorities = { P0: 0, P1: 0, P2: 0, unmatched: 0 };
  const inferenceStates = {};
  for (const record of snapshot?.records || []) {
    accessTiers[record.access_tier] = (accessTiers[record.access_tier] || 0) + 1;
    endpointTypes[record.supported_endpoint_type] = (endpointTypes[record.supported_endpoint_type] || 0) + 1;
    inferenceStates[record.inference_state] = (inferenceStates[record.inference_state] || 0) + 1;
    priorities[record.preference.priority || 'unmatched'] += 1;
  }
  return {
    snapshot_id: snapshot?.snapshotId || null,
    observed_at: snapshot?.syncCompletedAt || null,
    mode: snapshot?.mode || 'no-snapshot',
    total_records: snapshot?.records?.length || 0,
    providers,
    access_tiers: accessTiers,
    endpoint_types: endpointTypes,
    preference_priorities: priorities,
    inference_states: inferenceStates,
    newly_discovered: snapshot?.comparison?.new_endpoint_ids?.length || 0,
    withdrawn: snapshot?.comparison?.withdrawn_endpoint_ids?.length || 0,
    stale: snapshot?.staleEndpointCount || 0
  };
}

function buildTaskProfileReport(snapshot) {
  return {
    schemaVersion: 1,
    observedAt: snapshot?.syncCompletedAt || null,
    sourceSnapshotId: snapshot?.snapshotId || null,
    profileEvidence: 'Catalog metadata only; task quality remains untested until a bounded, authorized capability evaluation.',
    profiles: (snapshot?.records || []).map(record => ({
      endpoint_id: record.endpoint_id,
      provider: record.provider,
      model_id: record.model_id,
      preference: record.preference,
      profiles: Object.fromEntries(TASK_PROFILE_ROLES.map(role => [role, record.task_profiles?.[role] || {
        score: null, sample_count: 0, status: 'untested', evidence_source: null, observed_at: null
      }]))
    }))
  };
}

module.exports = {
  CATALOG_TTL_MS,
  HEALTH_TTL_MS,
  MAX_REGISTRY_RECORDS,
  ModelRegistry,
  REGISTRY_SCHEMA_VERSION,
  TASK_PROFILE_ROLES,
  buildTaskProfileReport,
  evaluateFreshness,
  listRecords,
  normalizeProvider,
  normalizeRecord,
  safeText,
  summarizeSnapshot
};
