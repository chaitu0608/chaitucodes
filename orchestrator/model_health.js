'use strict';

const { GATEWAYS, gatewayHeaders, gatewayUrl } = require('./model_catalog');
const { safeText } = require('./model_registry');

const MAX_PROBE_REQUESTS = 5;
const SYNTHETIC_PROMPT = 'Reply with exactly: READY';
const STOP_STATUSES = new Set([402, 403, 429]);

function parseProbeBody(body) {
  const content = body?.choices?.[0]?.message?.content ?? body?.choices?.[0]?.text ?? '';
  const text = Array.isArray(content)
    ? content.map(part => typeof part?.text === 'string' ? part.text : '').join(' ')
    : String(content || '');
  const returnedModel = typeof body?.model === 'string' ? safeText(body.model, 180) : null;
  const usageSource = body?.usage || {};
  const usage = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens']) {
    const value = Number(usageSource[key]);
    if (Number.isFinite(value) && value >= 0) usage[key] = value;
  }
  const cost = Number(usageSource.cost ?? body?.cost);
  return {
    ready: text.trim() === 'READY',
    returnedModel,
    usage: Object.keys(usage).length ? usage : null,
    reportedCost: Number.isFinite(cost) && cost >= 0 ? cost : null
  };
}

function planModelProbes(snapshot, modelIds, { tier = 'free', maxRequests = 1, confirm = false, acceptRemotePrivacy = false, confidential = false, env = process.env } = {}) {
  if (!confirm) throw new Error('Model probes send a synthetic prompt to a provider. Re-run with --confirm after reviewing the exact model IDs and privacy/budget notice.');
  if (tier !== 'free') throw new Error('Only free-tier probes are implemented. Paid, account, trial, metered, and unknown access classes are blocked.');
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > MAX_PROBE_REQUESTS) throw new Error(`--max-requests must be an integer from 1 to ${MAX_PROBE_REQUESTS}.`);
  if (!Array.isArray(modelIds) || modelIds.length === 0) throw new Error('Specify exact provider:model_id values with --model.');
  const requested = [...new Set(modelIds.map(value => safeText(value, 260)))];
  if (requested.length > maxRequests) throw new Error('The exact model count exceeds --max-requests.');
  if (confidential) throw new Error('Confidential mode is local-only and blocks remote model probes.');
  const byId = new Map((snapshot?.records || []).map(record => [record.endpoint_id, record]));
  const selected = [];
  const skipped = [];
  for (const id of requested) {
    const record = byId.get(id);
    if (!record) { skipped.push({ endpoint_id: id, reason: 'not present in the latest registry snapshot' }); continue; }
    if (record.catalog_status !== 'listed') { skipped.push({ endpoint_id: id, reason: 'catalog entry is stale or partial' }); continue; }
    if (record.supported_endpoint_type !== 'chat') { skipped.push({ endpoint_id: id, reason: 'endpoint type is not verified as chat; no chat request was sent' }); continue; }
    if (record.access_tier !== 'free' || record.billing_eligibility !== 'provider_documented_free_variant') {
      skipped.push({ endpoint_id: id, reason: 'zero price/access class is not backed by a documented provider free variant' }); continue;
    }
    if (!['kilo', 'openrouter'].includes(record.provider)) { skipped.push({ endpoint_id: id, reason: 'provider has no documented free-variant probe policy' }); continue; }
    if (record.privacy_class !== 'local' && !acceptRemotePrivacy) {
      skipped.push({ endpoint_id: id, reason: 'remote provider data-handling terms need explicit --accept-remote-privacy acknowledgement' }); continue;
    }
    const definition = GATEWAYS.find(item => item.id === record.provider);
    if (!definition) { skipped.push({ endpoint_id: id, reason: 'no supported provider adapter is registered' }); continue; }
    const endpoint = gatewayUrl(definition, env);
    const configuredKey = (definition.envKeys || []).some(name => Boolean(env[name]));
    if (!endpoint || (!definition.optionalAuth && !configuredKey)) {
      skipped.push({ endpoint_id: id, reason: 'provider credentials or endpoint are not configured' }); continue;
    }
    selected.push({ record, definition });
  }
  return { requested_count: requested.length, selected, skipped };
}

