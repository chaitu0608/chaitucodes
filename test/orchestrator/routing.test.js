'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectProvider, PROVIDERS } = require('../../orchestrator/provider_registry');
const { TaskPlanner } = require('../../orchestrator/planner');
const { commandFor } = require('../../orchestrator/worker_runner');
const { safeText } = require('../../orchestrator/telemetry_tui');
const { tableCell } = require('../../orchestrator/auto_logger');

test('routes only to verified, task-capable worker adapters', () => {
  const providers = [
    { id: 'cursor', status: 'interactive-only', orchestratable: false, capabilities: ['code'], costClass: 'account' },
    { id: 'openrouter-free', status: 'configured-unverified', orchestratable: false, capabilities: ['planning'], costClass: 'free-tier' },
    { id: 'codex', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' },
    { id: 'agy', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' }
  ];
  assert.equal(selectProvider({ capability: 'code' }, providers).provider.id, 'agy');
  assert.equal(selectProvider({ capability: 'code' }, [
    { id: 'remote', status: 'ready', orchestratable: true, hosted: true, capabilities: ['code'], costClass: 'account' }
  ]).provider, null, 'remote-worker permission defaults to closed');
  const balanced = selectProvider({ capability: 'code' }, providers, { providerLoads: { agy: 2, codex: 1 } });
  assert.equal(balanced.provider.id, 'codex');
  assert.match(balanced.reason, /Highest eligible weighted match/);
  assert.equal(selectProvider({ capability: 'code', agent: 'cursor' }, providers).provider, null);
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'free-only' }).provider, null);
  assert.equal(selectProvider({ capability: 'code', agent: 'codex' }, providers, { budgetMode: 'free-only' }).provider, null);
  assert.equal(selectProvider({ capability: 'planning' }, providers).provider, null);
  assert.ok(PROVIDERS.some(provider => provider.id === 'ollama'));
  assert.ok(PROVIDERS.some(provider => provider.id === 'openrouter-free'));
});

test('official hosted coding CLIs fail closed for privacy, remote opt-in, and no-new-billing policies', () => {
  const remoteClis = PROVIDERS.filter(provider => ['codex', 'opencode', 'agy'].includes(provider.id));
  assert.equal(remoteClis.length, 3);
  for (const definition of remoteClis) {
    assert.equal(definition.hosted, true, definition.id + ' must not be scored as local');
    assert.equal(definition.privacyClass, 'remote_unknown');
    const provider = { ...definition, status: 'ready', orchestratable: true };
    const defaultRoute = selectProvider({ capability: 'code' }, [provider]);
    assert.equal(defaultRoute.provider, null);
    assert.ok(defaultRoute.explanation.candidates[0].filter_reasons.includes('remote-workers-opt-in-required'));
    const optedIn = selectProvider({ capability: 'code' }, [provider], { remoteWorkersAllowed: true });
    assert.equal(optedIn.provider.id, definition.id);
    assert.equal(optedIn.explanation.selected_factors.privacy_class, 'remote_unknown');
    assert.ok(optedIn.explanation.selected_factors.privacy_score < 0.5);
    assert.equal(selectProvider({ capability: 'code' }, [provider], { remoteWorkersAllowed: true, confidential: true }).provider, null);
    assert.equal(selectProvider({ capability: 'code' }, [provider], { remoteWorkersAllowed: true, budgetMode: 'no-new-api-billing' }).provider, null);
  }
});

