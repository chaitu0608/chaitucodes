'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { redactSensitive } = require('./redaction');

const DURABLE_STATUS = Object.freeze({
  SUCCEEDED: 'COMPLETED',
  CANCELED: 'CANCELLED'
});
const ALLOWED_STATUS = new Set([
  'QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'BLOCKED'
]);

function hashText(value) {
  return createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function durableStatus(status) {
  const mapped = DURABLE_STATUS[status] || status || 'QUEUED';
  return ALLOWED_STATUS.has(mapped) ? mapped : 'FAILED';
}

function safeLabel(value, limit = 120) {
  return redactSensitive(String(value || '')).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function safeUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const output = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens']) {
    const number = Number(value[key]);
    if (Number.isFinite(number) && number >= 0) output[key] = number;
  }
  return Object.keys(output).length ? output : null;
}

function safeRoutingExplanation(value) {
  if (!value || typeof value !== 'object') return null;
  const safeId = input => safeLabel(input, 220) || null;
  const rawCandidates = Array.isArray(value.candidates) ? value.candidates : [];
  const selectedCandidate = rawCandidates.find(candidate => candidate.provider_id === value.selected_provider_id);
  const boundedCandidates = rawCandidates.slice(0, selectedCandidate && !rawCandidates.slice(0, 50).some(candidate => candidate.provider_id === value.selected_provider_id) ? 49 : 50);
  if (selectedCandidate && !boundedCandidates.some(candidate => candidate.provider_id === value.selected_provider_id)) boundedCandidates.push(selectedCandidate);
  const candidates = boundedCandidates.map(candidate => ({
    provider_id: safeId(candidate.provider_id),
    status: safeLabel(candidate.status, 40) || 'unknown',
    inference_state: safeLabel(candidate.inference_state, 40) || 'untested',
    cost_class: safeLabel(candidate.cost_class, 40) || 'unknown',
    preference_priority: ['P0', 'P1', 'P2'].includes(candidate.preference_priority) ? candidate.preference_priority : null,
    planned_load: Number.isInteger(candidate.planned_load) && candidate.planned_load >= 0 ? candidate.planned_load : 0,
    eligible: candidate.eligible === true,
    filter_reasons: Array.isArray(candidate.filter_reasons) ? candidate.filter_reasons.slice(0, 12).map(reason => safeLabel(reason, 80)) : []
  }));
  return {
    required_capability: safeLabel(value.required_capability, 80),
    budget_mode: ['configured-account', 'no-new-api-billing', 'free-only'].includes(value.budget_mode) ? value.budget_mode : 'unknown',
    confidential: value.confidential === true,
    remote_workers_allowed: value.remote_workers_allowed === true,
    candidates_considered: Number.isInteger(value.candidates_considered) ? Math.max(0, Math.min(100000, value.candidates_considered)) : candidates.length,
    candidate_assessment_truncated: value.candidate_assessment_truncated === true,
    selected_provider_id: safeId(value.selected_provider_id),
    selection_reason: safeLabel(value.selection_reason, 100),
    evidence_confidence: safeLabel(value.evidence_confidence, 60),
    candidates
  };
}

function safeTaskContract(value) {
  if (!value || typeof value !== 'object') return null;
  const strings = (items, max, count) => Array.isArray(items) ? items.map(item => safeLabel(item, max)).filter(Boolean).slice(0, count) : [];
  const paths = strings(value.allowedPaths, 240, 64).filter(item => !item.startsWith('/') && !/^[a-zA-Z]:/.test(item) && !item.split(/[\\/]/).includes('..'));
  const schema = typeof value.outputSchema === 'string' ? safeLabel(value.outputSchema, 120) : value.outputSchema && typeof value.outputSchema === 'object' && ['object', 'array', 'string', 'number', 'boolean'].includes(value.outputSchema.type) ? { type: value.outputSchema.type } : 'summary';
  return {
    inputArtifacts: strings(value.inputArtifacts, 160, 32), dependencyIds: strings(value.dependencyIds, 120, 64), outputSchema: schema,
    acceptanceCriteria: strings(value.acceptanceCriteria, 300, 8),
    privacyClass: ['local-only', 'project-policy', 'remote-allowed', 'unknown'].includes(value.privacyClass) ? value.privacyClass : 'unknown',
    allowedPaths: paths, requiredTools: strings(value.requiredTools, 40, 8),
    sideEffectRisk: ['none', 'workspace_write', 'external_unknown', 'irreversible'].includes(value.sideEffectRisk) ? value.sideEffectRisk : 'unknown',
    timeoutMs: Number.isInteger(value.timeoutMs) && value.timeoutMs >= 10000 && value.timeoutMs <= 20 * 60 * 1000 ? value.timeoutMs : null,
    maxRetries: Number.isInteger(value.maxRetries) ? Math.max(0, Math.min(3, value.maxRetries)) : 0,
    fileOwnershipDomains: strings(value.fileOwnershipDomains, 180, 16), evidenceStatus: safeLabel(value.evidenceStatus, 50) || 'unknown'
  };
}

