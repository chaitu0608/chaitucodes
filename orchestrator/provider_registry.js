'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CAPABILITY_EQUIVALENTS, providerCapabilitiesFor } = require('./task_contract');
const { withoutGatewayCredentials } = require('./gateway_env');

const PROVIDERS = [
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    mode: 'headless',
    costClass: 'account',
    hosted: true,
    privacyClass: 'remote_unknown',
    orchestratable: true,
    capabilities: ['code', 'planning', 'solidity', 'frontend', 'testing', 'review', 'docs'],
    evidence: 'codex exec --json'
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    mode: 'headless',
    costClass: 'account',
    hosted: true,
    privacyClass: 'remote_unknown',
    orchestratable: true,
    capabilities: ['code', 'planning', 'solidity', 'frontend', 'testing', 'review', 'docs', 'mcp'],
    evidence: 'opencode run --format json'
  },
  {
    id: 'agy',
    label: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    mode: 'headless',
    costClass: 'account',
    hosted: true,
    privacyClass: 'remote_unknown',
    orchestratable: true,
    capabilities: ['code', 'planning', 'solidity', 'frontend', 'testing', 'review', 'docs', 'mcp'],
    evidence: 'agy --print --output-format stream-json'
  },
  {
    id: 'cursor',
    label: 'Cursor',
    command: 'cursor',
    versionArgs: ['--version'],
    mode: 'interactive',
    costClass: 'account',
    orchestratable: false,
    capabilities: ['frontend', 'solidity', 'review'],
    evidence: 'Direct IDE launch only; no verified headless worker adapter'
  },
  {
    id: 'clinqy',
    label: 'Clinqy',
    command: 'clinqy',
    versionArgs: ['--help'],
    mode: 'utility',
    costClass: 'account',
    orchestratable: false,
    capabilities: ['browser-context'],
    evidence: 'clinqy page read; read-only active-browser inspection'
  },
  {
    id: 'ollama',
    label: 'Ollama Local',
    command: 'ollama',
    mode: 'local-api',
    costClass: 'local',
    orchestratable: false,
    capabilities: ['planning', 'solidity', 'frontend', 'testing', 'review', 'docs'],
    free: true,
    endpoint: 'http://127.0.0.1:11434',
    evidence: 'Local Ollama API; planner only; no model downloads are performed'
  },
  {
    id: 'openrouter-free',
    label: 'OpenRouter Free Models',
    mode: 'api',
    costClass: 'free-tier',
    envKey: 'OPENROUTER_API_KEY',
    orchestratable: false,
    capabilities: ['planning'],
    free: true,
    evidence: 'Free routing is rate-limited and model availability changes'
  }
];

function findExecutable(command, env = process.env) {
  const suffixes = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const folder of (env.PATH || '').split(path.delimiter)) {
    if (!folder) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(folder, command + suffix);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  return null;
}

