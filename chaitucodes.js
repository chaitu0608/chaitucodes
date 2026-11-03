#!/usr/bin/env node

/**
 * CHAITUCODES // UNIFIED AGENT SWITCHER & MULTI-AGENT ORCHESTRATION STUDIO
 * Author: Chaitanya (chaitu0608)
 * Built for: Project-agnostic local agent orchestration
 * 
 * Features:
 * - Focused coding CLI with separate Code, Orchestrator, DAG, Review, and Help tabs
 * - Arrow-Key Navigation & Single-Key Shortcuts
 * - Dependency-aware task graph with bounded parallel workers
 * - Capability-based routing with live provider/task controls
 * - Universal Slash Command Palette
 */

const { spawn, execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const os = require('os');

// Internal Modules
const { OrchestrationEngine } = require('./orchestrator/engine');
const { PRESETS } = require('./orchestrator/presets');
const { GraphRenderer } = require('./ui/graph_renderer');
const { DiffViewer } = require('./ui/diff_viewer');
const { HelpTour } = require('./ui/help_tour');
const { discoverGateways, modelWorkerRecords, publicModelRows } = require('./orchestrator/model_catalog');
const { safeText } = require('./orchestrator/telemetry_tui');
const { MissionStore } = require('./orchestrator/mission_store');
const { IntegrationManager } = require('./orchestrator/integration_manager');
const { createSimulatedDemo } = require('./orchestrator/simulated_demo');
const { runModelCommand } = require('./orchestrator/model_commands');
const { ModelRegistry } = require('./orchestrator/model_registry');
const { modelPickerChoices } = require('./orchestrator/model_picker');
const { FILTERS: MODEL_HUB_FILTERS, renderModelHub } = require('./ui/model_hub_view');
const { loadProviderEnvironment, runProviderSetupWizard } = require('./orchestrator/provider_credentials');
const { probeProviders } = require('./orchestrator/provider_registry');

function providerRuntimeEnv() {
  return loadProviderEnvironment(process.env);
}

// Color Palette
const COLOR_ENABLED = !Object.prototype.hasOwnProperty.call(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb' && process.env.CHAITUCODES_PLAIN_TUI !== '1';
const color = value => COLOR_ENABLED ? value : '';
const C = {
  reset: color('\x1b[0m'),
  bold: color('\x1b[1m'),
  dim: color('\x1b[2m'),
  cyan: color('\x1b[36m'),
  brightCyan: color('\x1b[96m'),
  magenta: color('\x1b[35m'),
  brightMagenta: color('\x1b[95m'),
  green: color('\x1b[32m'),
  brightGreen: color('\x1b[92m'),
  yellow: color('\x1b[33m'),
  brightYellow: color('\x1b[93m'),
  blue: color('\x1b[34m'),
  red: color('\x1b[31m'),
  white: color('\x1b[37m'),
  gray: color('\x1b[90m'),
  bgBlue: color('\x1b[44m'),
  bgMagenta: color('\x1b[45m'),
  bgCyan: color('\x1b[46m'),
  inverse: color('\x1b[7m')
};

function clearScreen() {
  if (process.stdout.isTTY && process.env.CHAITUCODES_PLAIN_TUI !== '1') process.stdout.write('\x1b[H\x1b[2J');
}

function wrapTerminalText(value, width) {
  const output = [];
  let line = '';
  for (const word of String(value).split(/\s+/).filter(Boolean)) {
    const next = line ? line + ' ' + word : word;
    if (line && next.length > width) {
      output.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) output.push(line);
  return output;
}

function stateDirectory(env = process.env) {
  return path.resolve(env.CHAITUCODES_STATE_DIR || path.join(env.HOME || os.homedir(), '.chaitucodes', 'state'));
}

function parseCommandLine(rawArgs) {
  const options = { workspace: process.cwd(), allowFreeApi: false, remoteWorkers: false, confidential: false, budgetMode: 'configured-account', globalConcurrency: Number(process.env.CHAITUCODES_GLOBAL_CONCURRENCY || 8), providerConcurrency: process.env.CHAITUCODES_PROVIDER_CONCURRENCY === undefined ? undefined : Number(process.env.CHAITUCODES_PROVIDER_CONCURRENCY), isolatedWorkers: false, persistPrompts: false };
  const args = [];
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === '--help' || arg === '-h') args.push('help');
    else if (arg === '--workspace' && rawArgs[index + 1]) options.workspace = path.resolve(rawArgs[++index]);
    else if (arg === '--free-api') options.allowFreeApi = true;
    else if (arg === '--remote-workers') options.remoteWorkers = true;
    else if (arg === '--confidential') options.confidential = true;
    else if (arg === '--budget' && rawArgs[index + 1]) options.budgetMode = rawArgs[++index];
    else if (arg === '--concurrency' && rawArgs[index + 1]) options.concurrency = Number(rawArgs[++index]);
    else if (arg === '--global-concurrency' && rawArgs[index + 1]) options.globalConcurrency = Number(rawArgs[++index]);
    else if (arg === '--provider-concurrency' && rawArgs[index + 1]) options.providerConcurrency = Number(rawArgs[++index]);
    else if (arg === '--isolated-workers') options.isolatedWorkers = true;
    else if (arg === '--persist-prompts') options.persistPrompts = true;
    else args.push(arg);
  }
  if (['free_first', 'free-first'].includes(options.budgetMode)) options.budgetMode = 'free-only';
  if (!['configured-account', 'no-new-api-billing', 'free-only'].includes(options.budgetMode)) {
    throw new Error('Budget mode must be configured-account, no-new-api-billing, or free-only.');
  }
  if (options.confidential && (options.remoteWorkers || options.allowFreeApi)) {
    throw new Error('--confidential cannot be combined with --remote-workers or --free-api.');
  }
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 8)) {
    throw new Error('Concurrency must be an integer from 1 to 8.');
  }
  if (!Number.isInteger(options.globalConcurrency) || options.globalConcurrency < 1 || options.globalConcurrency > 32) {
    throw new Error('Global concurrency must be an integer from 1 to 32.');
  }
  if (options.providerConcurrency !== undefined && (!Number.isInteger(options.providerConcurrency) || options.providerConcurrency < 1 || options.providerConcurrency > 8)) {
    throw new Error('Provider concurrency must be an integer from 1 to 8.');
  }
  return { args, options };
}

function formatGuideText(guide) {
  const plain = process.env.CHAITUCODES_PLAIN_TUI === '1';
  let text = guide;
  if (plain || !COLOR_ENABLED) {
    text = text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '');
  }
  if (plain) {
    text = text.replace(/\p{Extended_Pictographic}/gu, '').replace(/[│┃┌┐└┘├┤┬┴┼─━]/g, '-')
      .replace(/↑/g, 'Up').replace(/↓/g, 'Down').replace(/←/g, 'Left').replace(/→/g, 'Right');
  }
  return text;
}

async function printReadinessStatus() {
  const providers = await probeProviders({ env: providerRuntimeEnv(), home: os.homedir() });
  console.log('CHAITUCODES STATUS');
  console.log('Workspace: ' + safeText(ACTIVE_DIR));
  console.log('Readiness probes are metadata/login checks only; no hosted or local model inference was sent.');
  console.log('');
  for (const provider of providers) {
    let readiness;
    if (provider.id === 'ollama') {
      readiness = provider.status === 'ready'
        ? 'local service reachable; model inference not tested'
        : provider.status === 'offline' ? 'not installed' : 'installed/configured; service unavailable';
      console.log('- ' + safeText(provider.label) + ' · ' + readiness);
      if (provider.models?.length) console.log('  Local models: ' + provider.models.map(safeText).join(', '));
      else if (provider.status === 'ready') console.log('  No local models are downloaded yet.');
      continue;
    }
    if (provider.mode === 'api') {
      readiness = provider.configured
        ? 'credential configured (value hidden); inference not tested'
        : 'not connected; set up with chaitucodes setup';
    } else if (provider.mode === 'headless') {
      if (!provider.configured) readiness = 'CLI not installed';
      else if (provider.authStatus === 'authenticated') readiness = 'CLI installed; login verified; task inference not tested';
      else if (provider.authStatus === 'unauthenticated') readiness = 'CLI installed; login required';
      else readiness = 'CLI installed; login state unverified';
    } else if (provider.mode === 'interactive') {
      readiness = provider.configured ? 'installed; interactive only, not a headless worker' : 'not installed';
    } else if (provider.mode === 'utility') {
      readiness = provider.configured ? 'installed; read-only browser context, not a model worker' : 'not installed';
    } else if (provider.mode === 'daemon') {
      readiness = provider.status === 'ready' ? 'local daemon running; worker call not tested' : 'local daemon unavailable';
    } else {
      readiness = provider.status || 'unknown';
    }
    const cost = provider.mode === 'utility' ? 'not an inference model'
      : provider.costClass === 'local' ? 'local'
        : provider.costClass === 'free-tier' ? 'free-tier / quota-limited'
          : provider.costClass === 'account' ? 'account billing/quota may apply'
            : provider.costClass || 'cost unknown';
    console.log('- ' + safeText(provider.label) + ' · ' + readiness + ' · ' + safeText(cost));
  }
  console.log('');
  console.log('Work tabs: [1] CODE  [2] ORCHESTRATOR  [3] DAG  [4] REVIEW  [5] HELP');
  console.log('Connect providers: chaitucodes setup   |   Start: chaitucodes');
  console.log('A verified CLI login does not prove model access, quota, or task success.');
}