async function runModelProbes({ snapshot, modelIds, registry, options = {}, env = process.env, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const plan = planModelProbes(snapshot, modelIds, { ...options, env });
  const providerFailures = new Set();
  const evidence = [];
  for (const item of plan.selected) {
    const record = item.record;
    const definition = item.definition;
    if (providerFailures.has(record.provider)) {
      plan.skipped.push({ endpoint_id: record.endpoint_id, reason: 'provider circuit is open after an earlier probe failure in this batch' });
      continue;
    }
    const started = Date.now();
    let state = 'error';
    let httpStatus = null;
    let returnedModel = null;
    let usage = null;
    let reportedCost = null;
    let compliant = false;
    let errorCode = null;
    try {
      const url = `${definition.baseUrl}/chat/completions`;
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { ...gatewayHeaders(definition, env), 'content-type': 'application/json' },
        body: JSON.stringify({
          model: record.model_id,
          messages: [
            { role: 'system', content: 'Follow the exact output instruction. Return no explanation.' },
            { role: 'user', content: SYNTHETIC_PROMPT }
          ],
          temperature: 0,
          max_tokens: 8,
          stream: false
        }),
        signal: AbortSignal.timeout(10000)
      });
      httpStatus = Number(response.status) || null;
      if (!response.ok) {
        errorCode = `http-${httpStatus || 'unknown'}`;
        state = httpStatus === 401 ? 'auth_failed' : httpStatus === 402 ? 'insufficient_balance' : httpStatus === 403 ? 'blocked' : httpStatus === 429 ? 'rate_limited' : httpStatus === 404 ? 'unsupported' : 'error';
        providerFailures.add(record.provider);
      } else {
        const parsed = parseProbeBody(await response.json());
        returnedModel = parsed.returnedModel;
        usage = parsed.usage;
        reportedCost = parsed.reportedCost;
        compliant = parsed.ready;
        state = compliant ? 'callable' : 'degraded';
        if (reportedCost !== null && reportedCost > 0) {
          state = 'blocked';
          errorCode = 'unexpected-nonzero-reported-cost';
          providerFailures.add(record.provider);
        }
      }
    } catch (error) {
      errorCode = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'request-error';
      state = errorCode === 'timeout' ? 'timeout' : 'error';
      providerFailures.add(record.provider);
    }
    const finishedAt = now().toISOString();
    const latency = Math.max(0, Date.now() - started);
    record.inference_state = state;
    record.last_checked_at = finishedAt;
    if (state === 'callable') record.last_success_at = finishedAt;
    record.latency_ms_p50 = latency;
    record.latency_ms_p95 = latency;
    record.last_probe = {
      kind: 'synthetic-chat-health',
      http_status: httpStatus,
      compliant,
      returned_model_id: returnedModel,
      usage,
      reported_cost_usd: reportedCost,
      cost_verified: reportedCost !== null,
      error_code: errorCode,
      latency_ms: latency,
      observed_at: finishedAt,
      prompt_persisted: false
    };
    evidence.push({ endpoint_id: record.endpoint_id, state, http_status: httpStatus, latency_ms: latency, compliant, returned_model_id: returnedModel, usage, reported_cost_usd: reportedCost, error_code: errorCode });
  }
  const updated = {
    ...snapshot,
    syncCompletedAt: now().toISOString(),
    inferenceCallsMade: evidence.length,
    probeSummary: { requested_count: plan.requested_count, attempted_count: evidence.length, stopped_on_provider_failure: providerFailures.size > 0 },
    records: (snapshot.records || []).map(record => plan.selected.find(item => item.record.endpoint_id === record.endpoint_id)?.record || record)
  };
  registry?.save(updated);
  return { snapshot: updated, summary: updated.probeSummary, evidence, skipped: plan.skipped };
}

module.exports = { MAX_PROBE_REQUESTS, parseProbeBody, planModelProbes, runModelProbes };
