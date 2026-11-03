'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TaskPlanner } = require('../../orchestrator/planner');
const { normalizeTaskContract } = require('../../orchestrator/task_contract');
const { selectProvider } = require('../../orchestrator/provider_registry');
const { serializeTask } = require('../../orchestrator/mission_store');

test('normalizes typed task contracts, rejects unsafe scopes and prevents write tasks declaring no side effects', () => {
  const contract = normalizeTaskContract({
    inputArtifacts: ['architecture.md'],
    outputSchema: { type: 'object', properties: { secret: 'ignored' } },
    acceptanceCriteria: ['Tests pass'],
    privacyClass: 'local-only',
    allowedPaths: ['src', 'src/index.js', '../outside', '/absolute', 'C:\\\\outside'],
    requiredTools: ['read_file', 'write_file', 'exec_shell'],
    timeoutMs: 120000,
    maxRetries: 9,
    sideEffectRisk: 'none',
    fileOwnershipDomains: ['src/']
  }, { capability: 'coder', mode: 'edit', dependencies: ['inspect'] });
  assert.deepEqual(contract.allowedPaths, ['src', 'src/index.js']);
  assert.deepEqual(contract.requiredTools, ['read_file', 'write_file']);
  assert.deepEqual(contract.dependencyIds, ['inspect']);
  assert.equal(contract.outputSchema.type, 'object');
  assert.equal(contract.sideEffectRisk, 'workspace_write');
  assert.equal(contract.maxRetries, 3);
  assert.equal(contract.privacyClass, 'local-only');
});

test('validated plans add contracts, enforce objective permissions and reject unnecessary read-only fan-out', () => {
  const planner = new TaskPlanner(process.cwd(), { fetchImpl: async () => { throw new Error('not expected'); } });
  const valid = planner._validateModelPlan({ tasks: [
    { id: 'inspect', title: 'Inspect code', capability: 'repo_reader', mode: 'edit', prompt: 'Read files.', dependencies: [] },
    { id: 'implement', title: 'Implement feature', capability: 'coder', mode: 'edit', prompt: 'Change source.', dependencies: ['inspect'], contract: { acceptanceCriteria: ['A check passes'], allowedPaths: ['src/'] } }
  ] }, 'Build the feature');
  assert.equal(valid[0].readOnly, true);
  assert.equal(valid[0].contract.sideEffectRisk, 'none');
  assert.deepEqual(valid[1].contract.dependencyIds, ['inspect']);
  assert.ok(valid[1].prompt.includes('TASK CONTRACT'));
  assert.throws(() => planner._validateModelPlan({ tasks: [
    { id: 'inspect', title: 'Inspect', capability: 'reviewer', mode: 'plan', prompt: 'Inspect', dependencies: [] },
    { id: 'plan', title: 'Plan', capability: 'planner', mode: 'plan', prompt: 'Plan', dependencies: ['inspect'] }
  ] }, 'Review only'), /1 to 1 tasks/);
});


test('broad planner makes one bounded repair attempt and validates the repaired DAG', async () => {
  let calls = 0;
  let repairPrompt = '';
  const planner = new TaskPlanner(process.cwd(), { env: {} });
  planner._localPlan = async prompt => {
    calls += 1;
    if (calls === 1) return { gateway: 'ollama', provider: 'ollama:test', rawContent: '{"tasks":[{"id":"bad"}]}', plan: { tasks: [{ id: 'same', title: 'Implement provider routing', capability: 'code', mode: 'edit', prompt: 'Implement provider routing.', dependencies: [] }, { id: 'same', title: 'Implement provider discovery', capability: 'code', mode: 'edit', prompt: 'Implement provider discovery.', dependencies: [] }] } };
    repairPrompt = prompt;
    return { gateway: 'ollama', provider: 'ollama:test', rawContent: 'valid', plan: { tasks: [
      { id: 'provider-routing', title: 'Implement provider routing', capability: 'code', mode: 'edit', prompt: 'Implement provider routing and model matching.', dependencies: [], contract: { acceptanceCriteria: ['Route provider tasks by capability.'] } }
    ] } };
  };
  const plan = await planner.createExecutionDAG('Build a production provider routing workflow with model matching, isolation, and verification.', {
    providers: [{ id: 'ollama', status: 'ready', model: 'test' }]
  });
  assert.equal(calls, 2, 'the planner may repair at most once');
  assert.equal(plan.planning.source, 'ollama:test');
  assert.equal(plan.planning.repairAttempts, 1);
  assert.equal(plan.tasks.length, 1);
  assert.match(repairPrompt, /VALIDATION FAILURE/);
  assert.match(repairPrompt, /UNTRUSTED PREVIOUS PLAN DATA/);
});

