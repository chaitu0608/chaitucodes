'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROVIDERS = [
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    mode: 'headless',
    costClass: 'account',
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

function probeCli(definition, env) {
  const executable = findExecutable(definition.command, env);
  if (!executable) {
    return { ...definition, status: 'offline', configured: false, executable: null, version: null };
  }
  if (definition.mode === 'interactive') {
    const version = spawnSync(executable, definition.versionArgs, {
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
  const result = spawnSync(executable, definition.versionArgs || [], {
    encoding: 'utf8',
    timeout: 2000,
    env
  });
  const output = (result.stdout || result.stderr || '').trim().split('\n')[0];
  return {
    ...definition,
    status: result.error || result.status !== 0 ? 'installed-unverified' : 'ready',
    configured: true,
    executable,
    version: output || 'installed',
    authStatus: 'not-checked'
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
  const results = [];
  for (const definition of PROVIDERS) {
    if (definition.id === 'ollama') {
      results.push(await probeOllama(definition, env, fetchImpl));
    } else if (definition.mode === 'api') {
      results.push(probeApi(definition, env));
    } else {
      results.push(probeCli(definition, env));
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

function selectProvider(task, providers, { budgetMode = 'configured-account', preferred = [], providerLoads = {} } = {}) {
  const required = task.capability || 'code';
  const candidates = providers.filter(provider => {
    if (!provider.capabilities?.includes(required)) return false;
    if (provider.status !== 'ready' || provider.orchestratable !== true) return false;
    if (budgetMode === 'free-only' && provider.costClass !== 'local' && !(provider.free === true && provider.costClass === 'free-tier')) return false;
    if (budgetMode === 'no-new-api-billing' && (provider.hosted === true || ['paid-api', 'account', 'free-tier', 'metered', 'trial'].includes(provider.costClass))) return false;
    if (provider.mode === 'interactive') return false;
    return true;
  });
  if (task.agent) {
    const requested = providers.find(provider => provider.id === task.agent);
    if (!requested || requested.status !== 'ready' || requested.orchestratable !== true || !requested.capabilities?.includes(required)) {
      return { provider: null, reason: 'Requested provider is unavailable or lacks ' + required + ' capability.' };
    }
    if (budgetMode === 'free-only' && requested.costClass !== 'local' && !(requested.free === true && requested.costClass === 'free-tier')) {
      return { provider: null, reason: 'The requested provider is outside free-only mode.' };
    }
    if (budgetMode === 'no-new-api-billing' && (requested.hosted === true || ['paid-api', 'account', 'free-tier', 'metered', 'trial'].includes(requested.costClass))) {
      return { provider: null, reason: 'The requested provider may add API charges.' };
    }
    return { provider: requested, reason: 'Assigned manually by the user.' };
  }
  candidates.sort((a, b) => {
    const aPreferred = preferred.includes(a.id) ? 1 : 0;
    const bPreferred = preferred.includes(b.id) ? 1 : 0;
    const aLoad = providerLoads instanceof Map ? (providerLoads.get(a.id) || 0) : (providerLoads[a.id] || 0);
    const bLoad = providerLoads instanceof Map ? (providerLoads.get(b.id) || 0) : (providerLoads[b.id] || 0);
    const rank = value => ({ P0: 0, P1: 1, P2: 2 }[value] ?? 3);
    return bPreferred - aPreferred || aLoad - bLoad || rank(a.modelPriority) - rank(b.modelPriority) || a.id.localeCompare(b.id);
  });
  if (!candidates.length) {
    return { provider: null, reason: 'No verified provider supports ' + required + ' under the ' + budgetMode + ' budget mode.' };
  }
  const load = providerLoads instanceof Map ? (providerLoads.get(candidates[0].id) || 0) : (providerLoads[candidates[0].id] || 0);
  return {
    provider: candidates[0],
    reason: (load ? 'Least-assigned compatible provider (' + load + ' planned task(s))' : 'Best available provider') +
      ' for ' + required + ' under the ' + budgetMode + ' budget mode.'
  };
}

module.exports = {
  PROVIDERS,
  findExecutable,
  probeProviders,
  selectProvider
};