test('respects model shortlist priority and strict free/account budget guards', () => {
  const providers = [
    { id: 'codex', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'account' },
    { id: 'model:p1', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'free-tier', hosted: true, free: true, freeEligibility: 'provider-documented-free-variant', modelPriority: 'P1' },
    { id: 'model:p0', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'free-tier', hosted: true, free: true, freeEligibility: 'provider-documented-free-variant', modelPriority: 'P0' },
    { id: 'model:metered', status: 'ready', orchestratable: true, capabilities: ['code'], costClass: 'metered', hosted: true, free: false }
  ];
  assert.equal(selectProvider({ capability: 'code' }, providers, { remoteWorkersAllowed: true }).provider.id, 'model:p0');
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'free-only', remoteWorkersAllowed: true }).provider.id, 'model:p0');
  assert.equal(selectProvider({ capability: 'code' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
  assert.equal(selectProvider({ capability: 'code', agent: 'model:metered' }, providers, { budgetMode: 'no-new-api-billing' }).provider, null);
});

test('builds project-neutral fallback tasks with a valid dependency graph', async () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('must not call'); } });
  const plan = await planner.createExecutionDAG('Add an export command', { providers: [] });
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.ok(plan.tasks.some(task => task.id === 'implement-objective'));
  assert.ok(plan.tasks.every(task => task.prompt.includes('Add an export command')));
  assert.ok(!plan.tasks.some(task => /Solidity|Ethereum|Foundry/.test(task.title + task.prompt)));
});

test('one-file acceptance criteria remain bounded and skip unnecessary planner inference', async () => {
  let plannerCalls = 0;
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { plannerCalls += 1; throw new Error('bounded one-file edits do not need a planning request'); } });
  const objective = 'Fix src/slug.js so the existing test suite passes: slugify must lowercase, convert each run of non-alphanumeric characters to one hyphen, and remove leading or trailing hyphens. Do not change any other file.';
  const plan = await planner.createExecutionDAG(objective, {
    providers: [{ id: 'ollama', status: 'ready', model: 'gemma4:latest' }]
  });
  assert.equal(plannerCalls, 0);
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.match(plan.planning.reason, /bounded-edit/);
  assert.equal(plan.tasks.length, 1);
  assert.equal(plan.tasks[0].mode, 'edit');
  assert.equal(plan.tasks[0].readOnly, false);
  assert.deepEqual(plan.tasks[0].contract.allowedPaths, ['src/slug.js']);
  assert.deepEqual(plan.tasks[0].contract.fileOwnershipDomains, ['src/slug.js']);
});

test('sizes the fallback team to the objective and never plans edits for read-only requests', () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('not expected'); } });
  const inspect = planner.createFallbackDAG('Read-only: explain how the mission scheduler handles cancellation. Do not edit files.', {});
  assert.equal(inspect.tasks.length, 1);
  assert.equal(inspect.tasks[0].mode, 'plan');
  assert.equal(inspect.tasks[0].readOnly, true);
  assert.equal(inspect.tasks.some(task => ['code', 'frontend', 'backend', 'solidity'].includes(task.capability)), false);

  const bounded = planner.createFallbackDAG('Create a short usage example in the README. Do not add source code or touch another file.', {});
  assert.equal(bounded.tasks.length, 1);
  assert.equal(bounded.tasks[0].capability, 'code');

  const broad = planner.createFallbackDAG('Complete the production architecture end-to-end: migrate the planner and integrate model routing.', {});
  assert.equal(broad.tasks.length, 1);
  assert.deepEqual(broad.tasks.map(task => task.id), ['execute-objective']);
  assert.deepEqual(broad.tasks[0].dependencies, []);
  assert.ok(broad.tasks[0].prompt.includes('do not manufacture generic analysis, verification, or review agents'));
});

test('keeps local planning bounded while allowing slower local model inference', () => {
  const defaultPlanner = new TaskPlanner(process.cwd(), { env: {}, fetchImpl: async () => ({}) });
  const configuredPlanner = new TaskPlanner(process.cwd(), { env: { CHAITUCODES_LOCAL_PLANNER_TIMEOUT_MS: '90000' }, fetchImpl: async () => ({}) });
  const invalidPlanner = new TaskPlanner(process.cwd(), { env: { CHAITUCODES_LOCAL_PLANNER_TIMEOUT_MS: '999999' }, fetchImpl: async () => ({}) });
  assert.equal(defaultPlanner.localPlannerTimeoutMs, 60000);
  assert.equal(configuredPlanner.localPlannerTimeoutMs, 90000);
  assert.equal(invalidPlanner.localPlannerTimeoutMs, 60000);
});

