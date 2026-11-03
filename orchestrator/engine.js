'use strict';

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { TaskPlanner, CAPABILITIES } = require('./planner');
const { DAGScheduler } = require('./scheduler');
const { probeProviders, selectProvider, freeTierEvidence } = require('./provider_registry');
const { runWorker } = require('./worker_runner');
const { discoverGateways, modelWorkerRecords } = require('./model_catalog');
const { TelemetryTUI, safeText } = require('./telemetry_tui');
const { AutoLogger } = require('./auto_logger');
const { MissionStore } = require('./mission_store');
const { LeaseManager } = require('./lease_manager');
const { WorkspaceIsolator } = require('./workspace_isolator');
const { ModelRegistry, evaluateFreshness } = require('./model_registry');
const { normalizeTaskContract } = require('./task_contract');

const BUDGET_RANK = { 'configured-account': 0, 'no-new-api-billing': 1, 'free-only': 2 };

function stricterBudget(first, second) {
  const a = BUDGET_RANK[first] ?? 0;
  const b = BUDGET_RANK[second] ?? 0;
  return a >= b ? first : second;
}

function runtimeStatus(status) {
  return ({
    COMPLETED: 'SUCCEEDED',
    CANCELLED: 'CANCELED',
    RUNNING: 'INTERRUPTED'
  })[status] || status || 'QUEUED';
}

function restoreResult(result) {
  if (!result) return undefined;
  return {
    success: result.success === true,
    provider: result.provider || null,
    model: result.model || null,
    usage: result.usage || null,
    filesWritten: Number.isInteger(result.filesWritten) ? result.filesWritten : 0,
    workspacePath: result.workspacePath || null,
    baseWorkspacePath: result.baseWorkspacePath || null,
    baseWorkspaceHash: result.baseWorkspaceHash || null,
    workspaceHash: result.workspaceHash || null,
    changedFiles: Array.isArray(result.changedFiles) ? result.changedFiles : [],
    changed: result.changed === true
  };
}

