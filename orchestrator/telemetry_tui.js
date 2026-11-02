'use strict';

const readline = require('node:readline');
const { redactSensitive } = require('./redaction');

const COLORS = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', cyan: '\x1b[36m', green: '\x1b[32m',
  yellow: '\x1b[33m', red: '\x1b[31m', magenta: '\x1b[35m', gray: '\x1b[90m', white: '\x1b[37m'
};

const STATUS_STYLE = {
  QUEUED: ['○', COLORS.gray], RUNNING: ['●', COLORS.yellow], SUCCEEDED: ['✔', COLORS.green],
  FAILED: ['✖', COLORS.red], BLOCKED: ['⊘', COLORS.magenta], CANCELED: ['■', COLORS.gray],
  INTERRUPTED: ['↻', COLORS.yellow]
};

function safeText(value) {
  return redactSensitive(value)
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '')
    .replace(/[\x00-\x08\x0B-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

class TelemetryTUI {
  constructor(taskTitle) {
    this.taskTitle = taskTitle;
    this.scheduler = null;
    this.providers = [];
    this.tasks = [];
    this.currentPhase = 'PLAN READY';
    this.selectedIndex = 0;
    this.spinnerIndex = 0;
    this.timer = null;
    this.listeners = [];
    this.keypressHandler = null;
    this.onAddTask = null;
    this.budgetMode = 'configured-account';
    this.remoteWorkers = false;
    this.confidential = false;
  }

  setTasks(tasks) {
    this.tasks = tasks.map(task => ({ ...task }));
  }

  attach(scheduler, providers, { onAddTask, budgetMode = 'configured-account', remoteWorkers = false, confidential = false } = {}) {
    this.scheduler = scheduler;
    this.providers = providers || [];
    this.onAddTask = onAddTask || null;
    this.budgetMode = budgetMode;
    this.remoteWorkers = remoteWorkers;
    this.confidential = confidential;
    this.tasks = scheduler.getSnapshot();
    const onTask = task => { this.tasks = scheduler.getSnapshot(); this.render(); };
    const onRun = event => {
      this.currentPhase = event.state;
      this.tasks = scheduler.getSnapshot();
      this.render();
    };
    const onOutput = event => {
      const task = this.tasks.find(item => item.id === event.taskId);
      if (!task) return;
      task.outputTail = safeText((task.outputTail || '') + event.text).slice(-220);
    };
    scheduler.on('task', onTask);
    scheduler.on('run', onRun);
    scheduler.on('output', onOutput);
    this.listeners = [['task', onTask], ['run', onRun], ['output', onOutput]];
  }

  start() {
    if (process.stdin.isTTY) {
      process.stdin.resume();
      readline.emitKeypressEvents(process.stdin);
      process.stdin.setRawMode(true);
      this.keypressHandler = (str, key) => this.handleKey(str, key || {});
      process.stdin.on('keypress', this.keypressHandler);
    }
    this.render();
    if (process.stdout.isTTY) {
      this.timer = setInterval(() => {
        this.spinnerIndex = (this.spinnerIndex + 1) % 4;
        this.render();
      }, 450);
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.keypressHandler) process.stdin.removeListener('keypress', this.keypressHandler);
    this.keypressHandler = null;
    if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
    if (process.stdin.isTTY) process.stdin.pause();
    for (const [event, listener] of this.listeners) this.scheduler?.removeListener(event, listener);
    this.listeners = [];
    this.render();
  }

  setPhase(phase) {
    this.currentPhase = phase;
    this.render();
  }

  updateTaskStatus(taskId, status, detail = '') {
    const task = this.tasks.find(item => item.id === taskId);
    if (task) {
      task.status = status;
      if (detail) task.detail = detail;
    }
    this.render();
  }

  async handleKey(str, key) {
    if (!this.scheduler) return;
    if (key.ctrl && key.name === 'c') {
      this.scheduler.cancelAll();
      this.currentPhase = 'CANCEL REQUESTED';
      this.render();
      return;
    }
    if (key.name === 'up' || key.name === 'down') {
      if (this.tasks.length) {
        const direction = key.name === 'up' ? -1 : 1;
        this.selectedIndex = (this.selectedIndex + direction + this.tasks.length) % this.tasks.length;
        this.render();
      }
      return;
    }
    const name = String(key.name || str || '').toLowerCase();
    if (name === 'p') {
      if (this.scheduler.paused) this.scheduler.resume(); else this.scheduler.pause();
    } else if (name === 'return' || name === 'enter') {
      if (this.scheduler.paused) this.scheduler.resume();
      else if (this.currentPhase === 'IDLE') this.scheduler.complete();
    } else if (name === 'q') {
      if (this.currentPhase === 'IDLE' || this.scheduler.settled) this.scheduler.complete();
      else this.currentPhase = 'Workers are active. Press X to cancel all, or wait for IDLE.';
    } else if (name === 'x') {
      this.scheduler.cancelAll();
      this.currentPhase = 'CANCEL REQUESTED';
    } else if (name === 'c') {
      const task = this.tasks[this.selectedIndex];
      if (task) this.scheduler.cancel(task.id);
    } else if (name === 'r') {
      await this.reassignSelected();
    } else if (name === 'e') {
      await this.editSelectedPrompt();
    } else if (name === 'n') {
      await this.addTaskPrompt();
    }
    this.tasks = this.scheduler.getSnapshot();
    this.render();
  }

  async reassignSelected() {
    const task = this.tasks[this.selectedIndex];
    if (!task) return;
    const candidates = this.providers.filter(provider => {
      if (provider.status !== 'ready' || provider.orchestratable !== true) return false;
      if (!provider.capabilities?.includes(task.capability || 'code')) return false;
      if (this.budgetMode === 'free-only' && provider.costClass !== 'local' && !(provider.free === true && provider.costClass === 'free-tier')) return false;
      if (this.budgetMode === 'no-new-api-billing' && (provider.hosted === true || ['paid-api', 'account', 'free-tier', 'metered', 'trial'].includes(provider.costClass))) return false;
      return true;
    }).sort((a, b) => {
      const priority = value => ({ P0: 0, P1: 1, P2: 2 }[value] ?? 3);
      return priority(a.modelPriority) - priority(b.modelPriority) || a.label.localeCompare(b.label);
    });
    if (!candidates.length) {
      this.currentPhase = `No verified worker is ready for ${task.capability || 'code'}.`;
      return;
    }
    const currentIndex = candidates.findIndex(provider => provider.id === task.agent);
    const choices = candidates.slice(0, 12).map((provider, index) => `${index + 1}) ${safeText(provider.label).slice(0, 54)}`);
    if (candidates.length > 12) choices.push(`… ${candidates.length - 12} more; enter an exact provider id`);
    const answer = await this.promptLine(`\nCompatible workers for ${task.title}:\n${choices.join('\n')}\nChoose #, worker ID/name, or Enter to rotate\n> `);
    let next;
    if (!answer) next = candidates[(currentIndex + 1) % candidates.length];
    else if (/^\d+$/.test(answer)) next = candidates[Number(answer) - 1];
    else {
      const matches = candidates.filter(provider => provider.id.toLowerCase() === answer.toLowerCase() || provider.label.toLowerCase().includes(answer.toLowerCase()));
      if (matches.length === 1) next = matches[0];
      else if (matches.length > 1) {
        this.currentPhase = `Several workers match: ${matches.slice(0, 5).map(provider => provider.id).join(', ')}. Enter an exact worker ID.`;
        return;
      }
    }
    if (!next) {
      this.currentPhase = 'No worker matched that selection.';
      return;
    }
    try {
      this.scheduler.reassign(task.id, next.id);
      this.currentPhase = `${task.title} reassigned to ${next.label}`;
    } catch (error) {
      this.currentPhase = error.message;
    }
  }

  async promptLine(question) {
    if (this.keypressHandler) process.stdin.removeListener('keypress', this.keypressHandler);
    if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => rl.question(question, value => { rl.close(); resolve(value); }));
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      this.keypressHandler = (str, key) => this.handleKey(str, key || {});
      process.stdin.on('keypress', this.keypressHandler);
    }
    return answer.trim();
  }

  async editSelectedPrompt() {
    const task = this.tasks[this.selectedIndex];
    if (!task) return;
    if (!this.scheduler.paused || task.status !== 'QUEUED') {
      this.currentPhase = 'Pause the run and select a queued task before editing it.';
      return;
    }
    const prompt = await this.promptLine(`\nEdit prompt for “${task.title}”\n> `);
    if (!prompt) return;
    try {
      this.scheduler.updateTask(task.id, { prompt });
      this.currentPhase = `Updated ${task.title}`;
    } catch (error) {
      this.currentPhase = error.message;
    }
  }

  async addTaskPrompt() {
    if (!this.scheduler.paused) {
      this.currentPhase = 'Pause the run before adding a task.';
      return;
    }
    const title = await this.promptLine('\nNew task title\n> ');
    if (!title) return;
    const prompt = await this.promptLine('Task instructions\n> ');
    if (!prompt) return;
    const capability = await this.promptLine('Capability [code, review, testing, docs, frontend, solidity, planning]\n> ') || 'code';
    try {
      const task = this.onAddTask ? await this.onAddTask({ title, prompt, capability }) : null;
      if (!task) throw new Error('The orchestrator could not create the task.');
      this.scheduler.addTask(task);
      this.currentPhase = `Added ${title}`;
      this.selectedIndex = this.tasks.length;
    } catch (error) {
      this.currentPhase = error.message;
    }
  }

  render() {
    if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
    const width = Math.max(70, Math.min(120, (process.stdout.columns || 100) - 2));
    const title = safeText(this.taskTitle).slice(0, width - 22);
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const active = this.scheduler?.active.size || 0;
    const queued = this.tasks.filter(task => task.status === 'QUEUED').length;
    const done = this.tasks.filter(task => task.status === 'SUCCEEDED').length;
    const spin = ['◴', '◷', '◶', '◵'][this.spinnerIndex];

    console.log(`${COLORS.cyan}${COLORS.bold}CHAITUCODES  /  MISSION CONTROL${COLORS.reset} ${COLORS.gray}· ${now}${COLORS.reset}`);
    console.log(`${COLORS.bold}Objective${COLORS.reset}  ${title}`);
    console.log(`${COLORS.dim}${this.currentPhase}${COLORS.reset}  ${COLORS.gray}workers ${active}/${this.scheduler?.concurrency || 0} · queued ${queued} · completed ${done}/${this.tasks.length}${COLORS.reset}`);
    console.log(`${COLORS.gray}${'─'.repeat(width)}${COLORS.reset}`);

    console.log(`${COLORS.bold}PROVIDERS${COLORS.reset}`);
    const modelWorkers = this.providers.filter(provider => provider.kind === 'api-model');
    const visibleProviders = this.providers.filter(provider => provider.kind !== 'api-model');
    for (const provider of visibleProviders) {
      const glyph = provider.status === 'ready' && provider.orchestratable ? `${COLORS.green}●${COLORS.reset}`
        : provider.status === 'available' && provider.mode === 'catalog' ? `${COLORS.green}●${COLORS.reset}`
          : provider.status === 'interactive-only' ? `${COLORS.yellow}◇${COLORS.reset}` : `${COLORS.gray}○${COLORS.reset}`;
      const version = provider.version ? ` ${safeText(provider.version).slice(0, 32)}` : '';
      const mode = provider.mode === 'catalog' ? 'catalog' : provider.orchestratable ? 'worker' : provider.mode === 'api' || provider.mode === 'local-api' ? 'planner' : 'launch only';
      const cost = provider.costClass === 'local' ? 'local' : provider.costClass === 'free-tier' ? 'free tier' : provider.costClass || 'account';
      console.log(`  ${glyph} ${safeText(provider.label).slice(0, 24).padEnd(24)} ${COLORS.dim}${mode} · ${cost}${version}${COLORS.reset}`);
      if (this.remoteWorkers && provider.id === 'catalog:kilo' && /log/i.test(provider.privacy || '')) {
        console.log(`    ${COLORS.yellow}Kilo Auto Free may route prompts and outputs through providers that log or use them for improvement.${COLORS.reset}`);
      }
    }
    if (modelWorkers.length) {
      const groups = new Map();
      for (const provider of modelWorkers) groups.set(provider.gatewayId, (groups.get(provider.gatewayId) || 0) + 1);
      console.log(`  ${COLORS.green}●${COLORS.reset} Remote model pool ${[...groups].map(([gateway, count]) => `${safeText(gateway)} ${count}`).join(' · ')}`);
    }
    if (!this.providers.length) console.log('  No providers detected.');
    if (this.remoteWorkers) console.log(`  ${COLORS.yellow}Remote mode is on: selected workers may receive prompt and file contents; no shell/test tool.${COLORS.reset}`);
    if (this.confidential) console.log(`  ${COLORS.green}Confidential mode: only local workers are eligible.${COLORS.reset}`);

    console.log(`\n${COLORS.bold}TASK GRAPH${COLORS.reset} ${COLORS.gray}(↑/↓ select)${COLORS.reset}`);
    if (!this.tasks.length) console.log('  No tasks were planned.');
    this.tasks.forEach((task, index) => {
      const [icon, color] = STATUS_STYLE[task.status] || ['?', COLORS.gray];
      const selected = index === this.selectedIndex ? `${COLORS.cyan}›${COLORS.reset}` : ' ';
      const deps = task.dependencies?.length ? ` ← ${task.dependencies.join(', ')}` : '';
      const assigned = this.providers.find(provider => provider.id === task.agent);
      const actualModel = task.result?.model && task.result.model !== assigned?.modelId ? ` → ${task.result.model}` : '';
      const agent = task.agent ? `  ·  ${safeText(assigned?.label || task.agent)}${safeText(actualModel)}` : '  ·  unassigned';
      const row = `${selected} ${color}${icon} ${task.status.padEnd(9)}${COLORS.reset} ${safeText(task.title).slice(0, 36)}${COLORS.dim}${safeText(agent)}${safeText(deps)}${COLORS.reset}`;
      console.log(row.slice(0, width + 30));
      if (index === this.selectedIndex) {
        if (task.error || task.detail || task.routingReason) {
          console.log(`    ${COLORS.dim}${safeText(task.error || task.detail || task.routingReason).slice(-width + 8)}${COLORS.reset}`);
        }
        if (task.outputTail) console.log(`    ${COLORS.gray}${spin} ${task.outputTail.replace(/\s+/g, ' ').slice(-width + 8)}${COLORS.reset}`);
      }
    });

    console.log(`\n${COLORS.gray}${'─'.repeat(width)}${COLORS.reset}`);
    console.log(`${COLORS.bold}CONTROLS${COLORS.reset}  ${COLORS.cyan}Enter${COLORS.reset} start/resume/finish-idle  ${COLORS.cyan}P${COLORS.reset} pause/resume  ${COLORS.cyan}R${COLORS.reset} choose/rotate worker  ${COLORS.cyan}E${COLORS.reset} edit prompt`);
    console.log(`          ${COLORS.cyan}N${COLORS.reset} add task  ${COLORS.cyan}C${COLORS.reset} cancel selected  ${COLORS.cyan}X${COLORS.reset} cancel all  ${COLORS.cyan}Q${COLORS.reset} finish when idle`);
  }
}

module.exports = { TelemetryTUI, safeText };