test('splits only explicitly independent file-scoped workstreams and keeps ownership disjoint', async () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('explicit scopes do not need planning inference'); } });
  const objective = [
    'Create two independent documentation deliverables. Neither depends on the other:',
    '- Add `README.md` with a short project overview.',
    '- Create `ARCHITECTURE.md` with a short explanation of worker selection.'
  ].join('\n');
  const plan = await planner.createExecutionDAG(objective, { providers: [] });
  assert.equal(plan.planning.source, 'deterministic-explicit-scopes');
  assert.equal(plan.tasks.length, 2);
  assert.deepEqual(plan.tasks.map(task => task.contract.allowedPaths), [['README.md'], ['ARCHITECTURE.md']]);
  assert.ok(plan.tasks.every(task => task.dependencies.length === 0 && task.capability === 'docs'));

  const guardedParallel = planner.createFallbackDAG([
    'Create two independent documentation deliverables. They are independent and do not depend on one another:',
    '- Create `README.md` with a concise project overview.',
    '- Create `ARCHITECTURE.md` with a concise system overview.',
    'Do not modify any other files.'
  ].join('\n'), {});
  assert.equal(guardedParallel.planning.source, 'deterministic-explicit-scopes');
  assert.equal(guardedParallel.tasks.length, 2);
  assert.ok(guardedParallel.tasks.every(task => task.readOnly === false && task.mode === 'edit'));

  const dependent = planner.createFallbackDAG([
    'Create two independent files:',
    '- Add `schema.json` first.',
    '- Create `README.md` after using the schema.'
  ].join('\n'), {});
  assert.equal(dependent.tasks.length, 1);
  assert.equal(dependent.tasks[0].id, 'execute-objective');

  const secret = planner.createFallbackDAG([
    'Create two independent files:',
    '- Add `.env` with a value.',
    '- Create `README.md` with documentation.'
  ].join('\n'), {});
  assert.equal(secret.tasks.length, 1);
  assert.equal(secret.tasks[0].id, 'execute-objective');
});

test('accepts one-task read-only model plans and rejects model fan-out beyond objective needs', () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('not expected'); } });
  const readOnly = planner._validateModelPlan({ tasks: [
    { id: 'answer', title: 'Explain scheduler', capability: 'review', mode: 'edit', prompt: 'Read and explain.', dependencies: [] }
  ] }, 'Explain how the scheduler handles cancellation.');
  assert.equal(readOnly.length, 1);
  assert.equal(readOnly[0].mode, 'plan');
  assert.equal(readOnly[0].readOnly, true);
  const docs = planner._validateModelPlan({ tasks: [
    { id: 'write-guide', title: 'Create the requested guide', capability: 'docs', mode: 'edit', prompt: 'Write the guide.', dependencies: [] }
  ] }, 'Create a concise README quickstart guide.');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].readOnly, false);
  assert.ok(docs[0].contract.requiredTools.includes('write_file'));
  assert.throws(() => planner._validateModelPlan({ tasks: [
    { id: 'inspect-a', title: 'Inspect files', capability: 'review', mode: 'plan', prompt: 'Inspect A.', dependencies: [] },
    { id: 'inspect-b', title: 'Inspect more files', capability: 'review', mode: 'plan', prompt: 'Inspect B.', dependencies: [] },
    { id: 'inspect-c', title: 'Inspect other files', capability: 'review', mode: 'plan', prompt: 'Inspect C.', dependencies: [] }
  ] }, 'Explain the implementation.'), /1 to 1 tasks/);
});

test('routing ranks verified task quality, price, measured latency, privacy and quota before distributing load', () => {
  const providers = [
    {
      id: 'catalog-p0', status: 'ready', orchestratable: true, hosted: true, costClass: 'free-tier', free: true,
      freeEligibility: 'provider-documented-free-variant', modelPriority: 'P0', capabilities: ['code'],
      inferenceState: 'untested', privacyClass: 'remote_unknown', latencyMsP50: null
    },
    {
      id: 'verified-local', status: 'ready', orchestratable: true, hosted: false, costClass: 'local',
      capabilities: ['code'], inferenceState: 'task_verified', privacyClass: 'local', latencyMsP50: 800,
      taskProfiles: { code: { score: 0.91, sample_count: 12, status: 'task_verified' } }
    }
  ];
  const selected = selectProvider({ capability: 'code' }, providers, { budgetMode: 'free-only', remoteWorkersAllowed: true, providerLoads: { 'verified-local': 3 } });
  assert.equal(selected.provider.id, 'verified-local');
  assert.equal(selected.explanation.selected_factors.reliability_evidence, 'task_verified');
  assert.equal(selected.explanation.selected_factors.privacy_class, 'local');

  const quotaBlocked = selectProvider({ capability: 'code' }, [{
    ...providers[1], id: 'quota-empty', quotaMetadata: { status: 'exhausted', remaining_requests: 0, observed_at: new Date().toISOString() }
  }]);
  assert.equal(quotaBlocked.provider, null);
  assert.ok(quotaBlocked.explanation.candidates[0].filter_reasons.includes('quota-exhausted'));
});