function authProbe(definition, executable, env, spawnSyncImpl = spawnSync) {
  if (definition.id === 'agy') {
    return { authStatus: 'unknown', authEvidence: 'No documented non-inference authentication status command.' };
  }
  const args = definition.id === 'codex'
    ? ['login', 'status']
    : ['auth', 'list', '--format', 'json'];
  let result;
  try {
    result = spawnSyncImpl(executable, args, { encoding: 'utf8', timeout: 2500, env });
  } catch {
    return { authStatus: 'unknown', authEvidence: 'Authentication probe failed.' };
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').trim();
  const normalized = output.toLowerCase();
  const denied = /not logged in|not authenticated|unauthenticated|no (?:saved )?(?:credentials|accounts|providers)|no active account/.test(normalized);
  if (denied) return { authStatus: 'unauthenticated', authEvidence: 'CLI reports no active authentication.' };

  if (definition.id === 'codex') {
    if (result.error || result.status !== 0) return { authStatus: 'unknown', authEvidence: 'Codex login status could not be verified.' };
    if (/logged in|authenticated|signed in/.test(normalized)) {
      const apiKey = /logged in using api key|authenticated with api key|api key authentication/.test(normalized);
      return {
        authStatus: 'authenticated',
        authEvidence: apiKey ? 'Codex reports API-key authentication; billing may be metered.' : 'Codex reports an active account login.',
        credentialKind: apiKey ? 'api-key' : 'account'
      };
    }
    return { authStatus: 'unknown', authEvidence: 'Codex login status returned an unrecognized response.' };
  }

  if (result.error || result.status !== 0) return { authStatus: 'unknown', authEvidence: 'OpenCode auth list could not be verified.' };
  let structured = false;
  try {
    const parsed = JSON.parse(output);
    if ((Array.isArray(parsed) && parsed.length === 0) ||
      (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length === 0)) {
      return { authStatus: 'unauthenticated', authEvidence: 'OpenCode reports no configured provider connections.' };
    }
    const providerPattern = /openai|anthropic|google|openrouter|mistral|groq|bedrock|copilot|xai|deepseek|together|fireworks/i;
    const authPattern = /oauth|api.?key|environment|credential|account|connected/i;
    structured = providerPattern.test(JSON.stringify(parsed)) && authPattern.test(JSON.stringify(parsed));
  } catch {}
  const textEvidence = /openai|anthropic|google|openrouter|mistral|groq|bedrock|copilot|xai|deepseek|together|fireworks/i.test(normalized) &&
    /oauth|api.?key|environment|credential|account|connected/i.test(normalized);
  if (structured || textEvidence) return { authStatus: 'authenticated', authEvidence: 'OpenCode reports a configured provider connection.' };
  return { authStatus: 'unknown', authEvidence: 'OpenCode returned no verifiable provider connection.' };
}

function probeCli(definition, env, spawnSyncImpl = spawnSync) {
  env = withoutGatewayCredentials(env);
  const executable = findExecutable(definition.command, env);
  if (!executable) {
    return { ...definition, status: 'offline', configured: false, executable: null, version: null, authStatus: 'unavailable' };
  }
  if (definition.mode === 'interactive') {
    const version = spawnSyncImpl(executable, definition.versionArgs, {
      encoding: 'utf8',
      timeout: 2000,
      env
    });
    const output = (version.stdout || version.stderr || '').trim().split('\n')[0];
    return {
      ...definition,
      status: 'interactive-only',
      configured: true,
      executable,
      version: output || 'installed',
      authStatus: 'not-checked'
    };
  }
  const result = spawnSyncImpl(executable, definition.versionArgs || [], {
    encoding: 'utf8',
    timeout: 2000,
    env
  });
  const output = result.error || result.status !== 0
    ? 'Version probe failed'
    : (result.stdout || result.stderr || '').trim().split('\n')[0];
  const versionAvailable = !result.error && result.status === 0;
  const auth = ['codex', 'opencode', 'agy'].includes(definition.id)
    ? authProbe(definition, executable, env, spawnSyncImpl)
    : { authStatus: 'not-checked' };
  const apiKeyLogin = definition.id === 'codex' && auth.credentialKind === 'api-key';
  const authenticated = auth.authStatus === 'authenticated';
  return {
    ...definition,
    ...(apiKeyLogin ? { costClass: 'paid-api', hosted: true } : {}),
    toolCapabilities: definition.orchestratable ? ['list_files', 'read_file', 'write_file', 'local_test_runner'] : (definition.toolCapabilities || []),
    status: !versionAvailable ? 'installed-unverified' : authenticated ? 'ready' : 'installed-unverified',
    configured: true,
    executable,
    version: output || 'installed',
    ...auth
  };
}

function probeDaemon(home = require('node:os').homedir()) {
  const configPath = path.join(home, '.grokbot', 'local-exec-daemon.json');
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const pid = Number(config.pid);
    if (!Number.isInteger(pid) || pid <= 0) {
      return { status: 'installed-unverified', configured: true, version: 'PID not recorded' };
    }
    try {
      process.kill(pid, 0);
      return { status: 'ready', configured: true, version: 'PID ' + pid };
    } catch {
      return { status: 'offline', configured: true, version: 'Daemon stopped' };
    }
  } catch {
    return { status: 'offline', configured: false, version: 'Not configured' };
  }
}

