'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validateGraph } = require('./scheduler');

const CAPABILITIES = new Set(['planning', 'code', 'testing', 'review', 'docs', 'frontend', 'solidity']);
const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.next', '.turbo', 'vendor', 'out', 'cache', 'dist', 'build']);
const WORKER_GUARD = 'Safety constraints: follow repository instructions; do not inspect credential values or credential files; do not deploy, broadcast, publish, send messages, commit, push, merge, or perform destructive external actions. If the objective requires one of these, stop and report what is needed.';

function safeJson(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Planner did not return a JSON object.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

class TaskPlanner {
  constructor(workspaceDir, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  detectProjectTopology() {
    const exists = name => fs.existsSync(path.join(this.workspaceDir, name));
    const manifests = ['package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml', 'foundry.toml']
      .filter(exists);
    if (exists('web/package.json') && !manifests.includes('web/package.json')) manifests.push('web/package.json');
    const rootEntries = fs.existsSync(this.workspaceDir)
      ? fs.readdirSync(this.workspaceDir, { withFileTypes: true })
        .filter(entry => !entry.name.startsWith('.') && !EXCLUDED_DIRS.has(entry.name))
        .map(entry => entry.name + (entry.isDirectory() ? '/' : ''))
        .slice(0, 32)
      : [];
    const packageScripts = [];
    for (const manifest of manifests.filter(file => file.endsWith('package.json')).slice(0, 3)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.workspaceDir, manifest), 'utf8'));
        for (const script of Object.keys(parsed.scripts || {})) {
          if (['test', 'build', 'lint', 'typecheck', 'check'].includes(script)) packageScripts.push(manifest + '#' + script);
        }
      } catch {}
    }
    return {
      directory: path.basename(this.workspaceDir),
      manifests,
      rootEntries,
      packageScripts: [...new Set(packageScripts)].slice(0, 12),
      isGit: exists('.git'),
      hasAgentsMd: exists('AGENTS.md'),
      hasReadme: exists('README.md') || exists('README')
    };
  }

  _contextPrompt(userPrompt, topology) {
    return [
      'Create a small, dependency-aware task plan for a software engineering orchestrator.',
      'Return JSON only: {"tasks":[{"id":"short-kebab-id","title":"...","capability":"planning|code|testing|review|docs|frontend|solidity","mode":"plan|edit","prompt":"...","dependencies":["id"]}]}.',
      'Create 3 to 7 independent, useful tasks. Keep write tasks narrowly scoped. Start with independent read-only discovery/review tasks, then implementation tasks, then verification/review tasks with dependencies.',
      'Do not include shell command fields, secrets, deployment, network transactions, credential access, or provider choices. The orchestrator selects providers.',
      'Do not infer Ethereum or any specific stack unless project metadata supports it. Avoid two parallel write tasks unless their file scopes are clearly disjoint.',
      'No task may depend on itself, a missing task, or form a cycle.',
      'OBJECTIVE:\n' + userPrompt,
      'PROJECT METADATA (names only; no source code or secrets):\n' + JSON.stringify(topology)
    ].join('\n\n');
  }

  async _localPlan(prompt, providers) {
    const local = providers.find(provider => provider.id === 'ollama' && provider.status === 'ready' && provider.model);
    if (!local || typeof this.fetchImpl !== 'function') return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await this.fetchImpl(local.endpoint + '/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: local.model, stream: false, format: 'json', messages: [{ role: 'user', content: prompt }] }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error('Ollama planner returned HTTP ' + response.status);
      const body = await response.json();
      return { plan: safeJson(body.message?.content), provider: 'ollama/' + local.model };
    } finally {
      clearTimeout(timer);
    }
  }

  async _openRouterPlan(prompt, allowFreeApi) {
    if (!allowFreeApi || !this.env.OPENROUTER_API_KEY || typeof this.fetchImpl !== 'function') return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await this.fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + this.env.OPENROUTER_API_KEY,
          'content-type': 'application/json',
          'http-referer': 'https://chaitucodes.local',
          'x-title': 'ChaituCodes Planner'
        },
        body: JSON.stringify({
          model: 'openrouter/free',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          max_tokens: 2200
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error('OpenRouter free planner returned HTTP ' + response.status);
      const body = await response.json();
      const content = body.choices?.[0]?.message?.content;
      return { plan: safeJson(content), provider: body.model || 'openrouter/free' };
    } finally {
      clearTimeout(timer);
    }
  }

  async _kiloFreePlan(prompt, allowFreeApi) {
    if (!allowFreeApi || this.env.OPENROUTER_API_KEY || typeof this.fetchImpl !== 'function') return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const headers = { 'content-type': 'application/json' };
    if (this.env.KILO_API_KEY) headers.authorization = 'Bearer ' + this.env.KILO_API_KEY;
    try {
      const response = await this.fetchImpl('https://ai-gateway.kilo.ai/api/v1/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'kilo-auto/free',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          max_tokens: 2200
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error('Kilo Auto Free planner returned HTTP ' + response.status);
      const body = await response.json();
      const content = body.choices?.[0]?.message?.content;
      return { plan: safeJson(content), provider: body.model || 'kilo-auto/free' };
    } finally {
      clearTimeout(timer);
    }
  }

  _validateModelPlan(candidate, objective) {
    if (!Array.isArray(candidate?.tasks) || candidate.tasks.length < 2 || candidate.tasks.length > 8) {
      throw new Error('Plan must contain between 2 and 8 tasks.');
    }
    const ids = new Set();
    const tasks = candidate.tasks.map((raw, index) => {
      const id = String(raw.id || '').trim().toLowerCase();
      const title = String(raw.title || '').trim();
      const capability = String(raw.capability || '').trim();
      const prompt = String(raw.prompt || '').trim();
      const readOnlyCapability = ['planning', 'review'].includes(capability);
      const mode = readOnlyCapability || raw.mode === 'plan' ? 'plan' : 'edit';
      const dependencies = Array.isArray(raw.dependencies) ? raw.dependencies.map(value => String(value)) : [];
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || ids.has(id)) throw new Error('Planner returned an invalid or duplicate task id.');
      if (!title || title.length > 90 || !prompt || prompt.length > 3500) throw new Error('Planner returned an invalid task description.');
      if (!CAPABILITIES.has(capability)) throw new Error('Planner returned unsupported capability: ' + capability);
      ids.add(id);
      return {
        id,
        title,
        capability,
        mode,
        prompt: prompt + '\n\nUser objective: ' + objective + '\n\n' + WORKER_GUARD,
        dependencies,
        readOnly: mode === 'plan',
        order: index
      };
    });
    if (!tasks.some(task => task.capability === 'code' || task.capability === 'frontend' || task.capability === 'solidity')) {
      throw new Error('Plan has no implementation task.');
    }
    validateGraph(tasks);
    return tasks;
  }

  createFallbackDAG(userPrompt, topology) {
    const tasks = [
      {
        id: 'map-context', title: 'Map the project and its constraints', capability: 'planning', mode: 'plan', readOnly: true,
        prompt: 'Inspect the project structure and its instruction files. Return a concise map of the relevant code, conventions, and likely change surface. Do not edit files, run deployment commands, or access credentials. Objective: ' + userPrompt,
        dependencies: []
      },
      {
        id: 'independent-review', title: 'Find risks and missing requirements', capability: 'review', mode: 'plan', readOnly: true,
        prompt: 'Independently inspect the existing project for risks, constraints, and likely edge cases relevant to this objective. Do not edit files, run deployment commands, or access credentials. Objective: ' + userPrompt,
        dependencies: []
      },
      {
        id: 'implement-objective', title: 'Implement the requested change', capability: 'code', mode: 'edit', readOnly: false,
        prompt: 'Implement the requested change in the existing project. Follow repository instructions, keep the change scoped, inspect current code before editing, avoid credential files and external side effects, and report the files changed. Do not deploy, broadcast, publish, or send messages. Objective: ' + userPrompt,
        dependencies: ['map-context', 'independent-review']
      },
      {
        id: 'verify-change', title: 'Run relevant project verification', capability: 'testing', mode: 'edit', readOnly: false,
        prompt: 'Inspect project metadata and run the most relevant safe verification available for the implementation (tests, typecheck, lint, or build). Do not deploy, broadcast, publish, or access credentials. Report exact commands and results; do not claim checks that were skipped. Objective: ' + userPrompt,
        dependencies: ['implement-objective']
      },
      {
        id: 'review-result', title: 'Review the final diff and verification', capability: 'review', mode: 'plan', readOnly: true,
        prompt: 'Review the completed diff and verification report for correctness, regressions, unsafe side effects, and untested claims. Do not modify files. Report specific findings or state that none were found. Objective: ' + userPrompt,
        dependencies: ['implement-objective', 'verify-change']
      }
    ];
    for (const task of tasks) task.prompt += '\n\n' + WORKER_GUARD;
    return { userPrompt, createdAt: new Date().toISOString(), tasks, topology, planning: { source: 'deterministic-fallback' } };
  }

  async createExecutionDAG(userPrompt, { providers = [], allowFreeApi = false, budgetMode = 'configured-account' } = {}) {
    const topology = this.detectProjectTopology();
    const fallback = this.createFallbackDAG(userPrompt, topology);
    const planningPrompt = this._contextPrompt(userPrompt, topology);
    try {
      // Local models are preferred; sending metadata to a hosted free API requires explicit opt-in.
      const hostedPlanningAllowed = allowFreeApi && budgetMode !== 'no-new-api-billing';
      const result = await this._localPlan(planningPrompt, providers) ||
        await this._openRouterPlan(planningPrompt, hostedPlanningAllowed) ||
        await this._kiloFreePlan(planningPrompt, hostedPlanningAllowed);
      if (!result) {
        if (allowFreeApi && budgetMode === 'no-new-api-billing') {
          fallback.planning.reason = 'Hosted planning is disabled by --budget no-new-api-billing.';
        } else if (allowFreeApi && !this.env.OPENROUTER_API_KEY && !providers.some(provider => provider.id === 'ollama' && provider.status === 'ready' && provider.model)) {
          fallback.planning.reason = '--free-api was selected, but no hosted free planner completed successfully and no local Ollama model is ready.';
        }
        return fallback;
      }
      const tasks = this._validateModelPlan(result.plan, userPrompt);
      return { userPrompt, createdAt: new Date().toISOString(), tasks, topology, planning: { source: result.provider } };
    } catch (error) {
      fallback.planning = { source: 'deterministic-fallback', reason: error.message };
      return fallback;
    }
  }
}

module.exports = { TaskPlanner, CAPABILITIES, safeJson };