test('uses known token pricing and measured latency to break otherwise equal provider matches', () => {
  const baseline = {
    status: 'ready', orchestratable: true, hosted: true, costClass: 'account', capabilities: ['code'],
    inferenceState: 'task_verified', privacyClass: 'remote_logging_disclosed', modelPriority: 'P1',
    taskProfiles: { code: { score: 0.8, sample_count: 5, status: 'task_verified' } }
  };
  const providers = [
    { ...baseline, id: 'slow-expensive', latencyMsP50: 1400, cost: { input: 10, output: 20, unit: 'usd-per-million-tokens' } },
    { ...baseline, id: 'fast-affordable', latencyMsP50: 120, cost: { input: 0.1, output: 0.2, unit: 'usd-per-million-tokens' } }
  ];
  const selected = selectProvider({ capability: 'code' }, providers, { remoteWorkersAllowed: true });
  assert.equal(selected.provider.id, 'fast-affordable');
  assert.ok(Math.abs(selected.explanation.selected_factors.catalog_usd_per_million - 0.3) < 1e-8);
  assert.equal(selected.explanation.selected_factors.latency_ms_p50, 120);
});

test('uses local Ollama only when available, and sends metadata rather than source contents', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-planner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js' } }));
  fs.writeFileSync(path.join(root, 'secret-source.js'), 'NEVER_SEND_THIS_SOURCE_CONTENT');
  let request;
  const planner = new TaskPlanner(root, {
    env: {},
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({ message: { content: JSON.stringify({ tasks: [
          { id: 'inspect', title: 'Inspect migration requirements', capability: 'planning', mode: 'plan', prompt: 'Read the project instructions and existing migration requirements.', dependencies: [] },
          { id: 'implement', title: 'Integrate the migration report', capability: 'code', mode: 'edit', prompt: 'Implement the migration report integration.', dependencies: ['inspect'] }
        ] }) } })
      };
    }
  });
  const plan = await planner.createExecutionDAG('Implement a complete, end-to-end migration plan and integrate its report with the project.', {
    providers: [{ id: 'ollama', status: 'ready', model: 'qwen-local', endpoint: 'http://127.0.0.1:11434' }]
  });
  assert.equal(plan.planning.source, 'ollama/qwen-local');
  assert.match(request.url, /127\.0\.0\.1/);
  assert.equal(JSON.stringify(request.body).includes('NEVER_SEND_THIS_SOURCE_CONTENT'), false);
  assert.ok(JSON.stringify(request.body).includes('secret-source.js'));
});