function serializeTask(task, { persistPrompts = false } = {}) {
  const prompt = typeof task.prompt === 'string' ? task.prompt : '';
  const redactedPrompt = redactSensitive(prompt);
  const canPersistPrompt = persistPrompts && prompt.length <= 120000 && prompt === redactedPrompt;
  const attempts = Array.isArray(task.attempts) ? task.attempts.slice(-50).map((attempt, index, list) => ({
    provider: safeLabel(attempt.provider, 100) || null,
    startedAt: attempt.startedAt || null,
    finishedAt: attempt.finishedAt || (index === list.length - 1 && task.finishedAt ? task.finishedAt : null),
    status: attempt.status ? durableStatus(attempt.status) : index === list.length - 1 ? durableStatus(task.status) : 'COMPLETED',
    errorCode: attempt.errorCode || (index === list.length - 1 && task.error ? safeLabel(task.error.code || 'worker-failed', 80) : null)
  })) : [];
  const result = task.result && typeof task.result === 'object' ? {
    success: task.result.success === true,
    provider: safeLabel(task.result.provider || task.agent, 100) || null,
    model: safeLabel(task.result.model, 180) || null,
    usage: safeUsage(task.result.usage),
    filesWritten: Number.isInteger(task.result.filesWritten) ? task.result.filesWritten : null,
    outputHash: typeof task.result.output === 'string' ? hashText(task.result.output) : null,
    outputBytes: typeof task.result.output === 'string' ? Buffer.byteLength(task.result.output, 'utf8') : null,
    workspacePath: safeLabel(task.result.workspacePath, 2048) || null,
    baseWorkspacePath: safeLabel(task.result.baseWorkspacePath, 2048) || null,
    baseWorkspaceHash: safeLabel(task.result.baseWorkspaceHash, 128) || null,
    workspaceHash: safeLabel(task.result.workspaceHash, 128) || null,
    changedFiles: Array.isArray(task.result.changedFiles) ? task.result.changedFiles.slice(0, 500).map(file => safeLabel(file, 512)).filter(Boolean) : [],
    changed: task.result.changed === true
  } : null;

  return {
    id: safeLabel(task.id, 120),
    title: safeLabel(task.title, 160),
    capability: safeLabel(task.capability, 80),
    mode: safeLabel(task.mode, 40),
    readOnly: task.readOnly === true,
    dependencies: Array.isArray(task.dependencies) ? task.dependencies.map(id => safeLabel(id, 120)) : [],
    agent: safeLabel(task.agent, 120) || null,
    routingReason: safeLabel(task.routingReason, 240),
    routingExplanation: safeRoutingExplanation(task.routingExplanation),
    contract: safeTaskContract(task.contract),
    status: durableStatus(task.status),
    attempts,
    startedAt: task.startedAt || null,
    finishedAt: task.finishedAt || null,
    errorCode: task.error ? safeLabel(task.error.code || 'worker-failed', 80) : null,
    promptHash: hashText(prompt),
    promptStored: canPersistPrompt,
    ...(canPersistPrompt ? { prompt } : {}),
    result
  };
}

function validMissionId(id) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9-]{27,40}$/i.test(id);
}