function probeApi(definition, env) {
  const configured = Boolean(env[definition.envKey]);
  return {
    ...definition,
    status: configured ? 'configured-unverified' : 'unconfigured',
    configured,
    version: configured ? 'Credential detected (value hidden)' : 'Set ' + definition.envKey,
    executable: null
  };
}

async function probeOllama(definition, env, fetchImpl = globalThis.fetch) {
  const executable = findExecutable(definition.command, env);
  if (!executable) {
    return { ...definition, status: 'offline', configured: false, version: 'Not installed', models: [] };
  }
  if (typeof fetchImpl !== 'function') {
    return { ...definition, status: 'installed-unverified', configured: true, version: 'API probe unavailable', models: [] };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 700);
  try {
    const response = await fetchImpl(definition.endpoint + '/api/tags', { signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models.map(model => model.name).filter(Boolean) : [];
    const model = models[0] || null;
    return {
      ...definition,
      status: model ? 'ready' : 'installed-offline',
      configured: true,
      executable,
      version: model ? 'Local service available' : 'No local models downloaded',
      models,
      model
    };
  } catch {
    return { ...definition, status: 'installed-offline', configured: true, executable, version: 'Service not responding', models: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function probeProviders({ env = process.env, home, fetchImpl } = {}) {
  const cliEnv = withoutGatewayCredentials(env);
  const results = [];
  for (const definition of PROVIDERS) {
    if (definition.id === 'ollama') {
      results.push(await probeOllama(definition, env, fetchImpl));
    } else if (definition.mode === 'api') {
      results.push(probeApi(definition, env));
    } else {
      results.push(probeCli(definition, cliEnv));
    }
  }
  results.push({
    id: 'grokbot',
    label: 'Grokbot Local Daemon',
    mode: 'daemon',
    costClass: 'subscription',
    capabilities: ['planning', 'solidity', 'frontend', 'review'],
    evidence: 'local daemon pid probe',
    ...probeDaemon(home)
  });
  return results;
}

function supportsTaskCapability(provider, required) {
  if (provider.capabilities?.includes(required)) return true;
  return providerCapabilitiesFor(required).some(capability => provider.capabilities?.includes(capability));
}

function freeTierEvidence(provider) {
  return provider.costClass === 'local' || (provider.free === true && provider.costClass === 'free-tier' &&
    ['provider-documented-free-variant', 'provider-documented-free-route'].includes(provider.freeEligibility));
}

function taskPrivacyLocalOnly(task) { return task?.contract?.privacyClass === 'local-only'; }

function candidateReasons(provider, required, { budgetMode, confidential, remoteWorkersAllowed }, task = null) {
  const reasons = [];
  if (!supportsTaskCapability(provider, required)) reasons.push('missing-capability');
  if (provider.hosted === true && taskPrivacyLocalOnly(task)) reasons.push('task-contract-local-only');
  const requiredTools = Array.isArray(task?.contract?.requiredTools) ? task.contract.requiredTools : [];
  if (requiredTools.length && (!Array.isArray(provider.toolCapabilities) || requiredTools.some(name => !provider.toolCapabilities.includes(name)))) reasons.push('missing-required-tool-or-capability-evidence');
  if (provider.status !== 'ready' || provider.orchestratable !== true) reasons.push('not-a-ready-worker-adapter');
  if (provider.mode === 'interactive') reasons.push('interactive-only');
  if (confidential && provider.hosted === true) reasons.push('blocked-by-confidential-local-only-policy');
  if (provider.hosted === true && !remoteWorkersAllowed) reasons.push('remote-workers-opt-in-required');
  if (['auth_failed', 'insufficient_balance', 'rate_limited', 'unsupported', 'timeout', 'error', 'blocked', 'stale'].includes(provider.inferenceState)) reasons.push('inference-health-' + provider.inferenceState);
  const quota = provider.quotaMetadata || provider.quota || {};
  const quotaObserved = Date.parse(quota.observedAt || quota.observed_at || '');
  const quotaFresh = Number.isFinite(quotaObserved) && Date.now() - quotaObserved < 15 * 60 * 1000;
  if (quotaFresh && (quota.status === 'exhausted' || quota.remainingRequests === 0 || quota.remaining_requests === 0 || quota.remainingTokens === 0 || quota.remaining_tokens === 0)) reasons.push('quota-exhausted');
  const resetAt = Date.parse(provider.rateLimitResetAt || quota.resetAt || quota.reset_at || '');
  if (Number.isFinite(resetAt) && resetAt > Date.now()) reasons.push('rate-limit-reset-pending');
  if (budgetMode === 'free-only' && !freeTierEvidence(provider)) reasons.push('free-billing-evidence-not-sufficient');
  if (budgetMode === 'no-new-api-billing' && (provider.hosted === true || ['paid-api', 'account', 'free-tier', 'metered', 'trial'].includes(provider.costClass))) reasons.push('may-add-api-charges');
  return reasons;
}

function providerLoad(provider, providerLoads) {
  return providerLoads instanceof Map ? (providerLoads.get(provider.id) || 0) : (providerLoads[provider.id] || 0);
}

function measuredTaskProfile(provider, required) {
  for (const role of providerCapabilitiesFor(required)) {
    const profile = provider.taskProfiles?.[role];
    if (!profile || !Number.isFinite(profile.score) || !(profile.sample_count > 0) || !['tested', 'task_verified', 'tool_verified'].includes(profile.status)) continue;
    return profile;
  }
  return null;
}

function costPerMillion(provider) {
  const cost = provider.cost || {};
  const unit = cost.unit || cost.priceUnit;
  const toMillion = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? unit === 'usd-per-token' ? value * 1_000_000 : unit === 'usd-per-million-tokens' ? value : null
    : null;
  const input = toMillion(cost.input);
  const output = toMillion(cost.output);
  return input === null && output === null ? null : (input || 0) + (output || 0);
}

function routingMetrics(provider, required, load, pricedCandidates) {
  const profile = measuredTaskProfile(provider, required);
  const priorityFit = ({ P0: 0.82, P1: 0.72, P2: 0.62 }[provider.modelPriority] ?? 0.56);
  const capabilityFit = profile ? profile.score : priorityFit;
  const health = ({ task_verified: 1, tool_verified: 0.92, callable: 0.84, healthy: 0.78, degraded: 0.42, untested: 0.5 })[provider.inferenceState] ?? (provider.mode === 'headless' ? 0.58 : 0.5);
  const catalogPrice = costPerMillion(provider);
  const localCost = provider.costClass === 'local';
  const freeCost = freeTierEvidence(provider);
  let costEfficiency = localCost ? 1 : freeCost ? 0.92 : 0.42;
  if (!localCost && !freeCost && catalogPrice !== null) {
    const values = pricedCandidates.map(item => item.price).filter(Number.isFinite);
    if (values.length < 2) costEfficiency = catalogPrice === 0 ? 0.78 : 0.62;
    else {
    const min = Math.min(...values);
    const max = Math.max(...values);
    costEfficiency = max === min ? 0.72 : 0.82 - 0.42 * ((catalogPrice - min) / (max - min));
    }
  }
  const latency = Number.isFinite(provider.latencyMsP50) ? provider.latencyMsP50 : Number.isFinite(provider.latency_ms_p50) ? provider.latency_ms_p50 : null;
  let latencyEfficiency = 0.5;
  if (latency !== null) {
    const measured = pricedCandidates.map(item => item.latency).filter(Number.isFinite);
    const min = measured.length ? Math.min(...measured) : latency;
    const max = measured.length ? Math.max(...measured) : latency;
    latencyEfficiency = max === min ? 0.85 : 0.9 - 0.5 * ((latency - min) / (max - min));
  }
  const privacyClass = provider.privacyClass || (provider.hosted ? 'remote_unknown' : 'local');
  const privacy = privacyClass === 'local' ? 1
    : /no.?retention|zero.?retention|not.?logged/i.test(privacyClass + ' ' + (provider.apiPrivacy || '')) ? 0.82
      : privacyClass === 'remote_logging_disclosed' ? 0.52 : provider.hosted ? 0.32 : 0.72;
  const loadEfficiency = 1 / (1 + Math.max(0, load));
  const score = capabilityFit * 0.30 + health * 0.28 + costEfficiency * 0.17 + latencyEfficiency * 0.11 + privacy * 0.10 + loadEfficiency * 0.04;
  return {
    score: Number(score.toFixed(4)),
    capability_fit: Number(capabilityFit.toFixed(4)),
    reliability: Number(health.toFixed(4)),
    reliability_evidence: profile ? profile.status : (provider.inferenceState || 'adapter-only'),
    cost_efficiency: Number(costEfficiency.toFixed(4)),
    cost_basis: localCost ? 'local-compute' : freeCost ? 'documented-free-route' : catalogPrice !== null ? 'catalog-price-per-million-tokens' : 'unknown',
    catalog_usd_per_million: catalogPrice,
    latency_ms_p50: latency,
    latency_efficiency: Number(latencyEfficiency.toFixed(4)),
    privacy_score: Number(privacy.toFixed(4)),
    privacy_class: privacyClass,
    planned_load: load,
    load_efficiency: Number(loadEfficiency.toFixed(4))
  };
}

function selectProvider(task, providers, { budgetMode = 'configured-account', preferred = [], providerLoads = {}, confidential = false, remoteWorkersAllowed = false } = {}) {
  const required = task.capability || 'code';
  const assessments = providers.slice(0, 500).map(provider => ({
    provider_id: String(provider.id || '').slice(0, 220),
    status: provider.status || 'unknown',
    inference_state: provider.inferenceState || 'untested',
    cost_class: provider.costClass || 'unknown',
    preference_priority: provider.modelPriority || null,
    planned_load: providerLoads instanceof Map ? (providerLoads.get(provider.id) || 0) : (providerLoads[provider.id] || 0),
    eligible: false,
    filter_reasons: []
  }));
  const assessmentById = new Map(assessments.map(item => [item.provider_id, item]));
  const candidates = [];
  for (const provider of providers) {
    const reasons = candidateReasons(provider, required, { budgetMode, confidential, remoteWorkersAllowed }, task);
    const assessment = assessmentById.get(provider.id);
    if (assessment) { assessment.filter_reasons = reasons; assessment.eligible = reasons.length === 0; }
    if (!reasons.length) candidates.push(provider);
  }
  const explanation = { required_capability: required, budget_mode: budgetMode, confidential, remote_workers_allowed: remoteWorkersAllowed, candidates_considered: providers.length, candidate_assessment_truncated: providers.length > assessments.length, candidates: assessments };
  if (task.agent) {
    const requested = providers.find(provider => provider.id === task.agent);
    if (!requested) return { provider: null, reason: 'Requested provider is unavailable or lacks ' + required + ' capability.', explanation: { ...explanation, selected_provider_id: null, selection_reason: 'requested_provider_missing' } };
    const reasons = candidateReasons(requested, required, { budgetMode, confidential, remoteWorkersAllowed }, task);
    if (!assessmentById.has(requested.id) && assessments.length < 501) {
      const added = { provider_id: requested.id, status: requested.status || 'unknown', inference_state: requested.inferenceState || 'untested', cost_class: requested.costClass || 'unknown', preference_priority: requested.modelPriority || null, planned_load: 0, eligible: false, filter_reasons: [] };
      assessments.push(added); assessmentById.set(requested.id, added);
    }
    if (assessmentById.has(requested.id)) { assessmentById.get(requested.id).filter_reasons = reasons; assessmentById.get(requested.id).eligible = reasons.length === 0; }
    if (reasons.length) return { provider: null, reason: 'Requested provider is blocked by policy or lacks ' + required + ' capability: ' + reasons.join(', ') + '.', explanation: { ...explanation, selected_provider_id: null, selection_reason: 'requested_provider_blocked' } };
    return { provider: requested, reason: 'Assigned manually by the user; policy and capability checks passed.', explanation: { ...explanation, selected_provider_id: requested.id, selection_reason: 'manual_assignment_policy_checked' } };
  }
  const pricedCandidates = candidates.map(provider => ({ provider, price: costPerMillion(provider), latency: Number.isFinite(provider.latencyMsP50) ? provider.latencyMsP50 : Number.isFinite(provider.latency_ms_p50) ? provider.latency_ms_p50 : null }));
  const metricById = new Map(candidates.map(provider => [provider.id, routingMetrics(provider, required, providerLoad(provider, providerLoads), pricedCandidates)]));
  for (const [id, metrics] of metricById) {
    const assessment = assessmentById.get(id);
    if (assessment) assessment.routing_factors = metrics;
  }
  candidates.sort((a, b) => {
    const aPreferred = preferred.includes(a.id) ? 1 : 0;
    const bPreferred = preferred.includes(b.id) ? 1 : 0;
    return bPreferred - aPreferred || metricById.get(b.id).score - metricById.get(a.id).score || a.id.localeCompare(b.id);
  });
  if (!candidates.length) {
    const hostedBlockedByOptIn = !remoteWorkersAllowed && providers.some(provider =>
      candidateReasons(provider, required, { budgetMode, confidential, remoteWorkersAllowed }, task).includes('remote-workers-opt-in-required'));
    const nextStep = hostedBlockedByOptIn
      ? ' Hosted workers require --remote-workers; review the privacy and account-cost notice before enabling them.'
      : '';
    return { provider: null, reason: 'No eligible provider supports ' + required + ' under the ' + budgetMode + ' budget mode.' + nextStep, explanation: { ...explanation, selected_provider_id: null, selection_reason: 'no_eligible_candidate' } };
  }
  const load = providerLoad(candidates[0], providerLoads);
  const metrics = metricById.get(candidates[0].id);
  if (!assessmentById.has(candidates[0].id)) {
    assessments.push({ provider_id: candidates[0].id, status: candidates[0].status || 'unknown', inference_state: candidates[0].inferenceState || 'untested', cost_class: candidates[0].costClass || 'unknown', preference_priority: candidates[0].modelPriority || null, planned_load: load, eligible: true, filter_reasons: [] });
  }
  const selectedAssessment = assessmentById.get(candidates[0].id);
  if (selectedAssessment) selectedAssessment.routing_factors = metrics;
  return {
    provider: candidates[0],
    reason: 'Highest eligible weighted match for ' + required + ' under ' + budgetMode + ': task fit, health evidence, cost, latency, privacy, then load. ' +
      (metrics.reliability_evidence === 'untested' || metrics.reliability_evidence === 'adapter-only' ? 'This worker is adapter/catalog eligible but has no verified task history.' : 'Reliability uses ' + metrics.reliability_evidence + ' evidence.') ,
    explanation: { ...explanation, selected_provider_id: candidates[0].id, selection_reason: 'weighted-task-fit-reliability-cost-latency-privacy-load', selected_factors: metrics, evidence_confidence: metrics.reliability_evidence }
  };
}

module.exports = {
  PROVIDERS,
  findExecutable,
  probeCli,
  probeProviders,
  supportsTaskCapability,
  freeTierEvidence,
  selectProvider
};