test('planner honors explicit task counts and keeps explicitly independent write tasks unchained', () => {
  const planner = new TaskPlanner(process.cwd());
  const shared = { capability: 'code', mode: 'edit', prompt: 'Implement the dashboard.', dependencies: [], contract: { allowedPaths: ['src/a.js'], fileOwnershipDomains: ['src/a.js'], requiredTools: ['read_file', 'write_file'], sideEffectRisk: 'workspace_write' } };
  const twoIndependent = {
    tasks: [
      { ...shared, id: 'ui', title: 'Implement dashboard UI', prompt: 'Implement dashboard UI.', contract: { ...shared.contract, allowedPaths: ['src/ui.js'], fileOwnershipDomains: ['src/ui.js'] } },
      { ...shared, id: 'storage', title: 'Implement dashboard storage', prompt: 'Implement dashboard storage.', contract: { ...shared.contract, allowedPaths: ['src/storage.js'], fileOwnershipDomains: ['src/storage.js'] } }
    ]
  };
  assert.equal(planner._validateModelPlan(twoIndependent, 'Build a comprehensive dashboard with exactly two independent tasks.').length, 2);
  assert.throws(() => planner._validateModelPlan({ tasks: [
    ...twoIndependent.tasks,
    { id: 'generic-review', title: 'Review integration', capability: 'review', mode: 'plan', prompt: 'Review the integration.', dependencies: ['ui', 'storage'] }
  ] }, 'Build a comprehensive dashboard with exactly two independent tasks.'), /exactly 2 tasks/);
  const chained = structuredClone(twoIndependent);
  chained.tasks[1].dependencies = ['ui'];
  assert.throws(() => planner._validateModelPlan(chained, 'Build a comprehensive dashboard with exactly two independent tasks.'), /marks its write deliverables independent/);
});

test('infers only an explicitly authorized per-task file scope when model contract fields are omitted', () => {
  const planner = new TaskPlanner(process.cwd());
  const objective = 'Create a project with exactly two independent tasks. Task 1 builds the terminal interface in src/terminal.js. Task 2 builds local persistence in src/storage.js. Each task owns only its assigned file.';
  const plan = planner._validateModelPlan({ tasks: [
    { id: 'terminal-ui', title: 'Build terminal interface', capability: 'code', mode: 'edit', prompt: 'Build terminal interface only in src/terminal.js.', dependencies: [], contract: { requiredTools: ['read_file'] } },
    { id: 'local-storage', title: 'Build local persistence', capability: 'backend', mode: 'edit', prompt: 'Build local persistence only in src/storage.js.', dependencies: [] }
  ] }, objective);
  assert.deepEqual(plan.map(task => task.contract.allowedPaths), [['src/terminal.js'], ['src/storage.js']]);
  assert.deepEqual(plan.map(task => task.contract.fileOwnershipDomains), [['src/terminal.js'], ['src/storage.js']]);
  assert.ok(plan[0].contract.requiredTools.includes('write_file'), 'scoped edit must have its requested write tool');
  const ambiguous = structuredClone({ tasks: [
    { id: 'terminal-ui', title: 'Build terminal interface', capability: 'code', mode: 'edit', prompt: 'Build both files src/terminal.js and src/storage.js.', dependencies: [] },
    { id: 'local-storage', title: 'Build local persistence', capability: 'backend', mode: 'edit', prompt: 'Build local persistence only in src/storage.js.', dependencies: [] }
  ] });
  assert.throws(() => planner._validateModelPlan(ambiguous, objective), /writes outside the file paths explicitly authorized/);
});

test('local broad planning uses an explicit JSON schema and still validates ownership and dependencies', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-schema-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'dashboard-fixture' }));
  const structuredPlan = {
    tasks: [
      {
        id: 'dashboard-ui', title: 'Implement dashboard UI', capability: 'frontend', mode: 'edit',
        prompt: 'Implement the dashboard interface in its owned source file.',
        dependencies: [],
        contract: { allowedPaths: ['src/dashboard.js'], fileOwnershipDomains: ['src/dashboard.js'], requiredTools: ['read_file', 'write_file'], sideEffectRisk: 'workspace_write', acceptanceCriteria: ['Create the dashboard interface.'] }
      },
      {
        id: 'dashboard-api', title: 'Implement dashboard API', capability: 'backend', mode: 'edit',
        prompt: 'Implement the dashboard API in its separately owned source file.',
        dependencies: [],
        contract: { allowedPaths: ['src/dashboard-api.js'], fileOwnershipDomains: ['src/dashboard-api.js'], requiredTools: ['read_file', 'write_file'], sideEffectRisk: 'workspace_write', acceptanceCriteria: ['Create the dashboard API.'] }
      }
    ]
  };
  let requestBody;
  const planner = new TaskPlanner(root, {
    env: { PATH: '' },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      requestBody = JSON.parse(options.body);
      return { ok: true, json: async () => ({ message: { content: JSON.stringify(structuredPlan) } }) };
    }
  });
  const plan = await planner.createExecutionDAG(
    'Build a comprehensive project dashboard with independent UI and API implementation in separate files.',
    { providers: [{ id: 'ollama', status: 'ready', model: 'fixture:latest', endpoint: 'http://127.0.0.1:11434' }] }
  );

  assert.equal(plan.planning.source, 'ollama/fixture:latest');
  assert.equal(plan.tasks.length, 2);
  assert.deepEqual(plan.tasks.map(task => task.id), ['dashboard-ui', 'dashboard-api']);
  assert.ok(requestBody.format && typeof requestBody.format === 'object');
  assert.equal(requestBody.format.additionalProperties, false);
  assert.equal(requestBody.format.properties.tasks.items.additionalProperties, false);
  assert.equal(requestBody.options.temperature, 0);
  assert.match(requestBody.messages[0].content, /Every task ID must be unique/);
  assert.notDeepEqual(plan.tasks[0].contract.allowedPaths, plan.tasks[1].contract.allowedPaths);
});

