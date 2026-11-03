'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OrchestrationEngine } = require('./engine');

const DEMO_OBJECTIVE = 'Demonstrate two independent workers, a dependency gate, isolated workspaces, and reviewable output without calling a model.';

const SIMULATED_PROVIDERS = [
  {
    id: 'simulated:worker-a', label: 'SIM worker A', status: 'ready', configured: true,
    mode: 'simulated', costClass: 'local', orchestratable: true,
    capabilities: ['review', 'planning', 'code', 'testing', 'frontend', 'docs']
  },
  {
    id: 'simulated:worker-b', label: 'SIM worker B', status: 'ready', configured: true,
    mode: 'simulated', costClass: 'local', orchestratable: true,
    capabilities: ['review', 'planning', 'code', 'testing', 'frontend', 'docs']
  }
];

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Simulation cancelled.'));
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason || new Error('Simulation cancelled.'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function createSimulatedDemo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-mission-control-demo-'));
  const workspaceDir = path.join(root, 'disposable-project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Disposable ChaituCodes simulation\n\nThis folder is not a real project.\n', { mode: 0o600 });

  const planner = {
    createExecutionDAG: async () => ({
      planning: { source: 'SIMULATED deterministic plan', reason: 'Built in locally; no model or catalog request.' },
      objective: DEMO_OBJECTIVE,
      tasks: [
        {
          id: 'demo-backend-review', title: 'Review backend requirements', capability: 'review', mode: 'plan',
          readOnly: true, dependencies: [], prompt: '[SIMULATED] Record a sample backend requirement.'
        },
        {
          id: 'demo-frontend-review', title: 'Review frontend requirements', capability: 'frontend', mode: 'plan',
          readOnly: true, dependencies: [], prompt: '[SIMULATED] Record a sample frontend requirement.'
        },
        {
          id: 'demo-verify', title: 'Verify after both reviews', capability: 'testing', mode: 'edit',
          readOnly: false, dependencies: ['demo-backend-review', 'demo-frontend-review'],
          prompt: '[SIMULATED] Write a small review artifact into this isolated demo workspace.'
        }
      ]
    })
  };

  const workerRunner = async (task, provider, workerWorkspace, { signal, emit }) => {
    const duration = task.id === 'demo-backend-review' ? 900 : task.id === 'demo-frontend-review' ? 1250 : 280;
    emit?.('output', { channel: 'stdout', text: `[SIMULATED] ${task.title} started on ${provider.label}.\n` });
    await abortableDelay(duration, signal);
    let filesWritten = 0;
    let output;
    if (task.id === 'demo-verify') {
      const artifact = [
        '# Simulated Mission Control Result',
        '',
        'Backend review: completed.',
        'Frontend review: completed.',
        'Dependency gate: both prerequisite tasks completed first.',
        'Execution: deterministic fake worker; no model inference occurred.'
      ].join('\n') + '\n';
      fs.writeFileSync(path.join(workerWorkspace, 'MISSION_CONTROL_DEMO_RESULT.md'), artifact, { mode: 0o600 });
      filesWritten = 1;
      output = '[SIMULATED] Wrote MISSION_CONTROL_DEMO_RESULT.md in the isolated worker workspace.';
    } else {
      output = `[SIMULATED] Recorded a sample ${task.id === 'demo-backend-review' ? 'backend' : 'frontend'} requirement.`;
    }
    emit?.('output', { channel: 'stdout', text: output + '\n' });
    return { success: true, provider: provider.id, filesWritten, output };
  };

  const engine = new OrchestrationEngine(workspaceDir, {
    stateDir,
    env: { ...process.env, VLLM_BASE_URL: '' },
    providerProbe: async () => SIMULATED_PROVIDERS,
    planner,
    workerRunner
  });

  return {
    engine,
    root,
    workspaceDir,
    objective: DEMO_OBJECTIVE,
    options: {
      dashboard: false,
      budgetMode: 'free-only',
      remoteWorkers: false,
      allowFreeApi: false,
      confidential: false,
      concurrency: 2,
      globalConcurrency: 2,
      isolatedWorkers: true,
      persistPrompts: false,
      simulated: true
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

module.exports = { DEMO_OBJECTIVE, SIMULATED_PROVIDERS, createSimulatedDemo };
