'use strict';

const { redactSensitive } = require('./redaction');

const SUPPORTED_TASK_CAPABILITIES = new Set([
  'planning', 'code', 'testing', 'review', 'docs', 'frontend', 'solidity',
  'planner', 'repo_reader', 'coder', 'backend', 'smart_contract', 'test_author',
  'test_runner', 'reviewer', 'researcher', 'vision', 'reranker', 'embeddings', 'summarizer'
]);

const CAPABILITY_EQUIVALENTS = Object.freeze({
  planner: ['planning'],
  repo_reader: ['review', 'planning'],
  coder: ['code'],
  frontend: ['frontend', 'code'],
  backend: ['code'],
  smart_contract: ['solidity'],
  test_author: ['testing', 'code'],
  test_runner: ['testing'],
  reviewer: ['review'],
  researcher: ['planning', 'docs'],
  vision: ['vision'],
  reranker: ['rerank'],
  embeddings: ['embeddings'],
  summarizer: ['docs', 'planning']
});

const READ_ONLY_CAPABILITIES = new Set(['planning', 'review', 'repo_reader', 'reviewer', 'researcher', 'summarizer']);
const IMPLEMENTATION_CAPABILITIES = new Set(['code', 'docs', 'frontend', 'solidity', 'coder', 'backend', 'smart_contract', 'test_author']);
const ALLOWED_TOOLS = new Set(['list_files', 'read_file', 'write_file', 'local_test_runner', 'public_research', 'browser_read', 'vision', 'embedding', 'rerank']);
const SIDE_EFFECT_RISKS = ['none', 'workspace_write', 'external_unknown', 'irreversible'];

function safeString(value, max = 300) {
  return redactSensitive(String(value || '')).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeRelativePath(value) {
  const candidate = safeString(value, 240).replace(/\\/g, '/');
  if (!candidate || candidate.startsWith('/') || /^[a-zA-Z]:/.test(candidate) || candidate.split('/').some(part => part === '..')) return null;
  const normalized = candidate.replace(/^\.\//, '').replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return normalized && normalized !== '.' ? normalized : null;
}

function normalizeTaskContract(raw, { capability, mode, readOnly, dependencies } = {}) {
  const source = raw?.contract && typeof raw.contract === 'object' && !Array.isArray(raw.contract) ? raw.contract : raw || {};
  const acceptanceCriteria = Array.isArray(source.acceptanceCriteria)
    ? source.acceptanceCriteria.map(value => safeString(value, 300)).filter(Boolean).slice(0, 8) : [];
  const inputArtifacts = Array.isArray(source.inputArtifacts)
    ? source.inputArtifacts.map(value => safeString(value, 160)).filter(Boolean).slice(0, 32) : [];
  const fileOwnershipDomains = Array.isArray(source.fileOwnershipDomains)
    ? source.fileOwnershipDomains.map(value => safeString(value, 180)).filter(Boolean).slice(0, 16) : [];
  const allowedPaths = Array.isArray(source.allowedPaths)
    ? [...new Set(source.allowedPaths.map(safeRelativePath).filter(Boolean))].slice(0, 64) : [];
  const dependencyIds = [...new Set((Array.isArray(dependencies) ? dependencies : Array.isArray(source.dependencyIds) ? source.dependencyIds : [])
    .map(value => safeString(value, 120)).filter(value => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(value)))].slice(0, 64);
  const requestedTools = Array.isArray(source.requiredTools) ? source.requiredTools : [];
  const requiredTools = [...new Set(requestedTools.filter(value => ALLOWED_TOOLS.has(value)))].slice(0, 8);
  if (!requiredTools.length) requiredTools.push(...(readOnly === true || mode === 'plan' || READ_ONLY_CAPABILITIES.has(capability)
    ? ['list_files', 'read_file'] : ['list_files', 'read_file', 'write_file']));
  const schema = source.outputSchema;
  const outputSchema = typeof schema === 'string'
    ? safeString(schema, 120) || 'summary'
    : schema && typeof schema === 'object' && !Array.isArray(schema) && ['object', 'array', 'string', 'number', 'boolean'].includes(schema.type)
      ? { type: schema.type }
      : 'summary';
  const privacyClass = ['local-only', 'project-policy', 'remote-allowed', 'unknown'].includes(source.privacyClass)
    ? source.privacyClass : 'project-policy';
  const isReadOnly = readOnly === true || mode === 'plan' || READ_ONLY_CAPABILITIES.has(capability);
  const inferredRisk = isReadOnly ? 'none' : 'workspace_write';
  const requestedRisk = SIDE_EFFECT_RISKS.indexOf(source.sideEffectRisk);
  const minimumRisk = SIDE_EFFECT_RISKS.indexOf(inferredRisk);
  const sideEffectRisk = requestedRisk >= minimumRisk ? SIDE_EFFECT_RISKS[requestedRisk] : inferredRisk;
  const timeoutMs = Number.isInteger(source.timeoutMs) && source.timeoutMs >= 10000 && source.timeoutMs <= 20 * 60 * 1000 ? source.timeoutMs : null;
  const maxRetries = Number.isInteger(source.maxRetries) ? Math.max(0, Math.min(3, source.maxRetries)) : 0;
  return {
    inputArtifacts,
    dependencyIds,
    outputSchema,
    acceptanceCriteria,
    privacyClass,
    allowedPaths,
    requiredTools,
    sideEffectRisk,
    timeoutMs,
    maxRetries,
    fileOwnershipDomains,
    evidenceStatus: acceptanceCriteria.length ? 'planner-declared' : 'acceptance-criteria-missing'
  };
}

function providerCapabilitiesFor(capability) {
  return CAPABILITY_EQUIVALENTS[capability] || [capability];
}

module.exports = {
  ALLOWED_TOOLS,
  CAPABILITY_EQUIVALENTS,
  IMPLEMENTATION_CAPABILITIES,
  READ_ONLY_CAPABILITIES,
  SIDE_EFFECT_RISKS,
  SUPPORTED_TASK_CAPABILITIES,
  normalizeTaskContract,
  providerCapabilitiesFor,
  safeRelativePath
};