test('Ollama grammar incompatibility falls back once to JSON mode and preserves strict validation', async () => {
  const calls = [];
  const validPlan = { tasks: [{
    id: 'review-task', title: 'Review project behavior', capability: 'review', mode: 'plan',
    prompt: 'Review the requested project behavior and report concrete evidence.', dependencies: []
  }] };
  const planner = new TaskPlanner(process.cwd(), {
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      calls.push(body);
      if (calls.length === 1) return { ok: false, status: 400, text: async () => '{"error":"Failed to initialize samplers: failed to parse grammar"}' };
      return { ok: true, json: async () => ({ message: { content: JSON.stringify(validPlan) } }) };
    }
  });
  const result = await planner._localPlan('Review the project safely.', [{
    id: 'ollama', status: 'ready', model: 'fixture:latest', endpoint: 'http://127.0.0.1:11434'
  }]);
  assert.equal(calls.length, 2);
  assert.equal(typeof calls[0].format, 'object');
  assert.equal(calls[1].format, 'json');
  assert.equal(result.structuredOutputMode, 'json-fallback');
  assert.deepEqual(result.plan, validPlan);
  const second = await planner._localPlan('Review another project safely.', [{
    id: 'ollama', status: 'ready', model: 'fixture:latest', endpoint: 'http://127.0.0.1:11434'
  }]);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].format, 'json', 'unsupported schema mode should be cached for this model instance');
  assert.equal(second.structuredOutputMode, 'json-fallback');
});

test('never contacts OpenRouter unless free API planning is explicitly enabled', async () => {
  let called = false;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async () => { called = true; throw new Error('network call not expected'); }
  });
  const plan = await planner.createExecutionDAG('Analyze a project', { providers: [], allowFreeApi: false });
  assert.equal(called, false);
  assert.equal(plan.planning.source, 'deterministic-fallback');
});

test('no-new-api-billing disables hosted planning even when the free route was requested', async () => {
  let called = false;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async () => { called = true; throw new Error('hosted API must not be contacted'); }
  });
  const plan = await planner.createExecutionDAG('Map the project', {
    providers: [], allowFreeApi: true, budgetMode: 'no-new-api-billing'
  });
  assert.equal(called, false);
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.match(plan.planning.reason, /disabled by --budget no-new-api-billing/);
});

test('uses only the free OpenRouter route after explicit opt-in and falls back from provider failure', async () => {
  let request;
  const planner = new TaskPlanner(process.cwd(), {
    env: { OPENROUTER_API_KEY: 'test-secret' },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({ model: 'provider/free-model', choices: [{ message: { content: JSON.stringify({ tasks: [
          { id: 'review', title: 'Review safe output requirements', capability: 'review', mode: 'edit', prompt: 'Inspect the repository requirements for safe output.', dependencies: [] },
          { id: 'change', title: 'Implement safe output', capability: 'code', mode: 'edit', prompt: 'Implement the requested safe output improvement.', dependencies: ['review'] }
        ] }) } }] })
      };
    }
  });
  const plan = await planner.createExecutionDAG('Add safe output', { providers: [], allowFreeApi: true });
  assert.equal(request.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(request.body.model, 'openrouter/free');
  assert.equal(request.options.headers.authorization, 'Bearer test-secret');
  assert.equal(plan.planning.source, 'provider/free-model');
  assert.equal(plan.tasks.find(task => task.id === 'review').readOnly, true);
  assert.ok(plan.tasks.every(task => task.prompt.includes('do not deploy')));
});

