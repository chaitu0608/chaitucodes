'use strict';

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { TaskPlanner, CAPABILITIES } = require('./planner');
const { DAGScheduler } = require('./scheduler');
const { probeProviders, selectProvider } = require('./provider_registry');
const { runWorker } = require('./worker_runner');
const { discoverGateways, modelWorkerRecords } = require('./model_catalog');
const { TelemetryTUI, safeText } = require('./telemetry_tui');
const { AutoLogger } = require('./auto_logger');
const { MissionStore } = require('./mission_store');
const { LeaseManager } = require('./lease_manager');
const { WorkspaceIsolator } = require('./workspace_isolator');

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
    workspaceHash: result.workspaceHash || null,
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
    this.stateDir = path.resolve(stateDir || path.join(home, '.chaitucodes', 'state'));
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

  async discoverProviders(options) {
    const confidential = options.confidential === true;
    const remoteWorkers = options.remoteWorkers === true && !confidential;
    const budgetMode = options.budgetMode || 'configured-account';
    let providers = await this.providerProbe({ env: this.env, home: this.env.HOME, fetchImpl: this.fetchImpl });
    if (confidential) providers = providers.filter(provider => provider.costClass === 'local');

    if (remoteWorkers && budgetMode !== 'no-new-api-billing') {
      const gateways = await discoverGateways({ env: this.env, fetchImpl: this.fetchImpl, includeUnconfigured: false });
      const modelWorkers = modelWorkerRecords(gateways).filter(provider =>
        budgetMode !== 'free-only' || provider.costClass === 'local' || (provider.free === true && provider.costClass === 'free-tier'));
      const workerCounts = modelWorkers.reduce((counts, worker) => counts.set(worker.gatewayId, (counts.get(worker.gatewayId) || 0) + 1), new Map());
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
      providers = [...providers, ...gatewayRows, ...modelWorkers];
      console.warn('Remote model workers are enabled. When selected, prompts and requested file contents can be sent to the listed gateway/provider. The API worker has workspace file tools only; no shell or test runner.');
    } else if (confidential || this.env.VLLM_BASE_URL) {
      const gateways = await discoverGateways({ env: this.env, fetchImpl: this.fetchImpl, includeUnconfigured: false, localOnly: true });
      const modelWorkers = modelWorkerRecords(gateways);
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
        providerLoads: loads
      });
      task.agent = routing.provider?.id || null;
      task.routingReason = routing.reason;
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
      globalConcurrency: this.globalConcurrency(options)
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
    const confidential = beforeRecovery.options.confidential === true || options.confidential === true;
    const savedGlobal = Number(beforeRecovery.options.globalConcurrency) || 8;
    const requestedGlobal = options.globalConcurrency === undefined ? savedGlobal : this.globalConcurrency(options);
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
        const selected = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account' });
        task.agent = selected.provider?.id || null;
        task.routingReason = selected.reason;
      }
      const scheduler = new DAGScheduler({
        concurrency: Number.isInteger(options.concurrency) ? Math.max(1, Math.min(options.concurrency, 8)) : 3,
        maxConcurrentWrites: options.isolatedWorkers ? 8 : 1,
        allowConcurrentWrites: options.isolatedWorkers === true,
        defaultTimeoutMs
      });
      const tui = new TelemetryTUI('Mission ' + mission.id);
      tui.setTasks(plan.tasks);
      const interactive = options.dashboard !== false && process.stdin.isTTY && process.stdout.isTTY;
      if (interactive) tui.attach(scheduler, providers, {
        budgetMode: options.budgetMode,
        remoteWorkers: options.remoteWorkers,
        confidential: options.confidential,
        onAddTask: async ({ title, prompt, capability }) => {
          if (!CAPABILITIES.has(capability)) throw new Error('Pick a supported task capability.');
          const task = {
            id: 'custom-' + randomUUID().slice(0, 8),
            title,
            prompt,
            capability,
            mode: capability === 'review' || capability === 'planning' ? 'plan' : 'edit',
            readOnly: capability === 'review' || capability === 'planning',
            dependencies: []
          };
          const selected = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account' });
          task.agent = selected.provider?.id || null;
          task.routingReason = selected.reason;
          this.missionStore.checkpointTask(mission, task);
          return task;
        }
      });

      if (interactive) {
        tui.setPhase('PLAN READY · ' + (plan.planning?.source || 'restored mission'));
        tui.start();
      }

      const worker = async (task, context) => {
        const routing = selectProvider(task, providers, { budgetMode: options.budgetMode || 'configured-account' });
        const provider = routing.provider;
        if (!provider) return { success: false, error: task.routingReason || routing.reason || 'No compatible provider is available.' };
        const lease = await coordinator.acquireWorker(context.signal);
        let workspaceLease = null;
        try {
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
          context.emit('worker-start', { provider: provider.id });
          const result = await this.workerRunner(task, provider, workerWorkspace, {
            signal: context.signal,
            env: this.env,
            fetchImpl: this.fetchImpl,
            timeoutMs: Number.isInteger(task.timeoutMs) ? task.timeoutMs : defaultTimeoutMs,
            emit: context.emit,
            onChildProcess: pid => { lease.trackProcess(pid); workspaceLease?.trackProcess(pid); }
          });
          if (isolation) {
            const finalWorkspace = isolator.finishTaskWorkspace(isolation.workspacePath, isolation.baseHash);
            return { ...result, ...finalWorkspace };
          }
          return result;
        } finally {
          if (workspaceLease) await workspaceLease.release();
          await lease.release();
        }
      };

      scheduler.on('task', task => this.missionStore.checkpointTask(mission, task));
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
      });
      const states = initialStates || (plan.tasks.some(task => task.initialStatus) ?
        Object.fromEntries(plan.tasks.filter(task => task.initialStatus).map(task => [task.id, { status: task.initialStatus }])) : null);
      const runPromise = scheduler.start(plan.tasks, worker, {
        paused: interactive,
        holdOpen: interactive,
        initialStates: states
      });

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
        return { success: failed.length === 0 && successful.length === tasks.length, plan, providers, tasks, missionId: mission.id, missionState: mission.state };
      } finally {
        if (interactive) tui.stop();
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