async function printModelCatalog() {
  const gateways = await discoverGateways({ env: providerRuntimeEnv(), includeUnconfigured: true });
  const workers = modelWorkerRecords(gateways);
  const summary = publicModelRows(gateways);
  const workerCounts = workers.reduce((counts, worker) => counts.set(worker.gatewayId, (counts.get(worker.gatewayId) || 0) + 1), new Map());
  console.log('\nCHAITUCODES · LIVE MODEL & GATEWAY CATALOG');
  console.log('This queries configured catalog endpoints only. It does not send workspace files or prompts.');
  console.log('\nGATEWAYS');
  for (const gateway of summary.gateways) {
    const models = gateway.modelCount ? `${gateway.modelCount} catalog models` : 'no catalog fetched';
    const taskWorkers = `${workerCounts.get(gateway.id) || 0} tool-capable worker(s)`;
    console.log(`  ${safeText(gateway.label).slice(0, 31).padEnd(31)} ${safeText(gateway.status).slice(0, 22).padEnd(22)} ${models}; ${taskWorkers}; ${gateway.costClass}`);
    if (gateway.error) console.log(`    ${safeText(gateway.error)}`);
  }
  console.log('\nGATEWAY-MANAGED FREE ROUTES');
  for (const gateway of summary.gateways.filter(item => item.freeRoute)) {
    const role = gateway.id === 'kilo'
      ? 'planning only via --free-api; catalog route requires network access'
      : gateway.configured ? 'worker via --remote-workers' : 'requires OPENROUTER_API_KEY and --remote-workers';
    console.log(`  ${safeText(gateway.label)} · ${safeText(gateway.freeRoute)} · ${role}`);
  }
  console.log('\nREQUESTED MODEL PREFERENCES');
  for (const preference of summary.preferences) {
    const where = preference.providers.length ? ` · ${preference.providers.join(', ')}` : '';
    console.log(`  [${preference.available ? 'found' : 'not confirmed'}] ${safeText(preference.priority).padEnd(2)} ${safeText(preference.name)}${safeText(where)}`);
  }
  if (summary.discoveredPreferences.length) {
    console.log('\nMATCHED CATALOG ENTRIES');
    for (const model of summary.discoveredPreferences.slice(0, 40)) {
      const roles = [model.supportsTools && 'tools', model.supportsVision && 'vision', model.supportsRerank && 'rerank', model.free && 'free'].filter(Boolean).join(', ') || 'no worker capability confirmed';
      console.log(`  ${safeText(model.gateway).padEnd(12)} ${safeText(model.id)} · ${roles}${model.contextLength ? ` · ${model.contextLength.toLocaleString()} ctx` : ''}`);
    }
  }
  const workerModels = workers.filter(worker => worker.id !== 'model:openrouter:free-router');
  console.log(`\nTOOL-CAPABLE MODEL WORKERS (${workerModels.length}; showing up to 40)`);
  for (const worker of workerModels.slice(0, 40)) {
    console.log(`  ${safeText(worker.gatewayId).padEnd(12)} ${safeText(worker.modelName)} · ${safeText(worker.modelPriority)} · ${safeText(worker.costClass)} · ${safeText(worker.modelRole)}`);
  }
  if (workerModels.length > 40) console.log(`  … ${workerModels.length - 40} more are available for automatic routing and dashboard reassignment.`);
  if (!workerModels.length) console.log('  No exact catalog models confirmed. The OpenRouter free router is listed above when its key is set.');
  console.log('\nP0/P1/P2 are routing preferences from your shortlist, not claims of availability or free access.');
  console.log('Use --remote-workers to opt into hosted model task execution; --confidential restricts routing to local workers.');
}

const COMMAND_LINE = parseCommandLine(process.argv.slice(2));
const ACTIVE_DIR = COMMAND_LINE.options.workspace;
try {
  if (!fs.statSync(ACTIVE_DIR).isDirectory()) throw new Error('not a directory');
} catch {
  console.error(`Workspace does not exist or is not a directory: ${ACTIVE_DIR}`);
  process.exit(2);
}