test('uses Kilo Auto Free for planning when opted in and no OpenRouter key is configured', async () => {
  let request;
  const planner = new TaskPlanner(process.cwd(), {
    env: {},
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ model: 'kilo-auto/free', choices: [{ message: { content: JSON.stringify({ tasks: [
        { id: 'review', title: 'Inspect the requested summary deliverable', capability: 'review', mode: 'plan', prompt: 'Inspect project structure to guide the summary file implementation.', dependencies: [] },
        { id: 'change', title: 'Create a summary file', capability: 'code', mode: 'edit', prompt: 'Create the requested concise summary file.', dependencies: ['review'] }
      ] }) } }] }) };
    }
  });
  const plan = await planner.createExecutionDAG('Add a summary file', { allowFreeApi: true });
  assert.equal(request.url, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
  assert.equal(request.body.model, 'kilo-auto/free');
  assert.equal(request.options.headers.authorization, undefined);
  assert.equal(plan.planning.source, 'kilo-auto/free');
});

test('AI disclosure table fields redact common credential formats', () => {
  const fakeOpenRouterToken = ['sk-or-v1-', 'abcdefghijklmnopqr'].join('');
  const cell = tableCell(`OPENROUTER_API_KEY=${fakeOpenRouterToken} | AWS_SECRET_ACCESS_KEY=aws-secret-value | Bearer abc.def.ghi`);
  assert.doesNotMatch(cell, /abcdefghijklmnopqr|abc\.def\.ghi|aws-secret-value/);
  assert.match(cell, /\[redacted\]/);
  assert.match(cell, /\\\|/);
});

test('builds provider arguments without shell interpolation or elevated permission bypass', () => {
  const prompt = 'Change this file; $(touch /tmp/not-run)';
  const codex = commandFor({ id: 'codex', executable: '/usr/bin/codex' }, { prompt, mode: 'edit' }, '/project with spaces');
  assert.equal(codex.args.at(-1), prompt);
  assert.ok(codex.args.includes('/project with spaces'));
  const agy = commandFor({ id: 'agy', executable: '/usr/bin/agy' }, { prompt, mode: 'edit' }, '/project');
  assert.ok(agy.args.includes('--sandbox'));
  assert.ok(!agy.args.includes('--dangerously-skip-permissions'));
  const openCode = commandFor({ id: 'opencode', executable: '/usr/bin/opencode' }, { prompt, mode: 'plan' }, '/project');
  assert.ok(openCode.args.includes('--format'));
  assert.ok(openCode.args.includes('json'));
  assert.ok(openCode.args.includes('--agent'));
  assert.ok(!openCode.args.includes('--dir'));
  assert.equal(openCode.args[0], 'run');
  assert.equal(openCode.args.at(-1), prompt);
  assert.equal(safeText('api_key=topsecret \u001b[2Jvisible'), 'api_key=[redacted] visible');
  const fakePrivateKeyBlock = ['-----BEGIN ', 'PRIVATE KEY-----\nsecret-material\n-----END ', 'PRIVATE KEY-----'].join('');
  assert.doesNotMatch(safeText(fakePrivateKeyBlock), /secret-material/);
  const fakeGitHubToken = ['ghp_', '123456789012345678901234567890123456'].join('');
  const fakeLiveToken = ['sk_', 'live_', '12345678901234567890'].join('');
  const fakeHuggingFaceToken = ['hf_', '12345678901234567890'].join('');
  assert.doesNotMatch(safeText(fakeGitHubToken), /123456789012345678901234567890123456/);
  assert.doesNotMatch(safeText(fakeLiveToken), /12345678901234567890/);
  assert.doesNotMatch(safeText(fakeHuggingFaceToken), /12345678901234567890/);
});
