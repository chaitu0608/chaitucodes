#!/usr/bin/env node

/**
 * CHAITUCODES // UNIFIED AGENT SWITCHER & MULTI-AGENT ORCHESTRATION STUDIO
 * Author: Chaitanya (chaitu0608)
 * Built for: Project-agnostic local agent orchestration
 * 
 * Features:
 * - Multi-Tab Cyberpunk Visual TUI (Launcher, Orchestrator, DAG Flowchart, Diffs/QA, Guide)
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

// Color Palette
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  brightCyan: '\x1b[96m',
  magenta: '\x1b[35m',
  brightMagenta: '\x1b[95m',
  green: '\x1b[32m',
  brightGreen: '\x1b[92m',
  yellow: '\x1b[33m',
  brightYellow: '\x1b[93m',
  blue: '\x1b[34m',
  red: '\x1b[31m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  bgBlue: '\x1b[44m',
  bgMagenta: '\x1b[45m',
  bgCyan: '\x1b[46m',
  inverse: '\x1b[7m'
};

function parseCommandLine(rawArgs) {
  const options = { workspace: process.cwd(), allowFreeApi: false, remoteWorkers: false, confidential: false, budgetMode: 'configured-account', globalConcurrency: Number(process.env.CHAITUCODES_GLOBAL_CONCURRENCY || 8), isolatedWorkers: false, persistPrompts: false };
  const args = [];
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === '--workspace' && rawArgs[index + 1]) options.workspace = path.resolve(rawArgs[++index]);
    else if (arg === '--free-api') options.allowFreeApi = true;
    else if (arg === '--remote-workers') options.remoteWorkers = true;
    else if (arg === '--confidential') options.confidential = true;
    else if (arg === '--budget' && rawArgs[index + 1]) options.budgetMode = rawArgs[++index];
    else if (arg === '--concurrency' && rawArgs[index + 1]) options.concurrency = Number(rawArgs[++index]);
    else if (arg === '--global-concurrency' && rawArgs[index + 1]) options.globalConcurrency = Number(rawArgs[++index]);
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
  return { args, options };
}

async function printModelCatalog() {
  const gateways = await discoverGateways({ env: process.env, includeUnconfigured: true });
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
    const suffix = tool.id === 'cursor' ? ' · IDE only' : tool.id === 'clinqy' ? ' · read-only QA' : ' · auth unverified';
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
    this.currentTab = 1; // 1: Launcher, 2: Orchestrator, 3: DAG Map, 4: Diffs & QA, 5: Guide
    this.selectedIndex = 0;
    this.workspace = getWorkspaceInfo();
    this.isRawMode = false;
    this.keypressHandler = null;
    this.keyListenerAttached = false;
  }

  renderHeader() {
    console.clear();
    console.log(`${C.brightCyan}${C.bold}`);
    console.log(`  ██████╗██╗  ██╗ █████╗ ██╗████████╗██╗   ██╗ ██████╗ ██████╗ ██████╗ ███████╗███████╗`);
    console.log(` ██╔════╝██║  ██║██╔══██╗██║╚══██╔══╝██║   ██║██╔════╝██╔═══██╗██╔══██╗██╔════╝██╔════╝`);
    console.log(` ██║     ███████║███████║██║   ██║   ██║   ██║██║     ██║   ██║██║  ██║█████╗  ███████╗`);
    console.log(` ██║     ██╔══██║██╔══██║██║   ██║   ██║   ██║██║     ██║   ██║██║  ██║██╔══╝  ╚════██║`);
    console.log(` ╚██████╗██║  ██║██║  ██║██║   ██║   ╚██████╔╝╚██████╗╚██████╔╝██████╔╝███████╗███████║`);
    console.log(`  ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝   ╚═╝    ╚═════╝  ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝╚══════╝`);
    console.log(`${C.reset}`);

    // Tab Navigation Bar
    const tabs = [
      { id: 1, label: '[1] 🚀 LAUNCHER' },
      { id: 2, label: '[2] ⚡ ORCHESTRATOR' },
      { id: 3, label: '[3] 📊 VISUAL DAG' },
      { id: 4, label: '[4] 🔍 DIFFS & QA' },
      { id: 5, label: '[5] 📖 AGENT GUIDE' }
    ];

    const tabLine = tabs.map(t => {
      if (t.id === this.currentTab) {
        return `${C.bgMagenta}${C.white}${C.bold} ${t.label} ${C.reset}`;
      }
      return `${C.gray} ${t.label} ${C.reset}`;
    }).join(' ');

    console.log(`  ${tabLine}\n`);

    // Workspace Bar
    const ws = this.workspace;
    const signals = ws.projectSignals.length ? ws.projectSignals.join(', ') : 'general project';
    console.log(`  ${C.dim}Workspace:${C.reset} ${C.brightGreen}${ws.dir}${C.reset} ${C.gray}│${C.reset} ${C.yellow}Git: ${ws.gitBranch}${C.reset} ${ws.gitDirty ? `${C.red}● dirty${C.reset}` : `${C.green}● clean${C.reset}`} ${C.gray}│${C.reset} Signals: ${signals}`);
    console.log(`  ${C.gray}${'─'.repeat(76)}${C.reset}\n`);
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
    console.log(`  ${C.bold}${C.white}CHOOSE AN AGENT PLATFORM TO LAUNCH (Use ↑/↓, Enter to launch):${C.reset}\n`);
    TOOLS.forEach((tool, idx) => {
      const isSelected = idx === this.selectedIndex;
      const st = getToolStatus(tool);
      const prefix = isSelected ? `${C.brightCyan}${C.bold} ► [${idx + 1}]${C.reset}` : `   ${C.gray}[${idx + 1}]${C.reset}`;
      const badge = st.installed ? `${C.green}● Installed${C.reset} ${C.dim}(${st.version})${C.reset}` : `${C.red}○ Offline${C.reset}`;
      const name = isSelected ? `${C.inverse} ${tool.name.padEnd(24)} ${C.reset}` : `${C.bold}${tool.name.padEnd(25)}${C.reset}`;

      console.log(`  ${prefix} ${tool.icon} ${name} ${badge}`);
      console.log(`       ${C.gray}${tool.desc}${C.reset}`);
    });

    console.log(`\n  ${C.bold}${C.magenta}QUICK WORKFLOW ACTIONS:${C.reset}`);
    console.log(`   ${C.brightMagenta}[T]${C.reset} 🧪 Run detected project checks`);
    console.log(`   ${C.brightMagenta}[S]${C.reset} 🛡️  Security Audit (${C.dim}slither . static analysis${C.reset})`);
    console.log(`   ${C.brightMagenta}[C]${C.reset} 🌐 Inspect Live Browser (${C.dim}clinqy page read${C.reset})`);
    console.log(`   ${C.brightMagenta}[L]${C.reset} 📝 Log AI Usage (if AI_USAGE.md exists)`);
  }

  renderOrchestratorTab() {
    console.log(`  ${C.bold}${C.white}TASK STARTER TEMPLATES (Use ↑/↓, Enter to run):${C.reset}\n`);
    PRESETS.forEach((preset, idx) => {
      const isSelected = idx === this.selectedIndex;
      const prefix = isSelected ? `${C.brightMagenta}${C.bold} ► [${idx + 1}]${C.reset}` : `   ${C.gray}[${idx + 1}]${C.reset}`;
      const title = isSelected ? `${C.inverse} ${preset.title.padEnd(46)} ${C.reset}` : `${C.bold}${preset.title.padEnd(47)}${C.reset}`;

      console.log(`  ${prefix} 🚀 ${title}`);
      console.log(`       ${C.gray}${preset.desc}${C.reset}`);
    });

    console.log(`\n  ${C.bold}${C.cyan}[Enter Custom Goal]${C.reset} Press ${C.bold}[O]${C.reset} to type any feature prompt for the Autonomous Engine.`);
  }

  renderDAGTab() {
    console.log(GraphRenderer.renderArchitectureMap());
  }

  renderDiffsTab() {
    console.log(`  ${C.bold}${C.white}WORKSPACE AUDIT & LIVE CLINQY BROWSER CONTEXT:${C.reset}\n`);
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
    console.log(HelpTour.renderInteractiveGuide());
  }

  renderFooter() {
    console.log(`\n  ${C.gray}${'─'.repeat(76)}${C.reset}`);
    console.log(`  ${C.dim}Shortcuts: ${C.reset}${C.cyan}[Tab/1-5]${C.reset} Change Tab  ${C.cyan}[↑/↓]${C.reset} Select  ${C.cyan}[Enter]${C.reset} Run  ${C.cyan}[/]${C.reset} Slash Cmds  ${C.cyan}[Q]${C.reset} Quit`);
  }

  draw() {
    this.renderHeader();
    this.renderTabContent();
    this.renderFooter();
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

    this.keypressHandler = async (str, key) => {
      if (!key) return;

      // Global Quit
      if ((key.ctrl && key.name === 'c') || key.name === 'q') {
        this.exit();
      }

      // Tab Switching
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

      // Arrow Navigation
      if (key.name === 'up') {
        const max = this.currentTab === 1 ? TOOLS.length : (this.currentTab === 2 ? PRESETS.length : 1);
        this.selectedIndex = (this.selectedIndex - 1 + max) % max;
        this.draw();
        return;
      }

      if (key.name === 'down') {
        const max = this.currentTab === 1 ? TOOLS.length : (this.currentTab === 2 ? PRESETS.length : 1);
        this.selectedIndex = (this.selectedIndex + 1) % max;
        this.draw();
        return;
      }

      // Slash Command Palette Trigger
      if (str === '/') {
        await this.openCommandPalette();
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
          const selectedTool = TOOLS[this.selectedIndex];
          this.pauseRawMode();
          this.launchTool(selectedTool.id);
        } else if (this.currentTab === 2) {
          const selectedPreset = PRESETS[this.selectedIndex];
          this.pauseRawMode();
          console.clear();
          console.log(`\n  ${C.bgMagenta}${C.white}${C.bold} LAUNCHING PRESET: ${selectedPreset.title} ${C.reset}\n`);
          const engine = new OrchestrationEngine(ACTIVE_DIR);
          await engine.runPipeline(selectedPreset.prompt, COMMAND_LINE.options);
          this.promptReturnToMenu();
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

  exit() {
    this.pauseRawMode();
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
    console.clear();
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
    console.clear();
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
    console.clear();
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
    rl.question(`\n  ${C.bold}${C.yellow}Enter feature or task prompt for autonomous engine:${C.reset}\n  > `, async (prompt) => {
      rl.close();
      if (!prompt.trim()) {
        this.resumeRawMode();
        return;
      }
      console.clear();
      const engine = new OrchestrationEngine(ACTIVE_DIR);
      await engine.runPipeline(prompt.trim(), COMMAND_LINE.options);
      this.promptReturnToMenu();
    });
  }

  async openCommandPalette() {
    this.pauseRawMode();
    console.clear();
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
        console.clear();
        console.log(DiffViewer.getColoredDiff(ACTIVE_DIR, 50));
        this.promptReturnToMenu();
      } else if (c === '/status') {
        this.resumeRawMode();
      } else if (c === '/quit') this.exit();
      else {
        this.resumeRawMode();
      }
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
      new OrchestrationEngine(ACTIVE_DIR).runPipeline(task, COMMAND_LINE.options).catch(error => { console.error(error.message); process.exitCode = 1; });
      break;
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
      const store = new MissionStore({ stateDir: path.join(process.env.HOME || os.homedir(), '.chaitucodes', 'state') });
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
      const engine = new OrchestrationEngine(ACTIVE_DIR);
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
    case 'status':
      const app = new ChaituCodesApp();
      app.renderHeader();
      app.renderLauncherTab();
      app.renderFooter();
      break;
    case 'help':
    case 'learn':
      console.log(HelpTour.renderInteractiveGuide());
      break;
    case 'models':
      printModelCatalog().catch(error => { console.error(`Could not read model catalogs: ${error.message}`); process.exitCode = 1; });
      break;
    default:
      console.log(`Unknown command: ${sub}`);
      console.log(`Usage: chaitucodes [--workspace PATH] [--free-api] [--remote-workers|--confidential] [--global-concurrency N] [--isolated-workers] [--persist-prompts] [orchestrate|resume ID|missions|graph|diff|test|audit|clinqy|models|status|learn]`);
      process.exit(1);
  }
}