// Helper to check command existence
function which(cmd, baseEnv = process.env) {
  try {
    const env = { ...baseEnv, PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:${baseEnv.PATH || ''}` };
    const res = execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env }).trim();
    return res || null;
  } catch {
    return null;
  }
}

// Tool definitions
const TOOLS = [
  { id: 'opencode', name: 'OpenCode CLI', cmd: 'opencode', icon: '⚡', desc: 'Headless worker; login and model billing depend on your account', versionArgs: ['--version'] },
  { id: 'codex', name: 'ChatGPT Codex CLI', cmd: 'codex', icon: '🧠', desc: 'Headless worker; login and model billing depend on your account', versionArgs: ['--version'] },
  { id: 'agy', name: 'Antigravity CLI (agy)', cmd: 'agy', icon: '🌌', desc: 'Headless worker with session-scoped sandbox mode', versionArgs: ['--version'] },
  { id: 'cursor', name: 'Cursor IDE', cmd: 'cursor', icon: '🖥️', desc: 'IDE launch only; no verified headless worker adapter', versionArgs: ['--version'] },
  { id: 'clinqy', name: 'Clinqy Browser Context', cmd: 'clinqy', icon: '🌐', desc: 'Read-only inspection of the active browser tab', versionArgs: ['--help'] },
  { id: 'grokbot', name: 'Grokbot Local Daemon', cmd: 'grokbot', icon: '🤖', desc: 'Local execution daemon & live protocol research', isDaemon: true },
  { id: 'claude', name: 'Claude Web Portal', cmd: 'claude', icon: '💬', desc: 'Web-based research, prompt tuning & second opinions', isWeb: true, url: 'https://claude.ai' }
];

function getToolStatus(tool) {
  if (tool.isWeb) return { installed: true, version: 'Browser portal · not a worker' };
  if (tool.isDaemon) {
    const daemonJson = path.join(os.homedir(), '.grokbot', 'local-exec-daemon.json');
    if (fs.existsSync(daemonJson)) {
      try {
        const data = JSON.parse(fs.readFileSync(daemonJson, 'utf8'));
        const pid = Number(data.pid);
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); return { installed: true, version: `PID ${pid} · active` }; } catch {}
        }
        return { installed: false, version: 'Daemon stopped' };
      } catch {
        return { installed: true, version: 'Configured' };
      }
    }
    return { installed: false, version: 'Not Running' };
  }
  const p = which(tool.cmd);
  if (!p) return { installed: false, version: 'Not Found' };
  try {
    const result = spawnSync(p, tool.versionArgs || [], { encoding: 'utf8', timeout: 2500 });
    if (result.error || result.status !== 0) return { installed: true, version: 'Installed · probe failed' };
    const v = (result.stdout || result.stderr || '').split('\n')[0].trim();
    const suffix = tool.id === 'cursor' ? ' · IDE only'
      : tool.id === 'clinqy' ? ' · read-only QA'
        : ['codex', 'opencode', 'agy'].includes(tool.id) ? ' · auth checked before routing' : ' · auth unverified';
    return { installed: true, version: (v.slice(0, 32) || 'Installed') + suffix };
  } catch {
    return { installed: true, version: 'Installed · probe failed' };
  }
}

// Workspace analysis
function getWorkspaceInfo() {
  let rootNames = [];
  try { rootNames = fs.readdirSync(ACTIVE_DIR); } catch {}
  const markers = [
    ['package.json', 'JavaScript/TypeScript'], ['pyproject.toml', 'Python'], ['requirements.txt', 'Python'],
    ['go.mod', 'Go'], ['Cargo.toml', 'Rust'], ['pom.xml', 'Java'], ['build.gradle', 'Java/Kotlin'],
    ['foundry.toml', 'Solidity'], ['hardhat.config.js', 'Solidity'], ['hardhat.config.ts', 'Solidity'],
    ['Gemfile', 'Ruby'], ['composer.json', 'PHP'], ['.sln', '.NET']
  ];
  const projectSignals = markers.filter(([marker]) => marker === '.sln'
    ? rootNames.some(name => name.endsWith('.sln'))
    : fs.existsSync(path.join(ACTIVE_DIR, marker))).map(([, label]) => label);
  const info = {
    dir: ACTIVE_DIR,
    isGit: fs.existsSync(path.join(ACTIVE_DIR, '.git')),
    hasAiLog: fs.existsSync(path.join(ACTIVE_DIR, 'AI_USAGE.md')),
    projectSignals: [...new Set(projectSignals)],
    gitBranch: 'None',
    gitDirty: false,
    lastAiLog: 'None'
  };

  if (info.isGit) {
    try {
      info.gitBranch = execFileSync('git', ['-C', ACTIVE_DIR, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      const status = execFileSync('git', ['-C', ACTIVE_DIR, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      info.gitDirty = status.length > 0;
    } catch {}
  }

  if (info.hasAiLog) {
    try {
      const lines = fs.readFileSync(path.join(ACTIVE_DIR, 'AI_USAGE.md'), 'utf8').trim().split('\n');
      const tableRows = lines.filter(l => l.startsWith('|') && !l.includes('---') && !l.includes('Time (IST)'));
      if (tableRows.length > 0) {
        info.lastAiLog = tableRows[tableRows.length - 1].slice(0, 65) + '...';
      }
    } catch {}
  }

  return info;
}

// Global Application State
class ChaituCodesApp {
  constructor() {
    this.currentTab = 1; // 1: Code, 2: Orchestrator, 3: DAG, 4: Review, 5: Help
    this.selectedIndex = 0;
    this.launcherView = 'home';
    this.modelHubSearch = '';
    this.modelHubProvider = null;
    this.modelHubFilter = null;
    this.modelHubPage = 0;
    this.modelHubPageCount = 1;
    this.modelHubRows = [];
    this.modelHubProviderOptions = ['all'];
    this.modelHubLoaded = false;
    this.modelHubSnapshot = null;
    this.modelPreference = null;
    this.modelPickerChoices = [];
    this.modelPickerVisibleChoices = [];
    this.modelPickerPage = 0;
    this.modelPickerPageCount = 1;
    this.workspace = getWorkspaceInfo();
    this.isRawMode = false;
    this.keypressHandler = null;
    this.keyListenerAttached = false;
    this.activeMission = null;
    this.recoveryView = false;
    this.savedMissions = [];
    this.recoveryError = '';
    this.missionLaunchPending = false;
    this.promptActive = false;
    this.terminalSignalHandler = null;
    this.terminalExitHandler = null;
    this.resizeTimer = null;
  }

  renderHeader() {
    clearScreen();
    const terminalWidth = process.stdout.columns || 100;
    const plain = process.env.CHAITUCODES_PLAIN_TUI === '1';
    const simpleHome = this.currentTab === 1 && this.launcherView === 'home';
    if (!simpleHome && !plain && terminalWidth >= 104) {
      console.log(`${C.brightCyan}${C.bold}`);
      console.log(`  ██████╗██╗  ██╗ █████╗ ██╗████████╗██╗   ██╗ ██████╗ ██████╗ ██████╗ ███████╗███████╗`);
      console.log(` ██╔════╝██║  ██║██╔══██╗██║╚══██╔══╝██║   ██║██╔════╝██╔═══██╗██╔══██╗██╔════╝██╔════╝`);
      console.log(` ██║     ███████║███████║██║   ██║   ██║   ██║██║     ██║   ██║██║  ██║█████╗  ███████╗`);
      console.log(` ██║     ██╔══██║██╔══██║██║   ██║   ██║   ██║██║     ██║   ██║██║  ██║██╔══╝  ╚════██║`);
      console.log(` ╚██████╗██║  ██║██║  ██║██║   ██║   ╚██████╔╝╚██████╔╝╚██████╔╝██████╔╝███████╗███████║`);
      console.log(`  ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝   ╚═╝    ╚═════╝  ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝╚══════╝`);
    } else {
      console.log(`${C.brightCyan}${C.bold}  CHAITUCODES${C.reset} ${C.dim}· terminal mission control${C.reset}`);
    }
    console.log(`${C.reset}`);

    // Keep the main screen prompt-first while making the other work areas visible.
    const tabs = plain ? [
      { id: 1, label: '[1] CODE' },
      { id: 2, label: '[2] ORCHESTRATOR' },
      { id: 3, label: '[3] DAG' },
      { id: 4, label: '[4] REVIEW' },
      { id: 5, label: '[5] HELP' }
    ] : [
      { id: 1, label: '[1] 💬 CODE' },
      { id: 2, label: '[2] ⚡ ORCHESTRATOR' },
      { id: 3, label: '[3] 📊 DAG' },
      { id: 4, label: '[4] 🔍 REVIEW' },
      { id: 5, label: '[5] 📖 HELP' }
    ];

    const visibleTabs = plain ? tabs.map(tab => tab.label) : terminalWidth < 72
      ? ['[1] Code', '[2] Flow', '[3] DAG', '[4] Review', '[5] Help']
      : terminalWidth < 96
      ? ['[1] 💬 Code', '[2] ⚡ Flow', '[3] 📊 DAG', '[4] 🔍 Review', '[5] 📖 Help']
      : tabs.map(tab => tab.label);
    const tabLine = tabs.map((t, index) => {
      const label = visibleTabs[index];
      if (t.id === this.currentTab) {
        return `${C.bgMagenta}${C.white}${C.bold} ${label} ${C.reset}`;
      }
      return `${C.gray} ${label} ${C.reset}`;
    }).join(' ');

    console.log(`  ${tabLine}\n`);

    // Workspace Bar
    const ws = this.workspace;
    const signals = ws.projectSignals.length ? ws.projectSignals.join(', ') : 'general project';
    const workspaceLine = plain
      ? `Workspace: ${ws.dir} | Git: ${ws.gitBranch} ${ws.gitDirty ? 'dirty' : 'clean'} | Signals: ${signals}`
      : `Workspace: ${ws.dir} │ Git: ${ws.gitBranch}${ws.gitDirty ? ' ● dirty' : ' ● clean'} │ Signals: ${signals}`;
    const clippedWorkspace = workspaceLine.length > terminalWidth - 4 ? workspaceLine.slice(0, terminalWidth - 7) + '…' : workspaceLine;
    console.log(`  ${C.dim}${clippedWorkspace}${C.reset}`);
    console.log(`  ${C.gray}${(plain ? '-' : '─').repeat(Math.max(24, Math.min(terminalWidth - 4, 76)))}${C.reset}\n`);
  }

  renderTabContent() {
    switch (this.currentTab) {
      case 1: this.renderLauncherTab(); break;
      case 2: this.renderOrchestratorTab(); break;
      case 3: this.renderDAGTab(); break;
      case 4: this.renderDiffsTab(); break;
      case 5: this.renderGuideTab(); break;
    }
  }

  renderLauncherTab() {
    if (this.launcherView === 'picker') {
      const choices = this.getModelPickerChoices();
      const pageSize = this.modelPickerPageSize();
      const pageStart = this.modelPickerPage * pageSize;
      const visible = choices.slice(pageStart, pageStart + pageSize);
      this.modelPickerVisibleChoices = visible;
      this.modelPickerPageCount = Math.max(1, Math.ceil(choices.length / pageSize));
      console.log(`  ${C.bold}${C.white}MODEL PREFERENCE${C.reset}\n`);
      console.log(`  ${C.gray}Choose a verified worker to prefer. Automatic routing still checks task fit, access, budget and privacy.${C.reset}\n`);
      visible.forEach((choice, index) => {
        const marker = index === this.selectedIndex ? `${C.brightCyan}${C.bold}>${C.reset}` : ' ';
        console.log(`  ${marker} [${index + 1}] ${index === this.selectedIndex ? C.bold : ''}${safeText(choice.label)}${C.reset}`);
        console.log(`      ${C.gray}${safeText(choice.detail)}${C.reset}`);
      });
      if (choices.length === 1) {
        console.log(`\n  ${C.yellow}No task-verified model is eligible in this session. Use Auto, connect a provider, then verify a model.${C.reset}`);
      } else {
        console.log(`\n  ${C.gray}Page ${this.modelPickerPage + 1}/${this.modelPickerPageCount} · task-verified models matching this session's policy.${C.reset}`);
      }
      return;
    }
    if (this.launcherView === 'models') {
      const view = this.getModelHubView();
      view.lines.forEach((line, index) => {
        const style = index === 0 ? C.brightCyan : line.startsWith('>') ? C.brightMagenta : index < 5 ? C.gray : C.white;
        console.log(`  ${style}${line}${C.reset}`);
      });
      return;
    }
    const plain = process.env.CHAITUCODES_PLAIN_TUI === '1';
    if (this.launcherView === 'home') {
      const modelLabel = this.modelPreference?.label || 'Automatic · assemble the useful worker team';
      const terminalWidth = process.stdout.columns || 80;
      const contentWidth = Math.max(28, Math.min(terminalWidth - 8, 76));
      const boxWidth = Math.max(18, Math.min(terminalWidth - 8, 68));
      const promptLabel = '  › Describe your task';
      const promptPadding = Math.max(1, boxWidth - promptLabel.length - 1);
      console.log(`  ${C.bold}${C.white}Ask ChaituCodes to work on your project${C.reset}\n`);
      const intro = 'Describe the outcome. ChaituCodes inspects the workspace, plans the work and shows worker activity in Orchestrator.';
      for (const line of wrapTerminalText(intro, contentWidth)) console.log(`  ${C.gray}${line}${C.reset}`);
      console.log('');
      console.log(`  ${C.dim}┌${'─'.repeat(boxWidth)}┐${C.reset}`);
      console.log(`  ${C.dim}│${C.reset}${C.gray}${promptLabel}${' '.repeat(promptPadding)}${C.dim}│${C.reset}`);
      console.log(`  ${C.dim}└${'─'.repeat(boxWidth)}┘${C.reset}\n`);
      console.log(`  ${C.brightCyan}${C.bold}[Enter]${C.reset} New coding task     ${C.cyan}Model${C.reset} ${safeText(modelLabel, 88)}`);
      console.log(`  ${C.dim}[V] Choose verified model  [M] Model catalog  [A] Installed agents  [P] Connect providers${C.reset}`);
      return;
    }
    console.log(`  ${C.bold}${C.white}CHOOSE AN AGENT PLATFORM TO LAUNCH (Use ${plain ? 'Up/Down' : '↑/↓'}, Enter to launch):${C.reset}\n`);
    TOOLS.forEach((tool, idx) => {
      const isSelected = idx === this.selectedIndex;
      const st = getToolStatus(tool);
      const prefix = isSelected ? `${C.brightCyan}${C.bold} ${plain ? '>' : '►'} [${idx + 1}]${C.reset}` : `   [${idx + 1}]`;
      const badge = st.installed ? `${plain ? '' : '● '}${plain ? 'Installed' : `${C.green}Installed${C.reset}`} ${C.dim}(${st.version})${C.reset}` : `${plain ? '' : '○ '}${plain ? 'Offline' : `${C.red}Offline${C.reset}`}`;
      const name = isSelected ? `${C.inverse} ${tool.name.padEnd(24)} ${C.reset}` : `${C.bold}${tool.name.padEnd(25)}${C.reset}`;

      console.log(`  ${prefix} ${plain ? '' : `${tool.icon} `}${name} ${badge}`);
      console.log(`       ${C.gray}${tool.desc}${C.reset}`);
    });

    console.log(`\n  ${C.bold}${C.magenta}QUICK WORKFLOW ACTIONS:${C.reset}`);
    console.log(`   ${C.brightMagenta}[T]${C.reset} ${plain ? '' : '🧪 '}Run detected project checks`);
    console.log(`   ${C.brightMagenta}[S]${C.reset} ${plain ? '' : '🛡️  '}Security Audit (${C.dim}slither . static analysis${C.reset})`);
    console.log(`   ${C.brightMagenta}[C]${C.reset} ${plain ? '' : '🌐 '}Inspect Live Browser (${C.dim}clinqy page read${C.reset})`);
    console.log(`   ${C.brightMagenta}[L]${C.reset} ${plain ? '' : '📝 '}Log AI Usage (if AI_USAGE.md exists)`);
    console.log(`   ${C.brightMagenta}[M]${C.reset} Browse the cached Model Hub (catalog metadata only; no inference)`);
  }

  getModelHubView() {
    if (!this.modelHubLoaded) {
      try {
        const stateDir = stateDirectory();
        this.modelHubSnapshot = new ModelRegistry({ stateDir }).load();
      } catch { this.modelHubSnapshot = null; }
      this.modelHubLoaded = true;
    }
    const snapshot = this.modelHubSnapshot;
    const terminalRows = process.stdout.rows || 40;
    const pageSize = Math.max(3, Math.min(10, terminalRows - 24));
    this.modelHubProviderOptions = ['all', ...(snapshot?.providers || []).map(provider => provider.id)];
    if (!this.modelHubProviderOptions.includes(this.modelHubProvider || 'all')) this.modelHubProvider = null;
    const offset = this.modelHubPage * pageSize;
    const view = renderModelHub(snapshot, {
      search: this.modelHubSearch,
      provider: this.modelHubProvider,
      filter: this.modelHubFilter,
      offset,
      limit: pageSize,
      selection: this.selectedIndex,
      width: process.stdout.columns || 100
    });
    this.modelHubRows = view.records;
    this.modelHubPageCount = view.pageCount;
    return view;
  }

  getModelPickerChoices() {
    if (!this.modelHubLoaded) {
      try { this.modelHubSnapshot = new ModelRegistry({ stateDir: stateDirectory() }).load(); }
      catch { this.modelHubSnapshot = null; }
      this.modelHubLoaded = true;
    }
    const policy = COMMAND_LINE.options;
    return modelPickerChoices(this.modelHubSnapshot, {
      confidential: policy.confidential === true,
      budgetMode: policy.budgetMode,
      remoteWorkers: policy.remoteWorkers === true
    });
  }

  modelPickerPageSize() {
    return Math.max(3, Math.min(10, (process.stdout.rows || 40) - 18));
  }

  renderOrchestratorTab() {
    const plain = process.env.CHAITUCODES_PLAIN_TUI === '1';
    if (this.recoveryView) {
      console.log(`  ${C.bold}${C.white}SAVED MISSION RECOVERY${C.reset}\n`);
      console.log(`  ${C.gray}Select an unfinished mission to resume. Interrupted work is never replayed automatically.${C.reset}\n`);
      if (this.recoveryError) console.log(`  ${C.yellow}${safeText(this.recoveryError)}${C.reset}\n`);
      if (!this.savedMissions.length) {
        console.log(`  ${C.gray}No recoverable saved missions. Run a mission first; saved history is private under ~/.chaitucodes/state.${C.reset}\n`);
        console.log(`  ${C.dim}You can also inspect history with: chaitucodes missions${C.reset}`);
      }
      this.savedMissions.slice(0, 20).forEach((mission, index) => {
        const marker = index === this.selectedIndex ? ' > ' : '   ';
        const progress = `${mission.completedCount}/${mission.taskCount} completed`;
        console.log(`  ${marker}[${index + 1}] ${safeText(mission.id)} · ${safeText(mission.state)} · ${progress}`);
        console.log(`       ${safeText(mission.workspace)}`);
      });
      if (this.savedMissions.length > 20) console.log(`  ${C.gray}… ${this.savedMissions.length - 20} more; use chaitucodes resume MISSION_ID for a specific mission.${C.reset}`);
      console.log(`\n  ${C.cyan}Enter resume selected | ↑/↓ choose | Esc return | Q quit${C.reset}`);
      return;
    }
    if (this.activeMission?.tui) {
      console.log(this.activeMission.tui.renderPanel({ width: process.stdout.columns || 100, rows: process.stdout.rows || 40 }).join('\n'));
      if (this.activeMission.finished) console.log(`\n  ${C.dim}Mission retained for review. Press [Q] to return to presets.${C.reset}`);
      return;
    }
    if (this.activeMission?.error) console.log(`  ${C.red}Mission could not start: ${safeText(this.activeMission.error)}${C.reset}\n`);
    if (this.missionLaunchPending) console.log(`  ${C.cyan}Preparing mission with the existing orchestrator…${C.reset}\n`);
    console.log(`  ${C.magenta}[D]${C.reset} Run a deterministic ${C.bold}SIMULATED${C.reset} parallel-worker demo (no model/API calls).\n`);
    console.log(`  ${C.magenta}[Y]${C.reset} Resume an interrupted or unfinished saved mission.\n`);
    console.log(`  ${C.bold}${C.white}TASK STARTER TEMPLATES (Use ${plain ? 'Up/Down' : '↑/↓'}, Enter to run):${C.reset}\n`);
    PRESETS.forEach((preset, idx) => {
      const isSelected = idx === this.selectedIndex;
      const prefix = isSelected ? `${C.brightMagenta}${C.bold} ${plain ? '>' : '►'} [${idx + 1}]${C.reset}` : `   ${C.gray}[${idx + 1}]${C.reset}`;
      const title = isSelected ? `${C.inverse} ${preset.title.padEnd(46)} ${C.reset}` : `${C.bold}${preset.title.padEnd(47)}${C.reset}`;

      console.log(`  ${prefix} ${plain ? '' : '🚀 '}${title}`);
      console.log(`       ${C.gray}${preset.desc}${C.reset}`);
    });

    console.log(`\n  ${C.bold}${C.cyan}[Enter Custom Goal]${C.reset} Press ${C.bold}[O]${C.reset} to type any feature prompt for the Autonomous Engine.`);
  }

  renderDAGTab() {
    const missionTui = this.activeMission?.tui;
    if (missionTui?.tasks?.length) {
      const providers = missionTui.providers || [];
      const providerLabels = Object.fromEntries(providers.map(provider => [provider.id, provider.label || provider.id]));
      const providerModels = Object.fromEntries(providers.filter(provider => provider.modelId).map(provider => [provider.id, provider.modelId]));
      const tasks = missionTui.scheduler?.getSnapshot() || missionTui.tasks;
      const selected = tasks[missionTui.selectedIndex];
      console.log(GraphRenderer.renderLiveDAG(tasks, {
        width: Math.max(48, (process.stdout.columns || 100) - 4),
        plain: process.env.CHAITUCODES_PLAIN_TUI === '1' || !COLOR_ENABLED,
        compact: true,
        maxTasks: Math.max(1, Math.floor(((process.stdout.rows || 40) - 12) / 5)),
        selectedIndex: missionTui.selectedIndex,
        selectedId: selected?.id,
        providerLabels,
        providerModels,
        workerStates: Object.fromEntries(missionTui.workerStates || [])
      }));
      if (this.activeMission.finished) console.log('\\n  ' + C.dim + 'Mission ' + safeText(this.activeMission.mission?.id || '') + ' · ' + safeText(this.activeMission.result?.missionState || 'finished') + C.reset + '\\n');
    } else {
      if (this.missionLaunchPending) console.log('  ' + C.cyan + 'Planning mission graph…' + C.reset + '\\n');
      console.log(GraphRenderer.renderArchitectureMap());
    }
  }

  renderDiffsTab() {
    console.log(`  ${C.bold}${C.white}WORKSPACE AUDIT & LIVE CLINQY BROWSER CONTEXT:${C.reset}\n`);
    const missionTui = this.activeMission?.tui;
    const selected = missionTui?.tasks?.[missionTui.selectedIndex];
    if (selected?.result?.workspacePath) {
      console.log(`  ${C.bold}Isolated result · ${safeText(selected.title)} · ${safeText(selected.status)}${C.reset}`);
      console.log(missionTui.renderSelectedDiff(Math.max(38, (process.stdout.columns || 100) - 8)).join('\n'));
      console.log(`  ${C.gray}Changes remain isolated; ChaituCodes does not merge them automatically.${C.reset}\n`);
    }
    console.log(DiffViewer.getStatusSummary(ACTIVE_DIR));
    console.log(DiffViewer.getColoredDiff(ACTIVE_DIR, 20));

    console.log(`  ${C.bold}Live Browser Context (${C.cyan}clinqy page read${C.reset}):`);
    try {
      const page = execFileSync('clinqy', ['page', 'read'], { encoding: 'utf8', cwd: ACTIVE_DIR, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (page) {
        console.log(`   ${C.green}● Active Tab Connected:${C.reset}\n   ${C.dim}${page.slice(0, 300)}...${C.reset}\n`);
      } else {
        console.log(`   ${C.yellow}○ Clinqy extension not connected (open your dApp in Chrome).${C.reset}\n`);
      }
    } catch {
      console.log(`   ${C.gray}Clinqy daemon standby.${C.reset}\n`);
    }
  }

  renderGuideTab() {
    console.log(formatGuideText(HelpTour.renderInteractiveGuide()));
  }

  renderFooter() {
    const plain = process.env.CHAITUCODES_PLAIN_TUI === '1';
    console.log(`\n  ${(plain ? '-' : '─').repeat(Math.max(24, Math.min((process.stdout.columns || 80) - 4, 76)))}`);
    if (plain) {
      if (this.currentTab === 2 && this.activeMission?.tui && this.activeMission.finished) {
        console.log('Mission result retained | Tabs 1-5 inspect this run | Q return to presets');
      } else if (this.currentTab === 2 && this.activeMission?.tui) {
        console.log('Tabs 1-5 stay live | Up/Down select | Enter start | P pause | R assign | E edit | N add | C cancel | X cancel all | G DAG | W workers | B logs | I details | M providers | Y recovery | ? help | [ ] panes | Q finish when idle');
      } else if (this.currentTab === 1 && this.launcherView === 'models') {
        console.log('Model catalog | M home | Up/Down select | Left/Right page | F filter | P provider | / search | no inference');
      } else if (this.currentTab === 1 && this.launcherView === 'picker') {
        console.log('Model preference | Up/Down select | Left/Right page | Enter apply | Esc cancel | Auto uses task-based routing');
      } else if (this.currentTab === 1 && this.launcherView === 'home') {
        console.log('Enter new task | V choose verified model | M model catalog | A agents | P providers | Tab views | Q quit');
      } else {
        console.log('Shortcuts: Tab or 1-5 change tab | Up/Down select | Enter run | / commands | Q quit');
      }
      return;
    }
    if (this.currentTab === 2 && this.activeMission?.tui && this.activeMission.finished) {
      console.log(`  ${C.dim}Mission result is retained · tabs [1–5] inspect this run · ${C.cyan}Q${C.reset} return to presets`);
    } else if (this.currentTab === 2 && this.activeMission?.tui) {
      const qAction = this.activeMission.scheduler?.idle ? 'Q finish idle run; Q again return' : 'Q finish when idle';
      console.log(`  ${C.dim}Tabs [1–5] stay live · Mission: ${C.cyan}↑/↓ select  Enter start/finish  P pause  R assign  E edit  N add  C cancel  X cancel all  V diff  ${qAction}${C.reset}`);
    } else if (this.currentTab === 1 && this.launcherView === 'models') {
      console.log(`  ${C.dim}Model Hub: ${C.cyan}M${C.reset}${C.dim} home  ${C.cyan}↑/↓${C.reset}${C.dim} select  ${C.cyan}←/→${C.reset}${C.dim} page  ${C.cyan}F${C.reset}${C.dim} filter  ${C.cyan}P${C.reset}${C.dim} provider  ${C.cyan}/${C.reset}${C.dim} search · refresh with chaitucodes models sync${C.reset}`);
    } else if (this.currentTab === 1 && this.launcherView === 'picker') {
      console.log(`  ${C.dim}Model preference  ·  ${C.cyan}↑/↓${C.reset}${C.dim} select  ${C.cyan}←/→${C.reset}${C.dim} page  ${C.cyan}Enter${C.reset}${C.dim} apply  ${C.cyan}Esc${C.reset}${C.dim} cancel · eligibility checks still apply${C.reset}`);
    } else if (this.currentTab === 1 && this.launcherView === 'home') {
      console.log(`  ${C.dim}Enter new task  ·  V verified model  ·  M model catalog  ·  A installed agents  ·  P connect providers  ·  Tab other views  ·  Q quit${C.reset}`);
    } else {
      console.log(`  ${C.dim}Shortcuts: ${C.reset}${C.cyan}[Tab/1-5]${C.reset} Change Tab  ${C.cyan}[↑/↓]${C.reset} Select  ${C.cyan}[Enter]${C.reset} Run  ${C.cyan}[/]${C.reset} Slash Cmds  ${C.cyan}[Q]${C.reset} Quit`);
    }
  }

  draw() {
    this.renderHeader();
    this.renderTabContent();
    this.renderFooter();
  }

  scheduleResizeDraw() {
    if (this.resizeTimer) return;
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      this.draw();
    }, 80);
    this.resizeTimer.unref?.();
  }

  startInteractive() {
    this.draw();

    if (!process.stdin.isTTY) {
      console.log('\nNon-interactive environment detected. Exiting.');
      process.exit(0);
    }

    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    this.isRawMode = true;
    this.resizeHandler = () => this.scheduleResizeDraw();
    process.stdout.on('resize', this.resizeHandler);
    this.terminalExitHandler = () => {
      if (this.isRawMode && process.stdin.isTTY && process.stdin.isRaw) {
        try { process.stdin.setRawMode(false); } catch {}
        this.isRawMode = false;
      }
      if (process.stdout.isTTY && process.env.CHAITUCODES_PLAIN_TUI !== '1') {
        try { process.stdout.write('\x1b[0m\x1b[?25h'); } catch {}
      }
    };
    this.terminalSignalHandler = signal => {
      this.activeMission?.tui?.stop();
      this.activeMission?.demo?.cleanup();
      this.pauseRawMode();
      if (this.resizeHandler) process.stdout.removeListener('resize', this.resizeHandler);
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
      this.terminalExitHandler?.();
      const code = 128 + (os.constants.signals[signal] || 1);
      process.exit(code);
    };
    process.once('exit', this.terminalExitHandler);
    process.once('SIGTERM', this.terminalSignalHandler);
    process.once('SIGHUP', this.terminalSignalHandler);

    this.keypressHandler = async (str, key) => {
      if (!key) return;
      const keyName = String(key.name || str || '').toLowerCase();

      const activeRun = this.activeMission;
      const activeTui = this.currentTab === 2 ? activeRun?.tui : null;

      // Global Quit
      if ((key.ctrl && key.name === 'c') || key.name === 'q') {
        if (key.ctrl && key.name === 'c' && activeRun?.tui && !activeRun.finished) {
          await activeRun.tui.handleKey(str, key);
          this.draw();
          return;
        }
        if (key.name === 'q' && this.missionLaunchPending) {
          this.currentTab = 2;
          if (activeRun?.tui) activeRun.tui.currentPhase = 'Mission planning is still in progress.';
          this.draw();
          return;
        }
        if (key.name === 'q' && activeRun?.error) {
          this.activeMission = null;
          this.currentTab = 1;
          this.launcherView = 'home';
          this.draw();
          return;
        }
        if (key.name === 'q' && activeRun?.tui) {
          if (activeRun.finished || activeRun.tui.scheduler?.settled) this.closeMissionPanel();
          else if (activeTui) await activeTui.handleKey(str, key);
          else {
            this.currentTab = 2;
            activeRun.tui.currentPhase = 'Mission is still active. Return to the Orchestrator tab to control it.';
          }
          this.draw();
          return;
        }
        if (key.name === 'q' && this.currentTab === 1 && this.launcherView !== 'home') {
          this.launcherView = 'home';
          this.selectedIndex = 0;
          this.draw();
          return;
        }
        this.exit();
      }

      // Tab Switching
      if (this.currentTab === 2 && this.recoveryView && key.name === 'escape') {
        this.recoveryView = false;
        this.recoveryError = '';
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (key.name === 'tab') {
        this.currentTab = (this.currentTab % 5) + 1;
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (['1', '2', '3', '4', '5'].includes(key.name)) {
        this.currentTab = parseInt(key.name);
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && key.name === 'm') {
        this.launcherView = this.launcherView === 'models' ? 'home' : 'models';
        this.modelHubLoaded = false;
        this.selectedIndex = 0;
        this.modelHubPage = 0;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && this.launcherView === 'home' && key.name === 'v') {
        this.launcherView = 'picker';
        this.modelPickerChoices = this.getModelPickerChoices();
        const currentPreference = this.modelPreference
          ? this.modelPickerChoices.findIndex(choice => choice.id === this.modelPreference.providerId)
          : 0;
        if (this.modelPreference && currentPreference < 0) this.modelPreference = null;
        const selection = Math.max(0, currentPreference);
        const pageSize = this.modelPickerPageSize();
        this.modelPickerPage = Math.floor(selection / pageSize);
        this.selectedIndex = selection % pageSize;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && this.launcherView === 'picker' && key.name === 'escape') {
        this.launcherView = 'home';
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && this.launcherView === 'picker' && ['left', 'right'].includes(key.name)) {
        const direction = key.name === 'left' ? -1 : 1;
        this.modelPickerPage = (this.modelPickerPage + direction + this.modelPickerPageCount) % this.modelPickerPageCount;
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && this.launcherView === 'home' && key.name === 'p') {
        await this.connectProviders();
        return;
      }

      if (this.currentTab === 1 && key.name === 'a') {
        this.launcherView = this.launcherView === 'agents' ? 'home' : 'agents';
        this.selectedIndex = 0;
        this.draw();
        return;
      }

      if (this.currentTab === 1 && this.launcherView === 'models') {
        if (key.name === 'f') {
          const current = MODEL_HUB_FILTERS.indexOf(this.modelHubFilter);
          this.modelHubFilter = MODEL_HUB_FILTERS[(current + 1 + MODEL_HUB_FILTERS.length) % MODEL_HUB_FILTERS.length];
          this.modelHubPage = 0;
          this.selectedIndex = 0;
          this.draw();
          return;
        }
        if (key.name === 'p') {
          const current = this.modelHubProviderOptions.indexOf(this.modelHubProvider || 'all');
          const next = this.modelHubProviderOptions[(current + 1) % this.modelHubProviderOptions.length];
          this.modelHubProvider = next === 'all' ? null : next;
          this.modelHubPage = 0;
          this.selectedIndex = 0;
          this.draw();
          return;
        }
        if (['left', 'b'].includes(key.name) || ['right', 'n'].includes(key.name)) {
          const direction = ['left', 'b'].includes(key.name) ? -1 : 1;
          this.modelHubPage = (this.modelHubPage + direction + this.modelHubPageCount) % this.modelHubPageCount;
          this.selectedIndex = 0;
          this.draw();
          return;
        }
      }

      // Arrow Navigation
      if (key.name === 'up') {
        if (activeTui) {
          await activeTui.handleKey(str, key);
          this.draw();
          return;
        }
        const max = this.currentTab === 1
          ? (this.launcherView === 'models' ? Math.max(1, this.modelHubRows.length) : this.launcherView === 'picker' ? Math.max(1, this.modelPickerVisibleChoices.length) : this.launcherView === 'home' ? 1 : TOOLS.length)
          : (this.currentTab === 2 ? (this.recoveryView ? Math.max(1, Math.min(20, this.savedMissions.length)) : PRESETS.length) : 1);
        this.selectedIndex = (this.selectedIndex - 1 + max) % max;
        this.draw();
        return;
      }

      if (key.name === 'down') {
        if (activeTui) {
          await activeTui.handleKey(str, key);
          this.draw();
          return;
        }
        const max = this.currentTab === 1
          ? (this.launcherView === 'models' ? Math.max(1, this.modelHubRows.length) : this.launcherView === 'picker' ? Math.max(1, this.modelPickerVisibleChoices.length) : this.launcherView === 'home' ? 1 : TOOLS.length)
          : (this.currentTab === 2 ? (this.recoveryView ? Math.max(1, Math.min(20, this.savedMissions.length)) : PRESETS.length) : 1);
        this.selectedIndex = (this.selectedIndex + 1) % max;
        this.draw();
        return;
      }

      if (activeTui && ['left', 'right'].includes(key.name)) {
        await activeTui.handleKey(str, key);
        this.draw();
        return;
      }

      if (activeTui && !activeRun?.finished && ['p', 'r', 'e', 'n', 'c', 'x', 'v'].includes(key.name)) {
        await activeTui.handleKey(str, key);
        this.draw();
        return;
      }

      if (activeTui && (['g', 'w', 'b', 'i', 'd', 'm', 'y', '?', '[', ']', 'f'].includes(keyName) || key.name === 'escape')) {
        await activeTui.handleKey(str, key);
        this.draw();
        return;
      }

      if (this.currentTab === 2 && key.name === 'y' && !activeRun) {
        this.openSavedMissionsView();
        return;
      }

      if (this.currentTab === 2 && this.recoveryView && (key.name === 'return' || key.name === 'enter')) {
        const selectedMission = this.savedMissions[this.selectedIndex];
        if (selectedMission) this.startResumeMission(selectedMission.id);
        return;
      }

      if (this.currentTab === 2 && key.name === 'd' && (!activeRun || activeRun.finished)) {
        this.startSimulatedDemo();
        return;
      }

      // Slash Command Palette Trigger
      if (str === '/') {
        if (this.currentTab === 1 && this.launcherView === 'models') await this.promptModelHubSearch();
        else await this.openCommandPalette();
        return;
      }

      // Quick Single-Key Actions
      if (key.name === 't') {
        this.pauseRawMode();
        this.runQuickTest();
        return;
      }
      if (key.name === 's') {
        this.pauseRawMode();
        this.runQuickAudit();
        return;
      }
      if (key.name === 'c') {
        this.pauseRawMode();
        this.runQuickClinqy();
        return;
      }
      if (key.name === 'l') {
        this.pauseRawMode();
        this.runQuickLog();
        return;
      }
      if (key.name === 'o') {
        this.pauseRawMode();
        await this.promptCustomOrchestration();
        return;
      }

      // Enter Execution
      if (key.name === 'return' || key.name === 'enter') {
        if (this.currentTab === 1) {
          if (this.launcherView === 'picker') {
            const choice = this.modelPickerVisibleChoices[this.selectedIndex];
            if (choice) this.modelPreference = choice.id
              ? { providerId: choice.id, label: choice.label }
              : null;
            this.launcherView = 'home';
            this.selectedIndex = 0;
            this.draw();
          } else if (this.launcherView === 'agents') {
            const selectedTool = TOOLS[this.selectedIndex];
            this.pauseRawMode();
            this.launchTool(selectedTool.id);
          } else if (this.launcherView === 'home') {
            this.pauseRawMode();
            await this.promptCustomOrchestration();
          }
        } else if (this.currentTab === 2) {
          if (activeTui && !activeRun?.finished) {
            await activeTui.handleKey(str, key);
            this.draw();
            return;
          }
          const selectedPreset = PRESETS[this.selectedIndex];
          this.startMission(selectedPreset.prompt, { title: selectedPreset.title });
        }
      }
    };
    process.stdin.on('keypress', this.keypressHandler);
    this.keyListenerAttached = true;
  }

  pauseRawMode() {
    if (this.keyListenerAttached && this.keypressHandler) {
      process.stdin.removeListener('keypress', this.keypressHandler);
      this.keyListenerAttached = false;
    }
    if (this.isRawMode) {
      process.stdin.setRawMode(false);
      this.isRawMode = false;
    }
  }

  resumeRawMode() {
    if (!this.isRawMode && process.stdin.isTTY) {
      process.stdin.resume();
      process.stdin.setRawMode(true);
      this.isRawMode = true;
      if (this.keypressHandler && !this.keyListenerAttached) {
        process.stdin.on('keypress', this.keypressHandler);
        this.keyListenerAttached = true;
      }
      this.draw();
    }
  }

  startMission(prompt, { title = 'Custom mission', demo = null, options = {} } = {}) {
    if (this.missionLaunchPending || (this.activeMission && !this.activeMission.finished)) return;
    this.recoveryView = false;
    const engine = demo?.engine || new OrchestrationEngine(ACTIVE_DIR, { env: providerRuntimeEnv() });
    const run = {
      title, objective: prompt, demo, tui: null, scheduler: null, mission: null,
      finished: false, result: null, error: null
    };
    this.activeMission = run;
    this.missionLaunchPending = true;
    this.currentTab = 2;
    this.draw();
    const controller = {
      onReady: ({ tui, scheduler, mission, providers }) => {
        run.tui = tui;
        run.scheduler = scheduler;
        run.mission = mission;
        run.providers = providers;
        tui.setPromptLifecycle({
          begin: () => { this.promptActive = true; this.pauseRawMode(); },
          end: () => { this.promptActive = false; this.resumeRawMode(); }
        });
        this.missionLaunchPending = false;
        this.draw();
      },
      onUpdate: () => {
        if (!this.promptActive && [2, 3].includes(this.currentTab)) this.draw();
      }
    };
    const preferredProviders = this.modelPreference?.providerId
      ? [this.modelPreference.providerId]
      : (options.preferredProviders || []);
    Promise.resolve(engine.runPipeline(prompt, {
      ...COMMAND_LINE.options,
      ...demo?.options,
      ...options,
      preferredProviders,
      dashboard: false,
      missionObjective: prompt,
      missionController: controller
    })).then(result => {
      run.result = result;
      run.finished = true;
      if (run.tui) run.tui.currentPhase = `MISSION ${result.missionState || (result.success ? 'COMPLETED' : 'NEEDS ATTENTION')}`;
      this.missionLaunchPending = false;
      this.draw();
    }).catch(error => {
      run.error = safeText(error?.message || error);
      run.finished = true;
      this.missionLaunchPending = false;
      this.draw();
    });
  }

  openSavedMissionsView() {
    this.recoveryError = '';
    this.recoveryView = true;
    this.selectedIndex = 0;
    try {
      const stateDir = stateDirectory();
      this.savedMissions = new MissionStore({ stateDir }).list()
        .filter(mission => mission.state !== 'RUNNING' && mission.state !== 'COMPLETED' && mission.completedCount < mission.taskCount);
    } catch (error) {
      this.savedMissions = [];
      this.recoveryError = 'Could not read saved mission state: ' + safeText(error?.message || error);
    }
    this.draw();
  }

  async connectProviders() {
    this.pauseRawMode();
    try {
      await runProviderSetupWizard({ env: providerRuntimeEnv() });
      this.modelHubLoaded = false;
    } catch (error) {
      console.error('Provider setup failed: ' + safeText(error?.message || error));
    } finally {
      this.resumeRawMode();
    }
  }

  async promptTerminalLine(question) {
    this.promptActive = true;
    this.pauseRawMode();
    try {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      return await new Promise(resolve => rl.question(question, answer => { rl.close(); resolve(answer.trim()); }));
    } finally {
      this.promptActive = false;
      this.resumeRawMode();
    }
  }

  startResumeMission(missionId) {
    if (this.missionLaunchPending || (this.activeMission && !this.activeMission.finished)) return;
    this.recoveryView = false;
    const engine = new OrchestrationEngine(ACTIVE_DIR, { env: providerRuntimeEnv() });
    const run = { title: 'Resume mission', objective: '', demo: null, tui: null, scheduler: null, mission: null, finished: false, result: null, error: null };
    this.activeMission = run;
    this.missionLaunchPending = true;
    this.currentTab = 2;
    this.draw();
    const controller = {
      onReady: ({ tui, scheduler, mission, providers }) => {
        run.tui = tui;
        run.scheduler = scheduler;
        run.mission = mission;
        run.providers = providers;
        tui.setPromptLifecycle({
          begin: () => { this.promptActive = true; this.pauseRawMode(); },
          end: () => { this.promptActive = false; this.resumeRawMode(); }
        });
        this.missionLaunchPending = false;
        this.draw();
      },
      onUpdate: () => {
        if (!this.promptActive && [2, 3].includes(this.currentTab)) this.draw();
      }
    };
    const promptForTask = task => this.promptTerminalLine(`\nRe-enter prompt for unfinished task ${safeText(task.id)} (${safeText(task.title)})\n> `);
    Promise.resolve(engine.resumeMission(missionId, {
      ...COMMAND_LINE.options,
      dashboard: false,
      missionController: controller,
      promptForTask
    })).then(result => {
      run.result = result;
      run.finished = true;
      if (run.tui) run.tui.currentPhase = `MISSION ${result.missionState || (result.success ? 'COMPLETED' : 'NEEDS ATTENTION')}`;
      this.missionLaunchPending = false;
      this.draw();
    }).catch(error => {
      run.error = safeText(error?.message || error);
      run.finished = true;
      this.missionLaunchPending = false;
      this.draw();
    });
  }

  startSimulatedDemo() {
    this.recoveryView = false;
    try {
      const demo = createSimulatedDemo();
      this.startMission(demo.objective, { title: 'Simulated parallel mission', demo });
    } catch (error) {
      this.activeMission = { error: safeText(error?.message || error), finished: true };
      this.draw();
    }
  }

  closeMissionPanel() {
    const active = this.activeMission;
    this.activeMission = null;
    this.missionLaunchPending = false;
    active?.tui?.stop();
    active?.demo?.cleanup();
    this.currentTab = 1;
    this.launcherView = 'home';
    this.selectedIndex = 0;
  }

  exit() {
    this.activeMission?.tui?.stop();
    this.activeMission?.demo?.cleanup();
    this.pauseRawMode();
    if (this.resizeHandler) process.stdout.removeListener('resize', this.resizeHandler);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = null;
    if (process.stdout.isTTY && process.env.CHAITUCODES_PLAIN_TUI !== '1') process.stdout.write('\x1b[0m\x1b[?25h\n');
    console.log(`\n  ${C.dim}ChaituCodes closed.${C.reset}\n`);
    process.exit(0);
  }

  launchTool(toolId) {
    const tool = TOOLS.find(t => t.id === toolId);
    if (!tool) return;

    if (tool.isWeb) {
      console.log(`\n${C.cyan}Opening ${tool.name} in browser...${C.reset}`);
      spawn('open', [tool.url], { stdio: 'ignore', detached: true }).unref();
      this.resumeRawMode();
      return;
    }

    if (tool.isDaemon) {
      console.log(`\n${C.yellow}Grokbot Daemon Logs:${C.reset}`);
      const daemonLog = path.join(os.homedir(), '.grokbot', 'local-exec-daemon.log');
      if (fs.existsSync(daemonLog)) {
        console.log(execFileSync('tail', ['-n', '20', daemonLog], { encoding: 'utf8' }));
      }
      this.promptReturnToMenu();
      return;
    }

    console.log(`\n${C.brightGreen}🚀 Launching ${tool.name} in ${ACTIVE_DIR}...${C.reset}\n`);
    process.chdir(ACTIVE_DIR);

    let child;
    const env = { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` };

    if (tool.id === 'cursor') {
      spawn('cursor', [ACTIVE_DIR], { stdio: 'inherit' });
      this.promptReturnToMenu();
      return;
    }

    child = spawn(tool.cmd, [], { stdio: 'inherit', env });
    child.on('exit', () => {
      this.promptReturnToMenu();
    });
  }

  runQuickTest() {
    clearScreen();
    console.log(`\n  ${C.bgBlue}${C.white}${C.bold} RUNNING DETECTED PROJECT CHECKS ${C.reset}\n`);
    const env = { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` };
    try {
      const foundryDir = fs.existsSync(path.join(ACTIVE_DIR, 'foundry.toml'))
        ? ACTIVE_DIR
        : fs.existsSync(path.join(ACTIVE_DIR, 'contracts', 'foundry.toml')) ? path.join(ACTIVE_DIR, 'contracts') : null;
      if (foundryDir) {
        for (const args of [['fmt', '--check'], ['build'], ['test', '-vvv']]) execFileSync('forge', args, { cwd: foundryDir, stdio: 'inherit', env });
      } else {
        const packageFile = path.join(ACTIVE_DIR, 'package.json');
        if (!fs.existsSync(packageFile)) throw new Error('No supported test scripts or Foundry project detected.');
        const manifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
        const scripts = manifest.scripts || {};
        const manager = fs.existsSync(path.join(ACTIVE_DIR, 'pnpm-lock.yaml')) ? 'pnpm'
          : fs.existsSync(path.join(ACTIVE_DIR, 'yarn.lock')) ? 'yarn' : 'npm';
        const selected = ['test', 'typecheck', 'lint', 'build'].filter(name => typeof scripts[name] === 'string');
        if (!selected.length) throw new Error('package.json has no test, typecheck, lint, or build script.');
        for (const script of selected) {
          const args = manager === 'npm' ? ['run', script] : ['run', script];
          execFileSync(manager, args, { cwd: ACTIVE_DIR, stdio: 'inherit', env });
        }
      }
      console.log(`\n  ${C.green}All discovered project checks passed.${C.reset}`);
    } catch (error) {
      console.log(`\n  ${C.red}Verification failed or unavailable: ${error.message}${C.reset}`);
    }
    this.promptReturnToMenu();
  }

  runQuickAudit() {
    clearScreen();
    console.log(`\n  ${C.bgMagenta}${C.white}${C.bold} RUNNING SLITHER STATIC ANALYSIS ${C.reset}\n`);
    const env = { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` };
    try {
      if (!which('slither', env)) throw new Error('Slither is not installed or is not on PATH.');
      execFileSync('slither', ['.', '--exclude-dependencies', '--filter-paths', 'lib|test|script'], { cwd: ACTIVE_DIR, stdio: 'inherit', env });
      console.log(`\n  ${C.green}Slither exited successfully. Review its report before release.${C.reset}`);
    } catch (e) {
      console.log(`\n  ${C.yellow}Slither did not exit successfully: ${e.message}${C.reset}`);
    }
    this.promptReturnToMenu();
  }

  runQuickClinqy() {
    clearScreen();
    console.log(`\n  ${C.bgCyan}${C.white}${C.bold} INSPECTING ACTIVE BROWSER TAB (clinqy page read) ${C.reset}\n`);
    const env = { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` };
    try {
      execFileSync('clinqy', ['page', 'read'], { cwd: ACTIVE_DIR, stdio: 'inherit', env });
    } catch {
      console.log(`\n  ${C.yellow}Clinqy extension not connected. Ensure Chrome is running with extension.${C.reset}`);
    }
    this.promptReturnToMenu();
  }

  runQuickLog() {
    this.pauseRawMode();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const istTime = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    console.log(`\n  ${C.bold}Append AI Usage Entry (${istTime} IST)${C.reset}`);
    rl.question(`  Tool + Model: `, (tool) => {
      rl.question(`  Task (<= 12 words): `, (task) => {
        rl.question(`  Files changed: `, (files) => {
          rl.question(`  Human review notes: `, (review) => {
            rl.close();
            const logPath = path.join(ACTIVE_DIR, 'AI_USAGE.md');
            if (fs.existsSync(logPath)) {
              fs.appendFileSync(logPath, `| ${istTime} | ${tool || 'chaitucodes'} | ${task || 'feature'} | ${files || 'repo'} | ${review || 'verified by human'} | uncommitted |\n`);
              console.log(`\n  ${C.green}✔ Appended row to AI_USAGE.md${C.reset}\n`);
            }
            this.promptReturnToMenu();
          });
        });
      });
    });
  }

  async promptCustomOrchestration() {
    this.pauseRawMode();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`\n  ${C.bold}${C.yellow}› What should ChaituCodes do?${C.reset} `, async (prompt) => {
      rl.close();
      if (!prompt.trim()) {
        this.resumeRawMode();
        return;
      }
      this.resumeRawMode();
      this.startMission(prompt.trim(), { title: 'Custom mission' });
    });
  }

  async openCommandPalette() {
    this.pauseRawMode();
    clearScreen();
    console.log(`\n  ${C.bgCyan}${C.white}${C.bold} UNIVERSAL SLASH COMMAND PALETTE ${C.reset}\n`);
    console.log(`   ${C.cyan}/run${C.reset}             Start a task through Mission Control`);
    console.log(`   ${C.cyan}/test${C.reset}            Run detected local project checks`);
    console.log(`   ${C.cyan}/audit${C.reset}           Run Slither static security analyzer`);
    console.log(`   ${C.cyan}/qa${C.reset}              Read the active browser tab with Clinqy`);
    console.log(`   ${C.cyan}/ai-log${C.reset}          Append entry to AI_USAGE.md`);
    console.log(`   ${C.cyan}/diff${C.reset}            View recent git diffs in terminal`);
    console.log(`   ${C.cyan}/status${C.reset}          Print full system readiness status`);
    console.log(`   ${C.cyan}/quit${C.reset}            Exit ChaituCodes\n`);

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`  Type command (or Enter to cancel): `, (cmd) => {
      rl.close();
      const c = cmd.trim().toLowerCase();
      if (c === '/run' || c === '/orchestrate') this.promptCustomOrchestration();
      else if (c === '/test') this.runQuickTest();
      else if (c === '/audit') this.runQuickAudit();
      else if (c === '/qa') this.runQuickClinqy();
      else if (c === '/ai-log' || c === '/log') this.runQuickLog();
      else if (c === '/diff') {
        clearScreen();
        console.log(DiffViewer.getColoredDiff(ACTIVE_DIR, 50));
        this.promptReturnToMenu();
      } else if (c === '/status') {
        this.pauseRawMode();
        printReadinessStatus()
          .catch(error => console.error('Status check failed: ' + safeText(error?.message || error)))
          .finally(() => this.promptReturnToMenu());
      } else if (c === '/quit') this.exit();
      else {
        this.resumeRawMode();
      }
    });
  }

  async promptModelHubSearch() {
    this.pauseRawMode();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`  Search cached model IDs (Enter clears search): `, answer => {
      rl.close();
      this.modelHubSearch = safeText(answer, 180);
      this.modelHubPage = 0;
      this.selectedIndex = 0;
      this.resumeRawMode();
    });
  }

  promptReturnToMenu() {
    this.pauseRawMode();
    if (!process.stdin.isTTY) return;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`\n  ${C.dim}Press [Enter] to return to ChaituCodes Studio...${C.reset}`, () => {
      rl.close();
      this.resumeRawMode();
    });
  }
}