class OrchestrationEngine {
  constructor(workspaceDir = process.cwd(), {
    env = process.env,
    fetchImpl = globalThis.fetch,
    stateDir,
    missionStore,
    providerProbe = probeProviders,
    workerRunner = runWorker,
    planner
  } = {}) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.env = env;
    this.fetchImpl = fetchImpl;
    const home = env.HOME || os.homedir();
    this.stateDir = path.resolve(stateDir || env.CHAITUCODES_STATE_DIR || path.join(home, '.chaitucodes', 'state'));
    this.missionStore = missionStore || new MissionStore({ stateDir: this.stateDir });
    this.providerProbe = providerProbe;
    this.workerRunner = workerRunner;
    this.planner = planner || new TaskPlanner(this.workspaceDir, { env, fetchImpl });
    this.logger = new AutoLogger(this.workspaceDir);
  }

  globalConcurrency(options) {
    const configured = Number(options.globalConcurrency ?? this.env.CHAITUCODES_GLOBAL_CONCURRENCY ?? 8);
    if (!Number.isInteger(configured) || configured < 1 || configured > 32) {
      throw new Error('Global concurrency must be an integer from 1 to 32.');
    }
    return configured;
  }

  providerConcurrency(options) {
    const configured = Number(options.providerConcurrency ?? this.env.CHAITUCODES_PROVIDER_CONCURRENCY ?? 2);
    if (!Number.isInteger(configured) || configured < 1 || configured > 8) {
      throw new Error('Provider concurrency must be an integer from 1 to 8.');
    }
    return configured;
  }

  applyModelHealth(gateways, workers, confidential) {
    let snapshot = null;
    try { snapshot = evaluateFreshness(new ModelRegistry({ stateDir: this.stateDir, confidential }).load()); } catch {}
    const records = new Map((snapshot?.records || []).map(record => [record.endpoint_id, record]));
    for (const worker of workers) {
      const record = records.get(`${worker.gatewayId}:${worker.modelId}`);
      if (!record || record.catalog_status !== 'listed') continue;
      worker.inferenceState = record.inference_state || 'untested';
      worker.lastSuccessAt = record.last_success_at || null;
      worker.latencyMsP50 = record.latency_ms_p50 ?? null;
      worker.latencyMsP95 = record.latency_ms_p95 ?? null;
      worker.taskProfiles = record.task_profiles || {};
      worker.quotaMetadata = record.quota_metadata || null;
      worker.healthEvidenceAt = record.last_checked_at || record.last_success_at || null;
      worker.freeEligibility = record.billing_eligibility === 'provider_documented_free_variant' ? 'provider-documented-free-variant' : worker.freeEligibility;
    }
    return gateways;
  }

  async discoverProviders(options) {
    const confidential = options.confidential === true;
    const remoteWorkers = options.remoteWorkers === true && !confidential;
    const budgetMode = options.budgetMode || 'configured-account';
    let providers = await this.providerProbe({ env: this.env, home: this.env.HOME, fetchImpl: this.fetchImpl });
    if (confidential) providers = providers.filter(provider => provider.costClass === 'local');

    if (remoteWorkers && budgetMode !== 'no-new-api-billing') {
      const gateways = await discoverGateways({ env: this.env, fetchImpl: this.fetchImpl, includeUnconfigured: false });
      const modelWorkers = modelWorkerRecords(gateways);
      try { new ModelRegistry({ stateDir: this.stateDir, confidential: false }).syncFromGateways(gateways, { confidential: false }); }
      catch (error) { console.warn('Model catalogue health storage is unavailable; live provider discovery can continue without persisted evidence: ' + safeText(error.message || error).slice(0, 160)); }
      this.applyModelHealth(gateways, modelWorkers, false);
      const eligibleModelWorkers = modelWorkers.filter(provider => budgetMode !== 'free-only' || freeTierEvidence(provider));
      const workerCounts = eligibleModelWorkers.reduce((counts, worker) => counts.set(worker.gatewayId, (counts.get(worker.gatewayId) || 0) + 1), new Map());
      const gatewayRows = gateways.map(gateway => ({
        id: 'catalog:' + gateway.id,
        label: gateway.label,
        mode: 'catalog',
        kind: 'gateway-catalog',
        status: gateway.status === 'available' ? 'available' : gateway.status,
        configured: gateway.configured === true,
        orchestratable: false,
        costClass: gateway.costClass,
        privacy: gateway.privacy,
        version: (gateway.models?.length || 0) + ' models · ' + (workerCounts.get(gateway.id) || 0) + ' tool workers'
      }));
      providers = [...providers, ...gatewayRows, ...eligibleModelWorkers];
      console.warn('Remote model workers are enabled. When selected, prompts and requested file contents can be sent to the listed gateway/provider. The API worker has workspace file tools only; no shell or test runner.');
    } else if (confidential || this.env.VLLM_BASE_URL) {
      const gateways = await discoverGateways({ env: this.env, fetchImpl: this.fetchImpl, includeUnconfigured: false, localOnly: true });
      const modelWorkers = modelWorkerRecords(gateways);
      try { new ModelRegistry({ stateDir: this.stateDir, confidential: true }).syncFromGateways(gateways, { confidential: true }); }
      catch (error) { console.warn('Local model catalogue storage is unavailable; local provider discovery can continue without persisted evidence: ' + safeText(error.message || error).slice(0, 160)); }
      this.applyModelHealth(gateways, modelWorkers, true);
      const gatewayRows = gateways.map(gateway => ({
        id: 'catalog:' + gateway.id, label: gateway.label, mode: 'catalog', kind: 'gateway-catalog',
        status: gateway.status === 'available' ? 'available' : gateway.status, configured: gateway.configured === true,
        orchestratable: false, costClass: gateway.costClass, privacy: gateway.privacy,
        version: (gateway.models?.length || 0) + ' models · ' + modelWorkers.filter(worker => worker.gatewayId === gateway.id).length + ' tool workers'
      }));
      providers = [...providers, ...gatewayRows, ...modelWorkers];
    }
    return providers;
  }

  routeTasks(tasks, providers, options, loads = new Map()) {
    for (const task of tasks) {
      const routing = selectProvider(task, providers, {
        budgetMode: options.budgetMode || 'configured-account',
        preferred: options.preferredProviders || [],
        providerLoads: loads,
        confidential: options.confidential === true,
        remoteWorkersAllowed: options.remoteWorkers === true
      });
      task.agent = routing.provider?.id || null;
      task.routingReason = routing.reason;
      task.routingExplanation = routing.explanation;
      if (routing.provider) loads.set(routing.provider.id, (loads.get(routing.provider.id) || 0) + 1);
    }
  }

  async runPipeline(userPrompt, options = {}) {
    const prompt = String(userPrompt || '').trim();
    if (!prompt) throw new Error('Enter an objective before starting orchestration.');
    const confidential = options.confidential === true;
    const safeOptions = {
      ...options,
      confidential,
      remoteWorkers: options.remoteWorkers === true && !confidential,
      allowFreeApi: options.allowFreeApi === true && !confidential,
      budgetMode: options.budgetMode || 'configured-account',
      globalConcurrency: this.globalConcurrency(options),
      providerConcurrency: this.providerConcurrency(options)
    };
    const providers = await this.discoverProviders(safeOptions);
    if (safeOptions.allowFreeApi && !confidential && !this.env.OPENROUTER_API_KEY) {
      console.warn('Free planning is using Kilo Auto Free. Kilo may send project metadata to upstream providers that log prompts and outputs.');
    }
    const plan = await this.planner.createExecutionDAG(prompt, {
      providers,
      allowFreeApi: safeOptions.allowFreeApi,
      budgetMode: safeOptions.budgetMode
    });
    this.routeTasks(plan.tasks, providers, safeOptions);
    const mission = this.missionStore.create({
      workspace: this.workspaceDir,
      prompt,
      plan,
      options: safeOptions
    });
    if (safeOptions.simulated === true) {
      mission.options.simulated = true;
      this.missionStore.save(mission);
    }
    const coordinator = new LeaseManager({ stateDir: this.stateDir, globalConcurrency: safeOptions.globalConcurrency });
    let missionLease;
    try {
      missionLease = await coordinator.acquireMission(mission.id);
    } catch (error) {
      mission.state = 'NEEDS_ATTENTION';
      this.missionStore.save(mission);
      throw error;
    }
    return this.executeMission(mission, plan, providers, safeOptions, coordinator, missionLease, null);
  }

  async resumeMission(missionId, options = {}) {
    const beforeRecovery = this.missionStore.load(missionId, { recoverInterrupted: false });
    if (beforeRecovery.options.simulated === true) {
      throw new Error('Simulated demo missions are disposable and cannot resume as live work. Run `chaitucodes demo` to start another labeled simulation.');
    }
    const confidential = beforeRecovery.options.confidential === true || options.confidential === true;
    const savedGlobal = Number(beforeRecovery.options.globalConcurrency) || 8;
    const requestedGlobal = options.globalConcurrency === undefined ? savedGlobal : this.globalConcurrency(options);
    const savedProvider = Number(beforeRecovery.options.providerConcurrency) || 2;
    const requestedProvider = options.providerConcurrency === undefined ? savedProvider : this.providerConcurrency(options);
    const safeOptions = {
      ...options,
      confidential,
      remoteWorkers: options.remoteWorkers === true && !confidential,
      allowFreeApi: options.allowFreeApi === true && !confidential,
      budgetMode: stricterBudget(beforeRecovery.options.budgetMode, options.budgetMode || beforeRecovery.options.budgetMode),
      concurrency: Math.min(
        Number(beforeRecovery.options.concurrency) || 3,
        Number.isInteger(options.concurrency) ? options.concurrency : Number(beforeRecovery.options.concurrency) || 3
      ),
      globalConcurrency: Math.min(savedGlobal, requestedGlobal),
      providerConcurrency: Math.min(savedProvider, requestedProvider),
      isolatedWorkers: beforeRecovery.options.isolatedWorkers === true || options.isolatedWorkers === true,
      persistPrompts: beforeRecovery.options.persistPrompts === true
    };
    const coordinator = new LeaseManager({ stateDir: this.stateDir, globalConcurrency: safeOptions.globalConcurrency });
    const missionLease = await coordinator.acquireMission(missionId);
    try {
      const mission = this.missionStore.load(missionId, { recoverInterrupted: true });
      if (!fsDirectoryExists(mission.workspace)) throw new Error('The mission workspace no longer exists: ' + mission.workspace);
      this.workspaceDir = path.resolve(mission.workspace);
      this.logger = new AutoLogger(this.workspaceDir);
      const overrides = options.promptOverrides && typeof options.promptOverrides === 'object' ? options.promptOverrides : {};
      const tasks = mission.tasks.map(saved => {
        const prompt = saved.promptStored ? saved.prompt : overrides[saved.id];
        return {
          id: saved.id,
          title: saved.title,
          capability: saved.capability,
          mode: saved.mode,
          readOnly: saved.readOnly,
          dependencies: [...(saved.dependencies || [])],
          agent: saved.agent,
          routingReason: saved.routingReason,
          routingExplanation: saved.routingExplanation,
          contract: normalizeTaskContract(saved.contract, { capability: saved.capability, mode: saved.mode, readOnly: saved.readOnly, dependencies: saved.dependencies }),
          prompt: typeof prompt === 'string' ? prompt : '',
          attempts: [...(saved.attempts || [])].map(attempt => ({
            provider: attempt.provider,
            startedAt: attempt.startedAt,
            finishedAt: attempt.finishedAt,
            status: runtimeStatus(attempt.status),
            errorCode: attempt.errorCode || null
          })),
          result: restoreResult(saved.result),
          startedAt: saved.startedAt,
          finishedAt: saved.finishedAt,
          error: saved.errorCode || null
        };
      });
      const needsPrompt = tasks.filter(task => runtimeStatus(mission.tasks.find(saved => saved.id === task.id)?.status) !== 'SUCCEEDED' && !task.prompt.trim());
      for (const task of needsPrompt) {
        if (typeof options.promptForTask !== 'function') {
          throw new Error('Prompts were not stored for this mission. Re-enter prompts for unfinished tasks in a terminal, or start future runs with --persist-prompts. Missing: ' + needsPrompt.map(item => item.id).join(', '));
        }
        const entered = await options.promptForTask(task);
        if (typeof entered !== 'string' || !entered.trim()) {
          throw new Error('A prompt is required to resume task ' + task.id + '. No tasks were restarted.');
        }
        task.prompt = entered.trim();
      }
      const providers = await this.discoverProviders(safeOptions);
      const plan = { tasks, planning: { source: mission.planningSource || 'restored mission' } };
      const initialStates = Object.fromEntries(mission.tasks.map(saved => [saved.id, {
        status: runtimeStatus(saved.status),
        attempts: (saved.attempts || []).map(attempt => ({
          provider: attempt.provider,
          startedAt: attempt.startedAt,
          finishedAt: attempt.finishedAt,
          status: runtimeStatus(attempt.status),
          errorCode: attempt.errorCode || null
        })),
        startedAt: saved.startedAt,
        finishedAt: saved.finishedAt,
        result: restoreResult(saved.result),
        error: saved.errorCode || null,
        detail: saved.status === 'INTERRUPTED' ? 'Interrupted by a previous process; not retried automatically.' : ''
      }]));
      mission.options = {
        ...mission.options,
        budgetMode: safeOptions.budgetMode,
        confidential: safeOptions.confidential,
        remoteWorkers: safeOptions.remoteWorkers,
        allowFreeApi: safeOptions.allowFreeApi,
        concurrency: safeOptions.concurrency,
        globalConcurrency: safeOptions.globalConcurrency,
        providerConcurrency: safeOptions.providerConcurrency,
        isolatedWorkers: safeOptions.isolatedWorkers
      };
      this.missionStore.save(mission);
      return await this.executeMission(mission, plan, providers, safeOptions, coordinator, missionLease, initialStates);
    } catch (error) {
      await missionLease.release();
      throw error;
    }
  }

  async executeMission(mission, plan, providers, options, coordinator, missionLease, initialStates) {
    const dirtyBefore = this.getChangedFilesList();
    let isolator = null;
    try {
      if (options.isolatedWorkers) {
        isolator = this.workspaceIsolator || new WorkspaceIsolator({ stateDir: this.stateDir });
        const snapshot = isolator.initialize(mission.id, this.workspaceDir);
        mission.isolationRoot = snapshot.root;
        mission.baseWorkspacePath = snapshot.base;
        this.missionStore.save(mission);
        console.log('Isolated worker mode: each task uses a private workspace; changes are saved for review and never merged automatically.');
      }
      const defaultTimeoutMs = Number.isInteger(options.taskTimeoutMs) ? options.taskTimeoutMs : 20 * 60 * 1000;
      for (const task of plan.tasks) {
        if (task.agent) continue;
        const selected = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account', confidential: options.confidential === true, remoteWorkersAllowed: options.remoteWorkers === true });
        task.agent = selected.provider?.id || null;
        task.routingReason = selected.reason;
        task.routingExplanation = selected.explanation;
      }
      const scheduler = new DAGScheduler({
        concurrency: Number.isInteger(options.concurrency) ? Math.max(1, Math.min(options.concurrency, 8)) : 3,
        providerConcurrency: Number.isInteger(options.providerConcurrency) ? options.providerConcurrency : 2,
        providerKeyForAgent: agent => {
          const provider = providers.find(item => item.id === agent);
          return provider?.gatewayId || provider?.id || agent;
        },
        maxConcurrentWrites: options.isolatedWorkers ? 8 : 1,
        allowConcurrentWrites: options.isolatedWorkers === true,
        defaultTimeoutMs
      });
      const missionController = options.missionController && typeof options.missionController.onReady === 'function'
        ? options.missionController : null;
      const embedded = Boolean(missionController && process.stdin.isTTY && process.stdout.isTTY);
      const tui = new TelemetryTUI('Mission ' + mission.id, {
        embedded,
        onUpdate: missionController?.onUpdate
      });
      tui.setTasks(plan.tasks);
      const interactive = !missionController && options.dashboard !== false && process.stdin.isTTY && process.stdout.isTTY;
      const onAddTask = async ({ title, prompt, capability }) => {
        if (!CAPABILITIES.has(capability)) throw new Error('Pick a supported task capability.');
        const task = {
          id: 'custom-' + randomUUID().slice(0, 8),
          title,
          prompt,
          capability,
          mode: capability === 'review' || capability === 'planning' ? 'plan' : 'edit',
          readOnly: capability === 'review' || capability === 'planning',
          dependencies: [],
          contract: normalizeTaskContract({}, { capability, mode: capability === 'review' || capability === 'planning' ? 'plan' : 'edit', readOnly: capability === 'review' || capability === 'planning', dependencies: [] })
        };
        const selected = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account', confidential: options.confidential === true, remoteWorkersAllowed: options.remoteWorkers === true });
        task.agent = selected.provider?.id || null;
        task.routingReason = selected.reason;
        task.routingExplanation = selected.explanation;
        this.missionStore.checkpointTask(mission, task);
        return task;
      };
      const viewMission = {
        id: mission.id,
        objective: options.missionObjective || '',
        planningSource: mission.planningSource,
        baseWorkspacePath: mission.baseWorkspacePath,
        isolationRoot: mission.isolationRoot
      };
      const attachTui = () => tui.attach(scheduler, providers, {
        budgetMode: options.budgetMode,
        remoteWorkers: options.remoteWorkers,
        confidential: options.confidential,
        globalConcurrency: options.globalConcurrency || 8,
        providerConcurrency: options.providerConcurrency || 2,
        capacityProvider: () => coordinator.snapshot(),
        mission: viewMission,
        simulated: options.simulated === true,
        onAddTask,
        onUpdate: missionController?.onUpdate
      });

      if (interactive) {
        attachTui();
        tui.setPhase('PLAN READY · ' + (plan.planning?.source || 'restored mission'));
        tui.start();
      } else if (missionController) {
        attachTui();
        tui.setPhase('PLAN READY · ' + (plan.planning?.source || 'restored mission'));
        missionController.onReady({ tui, scheduler, providers, mission, plan, onAddTask });
        if (embedded) tui.startEmbedded();
      }

      const worker = async (task, context) => {
        const routing = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account', confidential: options.confidential === true, remoteWorkersAllowed: options.remoteWorkers === true });
        const provider = routing.provider;
        if (!provider) return { success: false, error: task.routingReason || routing.reason || 'No compatible provider is available.' };
        const waitingAt = new Date().toISOString();
        context.emit('worker-waiting', { provider: provider.id, waitingAt });
        let lease = null;
        let workerStarted = false;
        let workspaceLease = null;
        try {
          lease = await coordinator.acquireWorker(context.signal, {
            providerId: provider.gatewayId || provider.id,
            providerConcurrency: options.providerConcurrency || 2
          });
          if (!options.isolatedWorkers && task.readOnly !== true) {
            workspaceLease = await coordinator.acquireWorkspaceWrite(this.workspaceDir, context.signal);
          }
          let workerWorkspace = this.workspaceDir;
          let isolation = null;
          if (options.isolatedWorkers) {
            const current = new Map(scheduler.getSnapshot().map(item => [item.id, item]));
            const dependencies = (task.dependencies || []).map(id => current.get(id)).filter(Boolean);
            isolation = isolator.createTaskWorkspace(mission.id, task, dependencies, mission.baseWorkspacePath);
            workerWorkspace = isolation.workspacePath;
          }
          const startedAt = new Date().toISOString();
          const startedAtMs = Date.now();
          context.emit('worker-start', {
            provider: provider.id,
            model: provider.modelId || provider.model || null,
            executionMode: options.simulated === true ? 'simulated' : 'live',
            startedAt,
            workspaceDir: workerWorkspace
          });
          workerStarted = true;
          const result = await this.workerRunner(task, provider, workerWorkspace, {
            signal: context.signal,
            env: this.env,
            fetchImpl: this.fetchImpl,
            timeoutMs: Number.isInteger(task.contract?.timeoutMs) ? task.contract.timeoutMs : Number.isInteger(task.timeoutMs) ? task.timeoutMs : defaultTimeoutMs,
            emit: context.emit,
            onChildProcess: pid => {
              lease.trackProcess(pid);
              workspaceLease?.trackProcess(pid);
              context.emit('worker-process', {
                provider: provider.id,
                pid,
                model: provider.modelId || provider.model || null,
                executionMode: options.simulated === true ? 'simulated' : 'live',
                workspaceDir: workerWorkspace
              });
            }
          });
          if (provider.kind === 'api-model' && options.simulated !== true) {
            try {
              const evidence = await new ModelRegistry({ stateDir: this.stateDir, confidential: options.confidential === true }).recordExecutionEvidence({
                provider: provider.gatewayId,
                modelId: provider.modelId,
                capability: task.capability,
                success: result?.success === true,
                latencyMs: Date.now() - startedAtMs,
                toolCalls: result?.toolCalls || 0,
                errorState: /\b401\b|unauthori[sz]ed/i.test(result?.error || '') ? 'auth_failed'
                  : /\b402\b|insufficient balance/i.test(result?.error || '') ? 'insufficient_balance'
                    : /\b429\b|rate.?limit/i.test(result?.error || '') ? 'rate_limited'
                      : /timed? ?out|timeout/i.test(result?.error || '') ? 'timeout'
                        : /\b404\b|unsupported model/i.test(result?.error || '') ? 'unsupported'
                          : 'error'
              });
              if (evidence.recorded) {
                provider.inferenceState = evidence.inference_state;
                context.emit('worker-evidence', { provider: provider.id, model: provider.modelId, capability: task.capability, state: evidence.inference_state, latencyMs: Date.now() - startedAtMs });
              }
            } catch (error) {
              context.emit('worker-evidence-warning', { provider: provider.id, message: safeText(error.message || error).slice(0, 160) });
            }
          }
          if (isolation) {
            const finalWorkspace = isolator.finishTaskWorkspace(isolation.workspacePath, isolation.baseHash, isolation.baseWorkspacePath);
            return { ...result, ...finalWorkspace };
          }
          return result;
        } finally {
          if (workspaceLease) await workspaceLease.release();
          if (lease) await lease.release();
          context.emit('worker-end', { provider: provider.id, finishedAt: new Date().toISOString(), started: workerStarted });
        }
      };

      scheduler.on('task', task => {
        this.missionStore.checkpointTask(mission, task);
        scheduler.emit('checkpoint', { taskId: task.id, savedAt: mission.updatedAt });
      });
      scheduler.on('run', event => {
        const state = event.state === 'FINISHED'
          ? 'NEEDS_ATTENTION'
          : event.state === 'IDLE' || event.state === 'PAUSED'
            ? 'PAUSED'
            : event.state === 'CANCELING'
              ? 'CANCELLED'
              : 'RUNNING';
        mission.state = state;
        this.missionStore.save(mission);
        scheduler.emit('checkpoint', { savedAt: mission.updatedAt });
      });
      const states = initialStates || (plan.tasks.some(task => task.initialStatus) ?
        Object.fromEntries(plan.tasks.filter(task => task.initialStatus).map(task => [task.id, { status: task.initialStatus }])) : null);
      const runPromise = scheduler.start(plan.tasks, worker, {
        paused: interactive || embedded,
        holdOpen: interactive || embedded,
        initialStates: states
      });
      if (missionController) missionController.onUpdate?.();

      try {
        const tasks = await runPromise;
        const allCompleted = tasks.every(task => task.status === 'SUCCEEDED');
        mission.state = allCompleted ? 'COMPLETED' : tasks.some(task => task.status === 'INTERRUPTED') ? 'INTERRUPTED' : 'NEEDS_ATTENTION';
        this.missionStore.save(mission);
        const successful = tasks.filter(task => task.status === 'SUCCEEDED');
        const failed = tasks.filter(task => ['FAILED', 'BLOCKED', 'CANCELED', 'INTERRUPTED'].includes(task.status));
        const agentsUsed = [...new Set(tasks.filter(task => task.startedAt && task.agent).map(task =>
          task.result?.model ? task.agent + ' (' + task.result.model + ')' : task.agent))];
        const filesAfter = this.getChangedFilesList();
        const filesChanged = dirtyBefore.length
          ? [...filesAfter.filter(file => !dirtyBefore.includes(file)), ...(filesAfter.length ? ['pre-existing workspace changes present'] : [])]
          : filesAfter;
        const verification = tasks.filter(task => task.capability === 'testing')
          .map(task => task.title + ': ' + task.status);

        try {
          this.logger.logRun({
            taskDescription: options.persistPrompts ? safeText(plan.objective || 'Mission ' + mission.id) : '[mission ' + mission.id + ']',
            agentsUsed,
            filesChanged,
            reviewNotes: 'Orchestration ' + (failed.length ? 'finished with failures' : 'finished') + '; ' + (verification.join('; ') || 'no dedicated test task')
          });
        } catch (error) {
          console.warn('Could not append AI usage log: ' + safeText(error.message || error));
        }

        if (!embedded) {
          console.log('');
          console.log('Mission ID: ' + mission.id + ' · state: ' + mission.state);
          if (failed.length === 0 && successful.length === tasks.length) {
            console.log('\x1b[32m✔ All planned tasks reported success.\x1b[0m');
          } else {
            console.log('\x1b[33m⚠ ' + successful.length + '/' + tasks.length + ' tasks succeeded; ' + failed.length + ' failed, blocked, cancelled, or interrupted.\x1b[0m');
          }
          for (const task of tasks) {
            const mark = task.status === 'SUCCEEDED' ? '✔' : task.status === 'FAILED' ? '✖' : task.status === 'BLOCKED' ? '⊘' : task.status === 'INTERRUPTED' ? '↻' : '■';
            const modelIdentity = task.result?.model ? ' → ' + task.result.model : '';
            console.log('  ' + mark + ' ' + task.title + ' — ' + task.status + (task.agent ? ' [' + task.agent + modelIdentity + ']' : ''));
            if (task.result?.workspacePath) {
              console.log('    Isolated workspace: ' + task.result.workspacePath + (task.result.changed ? ' · changes saved, not merged' : ' · no content changes'));
            }
            if (task.error || task.detail && task.status !== 'SUCCEEDED') console.log('    ' + safeText(task.error || task.detail).slice(0, 220));
          }
          if (plan.planning?.reason) console.log('\nPlanner note: ' + safeText(plan.planning.reason));
        }
        return { success: failed.length === 0 && successful.length === tasks.length, plan, providers, tasks, missionId: mission.id, missionState: mission.state };
      } finally {
        if (interactive || missionController) tui.stop();
      }
    } finally {
      await missionLease.release();
    }
  }

  getChangedFilesList() {
    try {
      const out = execFileSync('git', ['-C', this.workspaceDir, 'status', '--porcelain'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
      });
      return out.split('\n').filter(Boolean).map(line => line.slice(3).trim());
    } catch {
      return [];
    }
  }
}

function fsDirectoryExists(target) {
  try { return require('node:fs').statSync(target).isDirectory(); } catch { return false; }
}

module.exports = { OrchestrationEngine, runtimeStatus, stricterBudget };