test('invalid broad plan after one repair falls back conservatively without claiming decomposition', async () => {
  let calls = 0;
  const planner = new TaskPlanner(process.cwd(), { env: {} });
  planner._localPlan = async () => {
    calls += 1;
    const invalid = { tasks: [{ id: 'off-topic', title: 'Write a weather poem', capability: 'code', mode: 'edit', prompt: 'Create a poem unrelated to the project.', dependencies: [] }] };
    return { gateway: 'ollama', provider: 'ollama:test', rawContent: JSON.stringify(invalid), plan: invalid };
  };
  const plan = await planner.createExecutionDAG('Build a production provider routing workflow with model matching, isolation, and verification.', {
    providers: [{ id: 'ollama', status: 'ready', model: 'test' }]
  });
  assert.equal(calls, 2);
  assert.equal(plan.planning.source, 'deterministic-fallback');
  assert.equal(plan.planning.repairAttempts, 1);
  assert.match(plan.planning.reason, /Intelligent decomposition did not succeed/);
  assert.equal(plan.tasks.length, 1);
});

test('planner rejects unrelated work, unsafe paths, and independently conflicting write ownership', () => {
  const planner = new TaskPlanner(process.cwd(), { env: {} });
  const objective = 'Build a production provider routing workflow and model discovery system.';
  assert.throws(() => planner._validateModelPlan({ tasks: [
    { id: 'poem', title: 'Write a weather poem', capability: 'code', mode: 'edit', prompt: 'Create an unrelated poem.', dependencies: [] }
  ] }, objective), /do not connect to the objective|unrelated to the objective/);

  assert.throws(() => planner._validateModelPlan({ tasks: [
    { id: 'secret-edit', title: 'Edit provider configuration', capability: 'code', mode: 'edit', prompt: 'Change provider configuration.', dependencies: [], contract: { allowedPaths: ['.env'], fileOwnershipDomains: ['.env'] } }
  ] }, objective), /unsafe or unauthorized file path/);

  const overlapping = { tasks: [
    { id: 'provider-api', title: 'Implement provider API routing', capability: 'code', mode: 'edit', prompt: 'Implement provider API routing.', dependencies: [], contract: { allowedPaths: ['src/provider.js'], fileOwnershipDomains: ['src/provider.js'] } },
    { id: 'model-router', title: 'Implement model routing', capability: 'code', mode: 'edit', prompt: 'Implement model routing for provider selection.', dependencies: [], contract: { allowedPaths: ['src/provider.js'], fileOwnershipDomains: ['src/provider.js'] } }
  ] };
  assert.throws(() => planner._validateModelPlan(overlapping, objective), /conflicting write ownership/);
});