// Subcommand Handling
const args = COMMAND_LINE.args;
if (args.length === 0) {
  const app = new ChaituCodesApp();
  app.startInteractive();
} else {
  const sub = args[0].toLowerCase();
  switch (sub) {
    case 'orchestrate':
    case 'run':
      const task = args.slice(1).join(' ') || 'Inspect this project and suggest the next useful improvement';
      new OrchestrationEngine(ACTIVE_DIR, { env: providerRuntimeEnv() }).runPipeline(task, COMMAND_LINE.options).catch(error => { console.error(error.message); process.exitCode = 1; });
      break;
    case 'demo': {
      const demo = createSimulatedDemo();
      console.log('Running deterministic SIMULATED demo; no model/API calls.');
      demo.engine.runPipeline(demo.objective, { ...COMMAND_LINE.options, ...demo.options, dashboard: false })
        .then(result => { demo.cleanup(); if (!result.success) process.exitCode = 1; })
        .catch(error => {
          demo.cleanup();
          console.error('Simulated demo failed: ' + safeText(error?.message || error));
          process.exitCode = 1;
        });
      break;
    }
    case 'graph':
      console.log(GraphRenderer.renderArchitectureMap());
      break;
    case 'diff':
      console.log(DiffViewer.getColoredDiff(ACTIVE_DIR, 50));
      break;
    case 'test':
      const quickTestApp = new ChaituCodesApp();
      quickTestApp.runQuickTest();
      break;
    case 'audit':
      try {
        const env = { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:${process.env.PATH}` };
        if (!which('slither', env)) throw new Error('Slither is not installed or is not on PATH.');
        execFileSync('slither', ['.', '--exclude-dependencies', '--filter-paths', 'lib|test|script'], { cwd: ACTIVE_DIR, stdio: 'inherit', env });
      } catch (error) {
        console.error(`Slither failed or is unavailable: ${error.message}`);
        process.exitCode = 1;
      }
      break;
    case 'clinqy':
      const clinqyArgs = args.slice(1).length ? args.slice(1) : ['page', 'read'];
      execFileSync('clinqy', clinqyArgs, { cwd: ACTIVE_DIR, stdio: 'inherit', env: { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH}` } });
      break;
    case 'missions': {
      const store = new MissionStore({ stateDir: stateDirectory() });
      const missions = store.list();
      if (!missions.length) {
        console.log('No saved missions yet.');
        break;
      }
      console.log('SAVED MISSIONS');
      for (const mission of missions) {
        console.log(mission.id + ' · ' + mission.state + ' · ' + mission.completedCount + '/' + mission.taskCount + ' tasks · ' + mission.createdAt);
        console.log('  ' + safeText(mission.workspace));
      }
      break;
    }
    case 'resume': {
      const missionId = args[1];
      if (!missionId) {
        console.error('Usage: chaitucodes resume MISSION_ID');
        process.exitCode = 2;
        break;
      }
      const engine = new OrchestrationEngine(ACTIVE_DIR, { env: providerRuntimeEnv() });
      const promptForTask = process.stdin.isTTY ? task => new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question('Re-enter prompt for unfinished task ' + safeText(task.id) + ' (' + safeText(task.title) + ')\n> ', answer => {
          rl.close();
          resolve(answer);
        });
      }) : undefined;
      engine.resumeMission(missionId, { ...COMMAND_LINE.options, promptForTask })
        .catch(error => { console.error(error.message); process.exitCode = 1; });
      break;
    }
    case 'setup':
      runProviderSetupWizard().catch(error => {
        console.error('Provider setup failed: ' + safeText(error?.message || error));
        process.exitCode = 1;
      });
      break;
    case 'status':
      printReadinessStatus().catch(error => {
        console.error('Status check failed: ' + safeText(error?.message || error));
        process.exitCode = 1;
      });
      break;
    case 'help':
    case 'learn':
      {
        console.log(formatGuideText(HelpTour.renderInteractiveGuide()));
      }
      break;
    case 'models':
      if (args.length === 1) {
        printModelCatalog().catch(error => { console.error('Could not read model catalogs: ' + error.message); process.exitCode = 1; });
      } else {
        runModelCommand({
          args: args.slice(1),
          options: COMMAND_LINE.options,
          env: providerRuntimeEnv(),
          stateDir: stateDirectory()
        }).then(code => { if (code) process.exitCode = code === 2 ? 2 : 1; })
          .catch(error => { console.error('Models command failed: ' + safeText(error.message)); process.exitCode = 1; });
      }
      break;
    case 'mission': {
      const action = args[1];
      const missionId = args[2];
      if (!missionId) {
        console.error('Usage: chaitucodes mission <explain-routing|prepare|review|verify|apply|rollback> MISSION_ID');
        process.exitCode = 2;
        break;
      }
      try {
        const store = new MissionStore({ stateDir: stateDirectory() });
        const manager = new IntegrationManager({ stateDir: stateDirectory() });
        if (action === 'explain-routing') {
          const mission = store.load(missionId, { recoverInterrupted: false });
          console.log('ROUTING EXPLANATION · ' + mission.id);
          for (const task of mission.tasks) {
            const explanation = task.routingExplanation;
            console.log('\n' + safeText(task.id) + ' · ' + safeText(task.capability) + ' · assigned ' + safeText(task.agent || 'none'));
            console.log('  ' + safeText(task.routingReason || 'No saved routing reason.'));
            if (!explanation) { console.log('  No structured candidate explanation was saved.'); continue; }
            console.log('  filters: budget=' + safeText(explanation.budget_mode) + ' confidential=' + explanation.confidential + ' remote-opt-in=' + explanation.remote_workers_allowed);
            for (const candidate of explanation.candidates || []) {
              const status = candidate.eligible ? 'eligible' : 'filtered: ' + (candidate.filter_reasons || []).join(', ');
              console.log('  - ' + safeText(candidate.provider_id) + ' · ' + status + ' · ' + safeText(candidate.inference_state));
            }
          }
        } else if (action === 'prepare') {
          const taskIds = args.slice(3).filter(argument => !argument.startsWith('--'));
          const mission = store.load(missionId, { recoverInterrupted: false });
          const plan = manager.prepare(mission, taskIds);
          console.log('INTEGRATION PREPARATION · ' + plan.status + ' · ' + plan.id);
          console.log('Tasks: ' + plan.selectedTaskIds.map(safeText).join(', '));
          console.log('Files: ' + plan.changes.length);
          for (const conflict of plan.conflicts) console.log('CONFLICT · ' + safeText(conflict.path) + ' · ' + safeText(conflict.reason) + ' · ' + conflict.tasks.map(safeText).join(', '));
          if (plan.stagedWorkspace) console.log('Staged workspace: ' + safeText(plan.stagedWorkspace));
          console.log('Review with: chaitucodes mission review ' + missionId);
          console.log('Verify with an explicit local check before applying.');
          if (plan.conflicts.length) process.exitCode = 1;
        } else if (action === 'review') {
          const { plan, diff } = manager.review(missionId);
          console.log('INTEGRATION REVIEW · ' + plan.status + ' · ' + plan.id);
          console.log('Verification: ' + safeText(plan.verification?.status || 'not-run'));
          console.log('Tasks: ' + plan.selectedTaskIds.map(safeText).join(', '));
          console.log('Files: ' + plan.changes.length + (diff.truncated ? ' (preview truncated)' : ''));
          for (const file of diff.previews) {
            console.log('\n' + safeText(file.status.toUpperCase()) + ' ' + safeText(file.path));
            for (const line of file.lines) console.log(safeText(line));
          }
          for (const conflict of plan.conflicts || []) console.log('CONFLICT · ' + safeText(conflict.path) + ' · ' + safeText(conflict.reason));
        } else if (action === 'verify') {
          const commandIndex = args.indexOf('--command-json', 3);
          if (commandIndex < 0 || !args[commandIndex + 1]) throw new Error('Usage: chaitucodes mission verify MISSION_ID --command-json \'["npm","test"]\'');
          let command;
          try { command = JSON.parse(args[commandIndex + 1]); } catch { throw new Error('Verification command must be a JSON string array.'); }
          const result = manager.verify(missionId, command);
          console.log('VERIFICATION · ' + result.plan.verification.status.toUpperCase() + ' · ' + result.plan.verification.durationMs + ' ms');
          if (result.output) console.log(result.output);
          if (result.plan.verification.status !== 'passed') process.exitCode = 1;
        } else if (action === 'apply') {
          const result = manager.apply(missionId, { approve: args.includes('--approve'), allowUnverified: args.includes('--allow-unverified') });
          console.log('INTEGRATION APPLIED · ' + result.appliedFiles + ' file(s) · recovery: ' + safeText(result.transactionDir));
        } else if (action === 'rollback') {
          const result = manager.rollback(missionId, { approve: args.includes('--approve') });
          console.log('INTEGRATION ROLLED BACK · ' + result.restoredFiles + ' file(s) restored.');
        } else {
          console.error('Usage: chaitucodes mission <explain-routing|prepare|review|verify|apply|rollback> MISSION_ID');
          process.exitCode = 2;
        }
      } catch (error) {
        console.error(safeText(error.message));
        process.exitCode = 1;
      }
      break;
    }
    default:
      if (sub && !sub.startsWith('-')) {
        const objective = args.join(' ');
        new OrchestrationEngine(ACTIVE_DIR, { env: providerRuntimeEnv() }).runPipeline(objective, COMMAND_LINE.options)
          .catch(error => { console.error(error.message); process.exitCode = 1; });
      } else {
        console.log(`Unknown command: ${sub}`);
        console.log(`Usage: chaitucodes ["objective"] | chaitucodes [--workspace PATH] [--free-api] [--remote-workers|--confidential] [--global-concurrency N] [--provider-concurrency N] [--isolated-workers] [--persist-prompts] [setup|orchestrate|demo|resume ID|missions|mission <explain-routing|prepare|review|verify|apply|rollback> ID|graph|diff|test|audit|clinqy|models [sync|list|report|health|probe]|status|learn]`);
        process.exit(1);
      }
  }
}