class MissionStore {
  constructor({ stateDir = path.join(os.homedir(), '.chaitucodes', 'state') } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.missionsDir = path.join(this.stateDir, 'missions');
    fs.mkdirSync(this.missionsDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.stateDir, 0o700); } catch {}
    try { fs.chmodSync(this.missionsDir, 0o700); } catch {}
  }

  fileFor(id) {
    if (!validMissionId(id)) throw new Error('Invalid mission id.');
    return path.join(this.missionsDir, id + '.json');
  }

  create({ workspace, prompt, plan, options = {} }) {
    const id = randomUUID();
    const now = new Date().toISOString();
    const mission = {
      schemaVersion: 1,
      id,
      createdAt: now,
      updatedAt: now,
      owner: { pid: process.pid, host: os.hostname() },
      state: 'RUNNING',
      workspace: path.resolve(workspace),
      objectiveHash: hashText(prompt),
      planningSource: safeLabel(plan?.planning?.source || 'unknown', 100),
      options: {
        budgetMode: options.budgetMode || 'configured-account',
        confidential: options.confidential === true,
        remoteWorkers: options.remoteWorkers === true && options.confidential !== true,
        allowFreeApi: options.allowFreeApi === true && options.confidential !== true,
        concurrency: Number.isInteger(options.concurrency) ? options.concurrency : 3,
        globalConcurrency: Number.isInteger(options.globalConcurrency) ? options.globalConcurrency : 8,
        providerConcurrency: Number.isInteger(options.providerConcurrency) ? options.providerConcurrency : 2,
        isolatedWorkers: options.isolatedWorkers === true,
        persistPrompts: options.persistPrompts === true
      },
      tasks: (plan?.tasks || []).map(task => serializeTask({ ...task, status: 'QUEUED', attempts: [] }, options)),
      isolationRoot: null
    };
    this.save(mission);
    return mission;
  }

  save(mission) {
    if (!mission || !validMissionId(mission.id)) throw new Error('Invalid mission record.');
    mission.updatedAt = new Date().toISOString();
    mission.owner = { pid: process.pid, host: os.hostname() };
    const file = this.fileFor(mission.id);
    const temporary = file + '.tmp-' + process.pid + '-' + randomUUID();
    const payload = JSON.stringify(mission, null, 2) + '\n';
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, payload, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, file);
      try {
        const directory = fs.openSync(this.missionsDir, 'r');
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
      } catch {}
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch {}
      }
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
    try { fs.chmodSync(file, 0o600); } catch {}
    return mission;
  }

  checkpointTask(mission, task) {
    const index = mission.tasks.findIndex(item => item.id === task.id);
    const serialized = serializeTask(task, { persistPrompts: mission.options.persistPrompts === true });
    if (index < 0) mission.tasks.push(serialized);
    else mission.tasks[index] = serialized;
    if (task.status === 'RUNNING') mission.state = 'RUNNING';
    this.save(mission);
  }

  setState(mission, state) {
    mission.state = state;
    this.save(mission);
  }

  load(id, { recoverInterrupted = true } = {}) {
    const file = this.fileFor(id);
    let mission;
    try {
      mission = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error('Mission not found or its state file is unreadable: ' + id);
    }
    if (mission.schemaVersion !== 1 || mission.id !== id || !Array.isArray(mission.tasks)) {
      throw new Error('Mission state version is unsupported or invalid.');
    }
    if (recoverInterrupted) {
      let changed = false;
      for (const task of mission.tasks) {
        if (task.status !== 'RUNNING') continue;
        task.status = 'INTERRUPTED';
        task.finishedAt = new Date().toISOString();
        task.errorCode = 'process-interrupted';
        const last = task.attempts?.[task.attempts.length - 1];
        if (last) {
          last.status = 'INTERRUPTED';
          last.finishedAt = task.finishedAt;
          last.errorCode = 'process-interrupted';
        }
        changed = true;
      }
      if (changed || mission.state === 'RUNNING') {
        mission.state = 'INTERRUPTED';
        this.save(mission);
      }
    }
    return mission;
  }

  list() {
    return fs.readdirSync(this.missionsDir)
      .filter(name => /^[a-f0-9-]+\.json$/i.test(name))
      .map(name => {
        try {
          let mission = JSON.parse(fs.readFileSync(path.join(this.missionsDir, name), 'utf8'));
          if (mission.state === 'RUNNING' && mission.owner?.host === os.hostname()) {
            let alive = false;
            try { process.kill(Number(mission.owner.pid), 0); alive = true; } catch (error) { alive = error?.code === 'EPERM'; }
            if (!alive) mission = this.load(mission.id, { recoverInterrupted: true });
          }
          return {
            id: mission.id,
            createdAt: mission.createdAt,
            updatedAt: mission.updatedAt,
            state: mission.state,
            workspace: mission.workspace,
            taskCount: Array.isArray(mission.tasks) ? mission.tasks.length : 0,
            completedCount: Array.isArray(mission.tasks) ? mission.tasks.filter(task => task.status === 'COMPLETED').length : 0
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
}

module.exports = { MissionStore, serializeTask, durableStatus, hashText, safeRoutingExplanation, safeTaskContract, validMissionId };