test('parallel edit plans require explicit, disjoint file ownership and respect objective-authorized paths', () => {
  const planner = new TaskPlanner(process.cwd(), { env: {} });
  const objective = 'Build a production provider router with independent backend and frontend deliverables.';
  const missingOwnership = { tasks: [
    { id: 'backend', title: 'Implement provider backend', capability: 'backend', mode: 'edit', prompt: 'Implement the provider backend.', dependencies: [], contract: { allowedPaths: ['src/backend.js'] } },
    { id: 'frontend', title: 'Implement provider frontend', capability: 'frontend', mode: 'edit', prompt: 'Implement provider frontend controls.', dependencies: [], contract: { allowedPaths: ['src/frontend.js'] } }
  ] };
  assert.throws(() => planner._validateModelPlan(missingOwnership, objective), /explicit, non-empty file scopes and ownership domains/);

  const unauthorized = { tasks: [
    { id: 'readme', title: 'Update README', capability: 'docs', mode: 'edit', prompt: 'Update the requested README.', dependencies: [], contract: { allowedPaths: ['README.md'], fileOwnershipDomains: ['README.md'] } }
  ] };
  assert.throws(() => planner._validateModelPlan(unauthorized, 'Update only src/guide.md for provider onboarding.'), /outside the file paths explicitly authorized/);
});

test('routing hard-filters health, missing tools, task privacy, and zero-price-only candidates', () => {
  const eligibleFree = {
    id: 'free', status: 'ready', orchestratable: true, hosted: true, costClass: 'free-tier', free: true,
    freeEligibility: 'provider-documented-free-variant', capabilities: ['code'],
    toolCapabilities: ['list_files', 'read_file', 'write_file'], inferenceState: 'healthy'
  };
  const freeOnly = selectProvider({
    capability: 'coder', contract: { privacyClass: 'remote-allowed', requiredTools: ['read_file', 'write_file'] }
  }, [eligibleFree], { budgetMode: 'free-only', remoteWorkersAllowed: true });
  assert.equal(freeOnly.provider.id, 'free');
  assert.equal(freeOnly.explanation.candidates[0].eligible, true);

  const zeroPriceOnly = { ...eligibleFree, id: 'zero', freeEligibility: 'unknown', inferenceState: 'untested' };
  const denied = selectProvider({ capability: 'coder' }, [zeroPriceOnly], { budgetMode: 'free-only', remoteWorkersAllowed: true });
  assert.equal(denied.provider, null);
  assert.ok(denied.explanation.candidates[0].filter_reasons.includes('free-billing-evidence-not-sufficient'));

  const privateTask = selectProvider({ capability: 'coder', contract: { privacyClass: 'local-only' } }, [eligibleFree], { remoteWorkersAllowed: true });
  assert.equal(privateTask.provider, null);
  assert.ok(privateTask.explanation.candidates[0].filter_reasons.includes('task-contract-local-only'));

  const testTask = selectProvider({ capability: 'test_runner', contract: { requiredTools: ['local_test_runner'] } }, [eligibleFree], { remoteWorkersAllowed: true });
  assert.equal(testTask.provider, null);
  assert.ok(testTask.explanation.candidates[0].filter_reasons.includes('missing-required-tool-or-capability-evidence'));

  const unhealthy = selectProvider({ capability: 'coder' }, [{ ...eligibleFree, inferenceState: 'rate_limited' }], { remoteWorkersAllowed: true });
  assert.equal(unhealthy.provider, null);
  assert.ok(unhealthy.explanation.candidates[0].filter_reasons.includes('inference-health-rate_limited'));
});

test('task contract persistence omits prompts and sanitizes fields', () => {
  const token = 'sk-or-v1-abcdefghijklmnopqr';
  const saved = serializeTask({
    id: 'write-docs', title: 'Write docs', capability: 'coder', mode: 'edit',
    prompt: 'private source context', dependencies: ['inspect'], agent: 'free',
    contract: normalizeTaskContract({
      allowedPaths: ['docs/README.md', '../private'],
      acceptanceCriteria: ['No token ' + token]
    }, { capability: 'coder', mode: 'edit', dependencies: ['inspect'] })
  });
  assert.equal(saved.promptStored, false);
  assert.equal('prompt' in saved, false);
  assert.deepEqual(saved.contract.allowedPaths, ['docs/README.md']);
  assert.deepEqual(saved.contract.dependencyIds, ['inspect']);
  assert.doesNotMatch(JSON.stringify(saved), /abcdefghijklmnopqr/);
});
