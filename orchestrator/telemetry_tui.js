'use strict';

const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { redactSensitive } = require('./redaction');
const { diffWorkspaceTrees, findWorkspaceConflicts, within } = require('./workspace_isolator');
const { selectProvider } = require('./provider_registry');
const { GraphRenderer } = require('../ui/graph_renderer');

const COLOR_ENABLED = !Object.prototype.hasOwnProperty.call(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb';
const color = value => COLOR_ENABLED ? value : '';
const COLORS = {
  reset: color('\x1b[0m'), bold: color('\x1b[1m'), dim: color('\x1b[2m'), cyan: color('\x1b[36m'), green: color('\x1b[32m'),
  yellow: color('\x1b[33m'), red: color('\x1b[31m'), magenta: color('\x1b[35m'), gray: color('\x1b[90m'), white: color('\x1b[37m')
};

const STATUS_STYLE = {
  QUEUED: ['○', COLORS.gray], RUNNING: ['●', COLORS.yellow], SUCCEEDED: ['✔', COLORS.green],
  FAILED: ['✖', COLORS.red], BLOCKED: ['⊘', COLORS.magenta], CANCELED: ['■', COLORS.gray],
  INTERRUPTED: ['↻', COLORS.yellow]
};
const MAX_OUTPUT_STREAMS = 64;
const MAX_LOG_WORKERS = 64;
const MAX_LOGS_PER_WORKER = 100;
const MAX_TIMELINE_EVENTS = 100;
const LAYOUT_PRESETS = [1, 2, 4, 6, 8];

function safeText(value) {
  return redactSensitive(value)
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '')
    .replace(/[\x00-\x1F\x7F-\x9F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeOutputText(value) {
  return redactSensitive(value)
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '')
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function displayWidth(value) {
  let width = 0;
  for (const character of Array.from(String(value || ''))) {
    const code = character.codePointAt(0);
    if (code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0x0300 && code <= 0x036f)) continue;
    width += code >= 0x1100 && (
      code <= 0x115f || code === 0x2329 || code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff)
    ) ? 2 : 1;
  }
  return width;
}

function fitText(value, width) {
  const text = safeText(value);
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  const output = [];
  let used = 0;
  for (const character of Array.from(text)) {
    const next = displayWidth(character);
    if (used + next > Math.max(0, width - 1)) break;
    output.push(character);
    used += next;
  }
  return output.join('') + (width > 1 ? '…' : '');
}

function wrapText(value, width) {
  const text = safeText(value);
  const output = [];
  let line = '';
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const wordWidth = displayWidth(word);
    const separator = line ? 1 : 0;
    if (line && used + separator + wordWidth <= width) {
      line += ` ${word}`;
      used += 1 + wordWidth;
      continue;
    }
    if (line) output.push(line);
    if (wordWidth <= width) {
      line = word;
      used = wordWidth;
    } else {
      line = fitText(word, width);
      used = displayWidth(line);
      output.push(line);
      line = '';
      used = 0;
    }
  }
  if (line) output.push(line);
  return output.length ? output : [''];
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function normalizeTask(task) {
  return { ...task, status: task.status || task.initialStatus || 'QUEUED', dependencies: [...(task.dependencies || [])] };
}

class TelemetryTUI {
  constructor(taskTitle, { embedded = false, onUpdate = null, plainMode = process.env.CHAITUCODES_PLAIN_TUI === '1', confirmAction = null } = {}) {
    this.taskTitle = taskTitle;
    this.embedded = embedded;
    this.onUpdate = onUpdate;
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
    this.globalConcurrency = 8;
    this.providerConcurrency = 2;
    this.capacityProvider = null;
    this.missionId = null;
    this.objective = '';
    this.planningSource = '';
    this.baseWorkspacePath = null;
    this.isolationRoot = null;
    this.simulated = false;
    this.workerStates = new Map();
    this.checkpoints = new Map();
    this.lastCheckpointAt = null;
    this.outputBuffers = new Map();
    this.workerLogs = new Map();
    this.lastSafeOutput = new Map();
    this.outputTailTaskIds = new Map();
    this.logs = [];
    this.logLimit = 100;
    this.timeline = [];
    this.taskStatusCache = new Map();
    this.capacitySnapshot = null;
    this.capacityRefreshPending = false;
    this.layoutIndex = 2;
    this.logScrollOffset = 0;
    this.plainMode = plainMode === true;
    this.readOnly = false;
    this.confirmAction = typeof confirmAction === 'function' ? confirmAction : null;
    this.resizeHandler = null;
    this.updateTimer = null;
    this.viewMode = 'overview';
    this.promptLifecycle = null;
  }

  setTasks(tasks) {
    this.tasks = tasks.map(normalizeTask);
  }

  setPromptLifecycle(lifecycle) {
    this.promptLifecycle = lifecycle || null;
  }

  attach(scheduler, providers, {
    onAddTask, budgetMode = 'configured-account', remoteWorkers = false, confidential = false,
    globalConcurrency = 8, providerConcurrency = 2, capacityProvider = null, mission = null, simulated = false,
    readOnly = false, onUpdate = null
  } = {}) {
    this.scheduler = scheduler;
    this.providers = providers || [];
    this.onAddTask = onAddTask || null;
    this.budgetMode = budgetMode;
    this.remoteWorkers = remoteWorkers;
    this.confidential = confidential;
    this.globalConcurrency = globalConcurrency;
    this.providerConcurrency = providerConcurrency;
    this.capacityProvider = capacityProvider;
    this.onUpdate = onUpdate || this.onUpdate;
    this.simulated = simulated === true;
    this.readOnly = readOnly === true;
    this.missionId = mission?.id || this.missionId;
    this.objective = mission?.objective || this.objective;
    this.planningSource = mission?.planningSource || this.planningSource;
    this.baseWorkspacePath = mission?.baseWorkspacePath || this.baseWorkspacePath;
    this.isolationRoot = mission?.isolationRoot || this.isolationRoot;
    const initialTasks = scheduler.getSnapshot();
    if (initialTasks.length) this.tasks = initialTasks.map(normalizeTask);
    const onTask = task => {
      const previous = this.taskStatusCache.get(task.id);
      this.taskStatusCache.set(task.id, task.status);
      this.tasks = scheduler.getSnapshot();
      if (previous !== task.status) this.recordTimeline(`${safeText(task.title || task.id)} → ${task.status}`);
      this.refreshCapacity();
      this.requestRender();
    };
    const onRun = event => {
      this.currentPhase = event.state;
      this.tasks = scheduler.getSnapshot();
      this.recordTimeline(`Mission ${event.state.toLowerCase()}`);
      this.refreshCapacity();
      this.requestRender();
    };
    const onOutput = event => {
      const task = this.tasks.find(item => item.id === event.taskId);
      if (!task) return;
      this.appendOutput(event);
      this.requestRender();
    };
    const onWorkerStart = event => {
      this.workerStates.set(event.taskId, {
        state: 'RUNNING', provider: event.provider, configuredModel: event.model || null,
        executionMode: event.executionMode || (this.simulated ? 'simulated' : 'live'),
        startedAt: event.startedAt || new Date().toISOString(), startedMonotonic: performance.now(),
        workspaceDir: event.workspaceDir || null
      });
      this.recordTimeline(`${safeText(event.provider || 'worker')} started task ${safeText(event.taskId)}`);
      this.refreshCapacity();
      this.requestRender();
    };
    const onWorkerProcess = event => {
      const previous = this.workerStates.get(event.taskId) || {};
      this.workerStates.set(event.taskId, {
        ...previous, state: 'RUNNING', provider: event.provider || previous.provider,
        configuredModel: event.model || previous.configuredModel,
        executionMode: event.executionMode || previous.executionMode,
        pid: Number.isInteger(event.pid) ? event.pid : null,
        workspaceDir: event.workspaceDir || previous.workspaceDir || null
      });
      this.recordTimeline(`${safeText(event.provider || previous.provider || 'Worker')} process connected` + (Number.isInteger(event.pid) ? ` · PID ${event.pid}` : ''));
      this.requestRender();
    };
    const onWorkerWaiting = event => {
      this.workerStates.set(event.taskId, { state: 'WAITING SLOT', provider: event.provider, waitingAt: event.waitingAt || new Date().toISOString() });
      this.recordTimeline(`${safeText(event.provider || 'Worker')} waiting for a slot`);
      this.refreshCapacity();
      this.requestRender();
    };
    const onWorkerEnd = event => {
      const previous = this.workerStates.get(event.taskId) || {};
      this.workerStates.set(event.taskId, {
        ...previous, state: 'FINISHED', provider: event.provider || previous.provider,
        finishedAt: event.finishedAt || new Date().toISOString(), finishedMonotonic: performance.now()
      });
      this.recordTimeline(`${safeText(event.provider || previous.provider || 'Worker')} finished task ${safeText(event.taskId)}`);
      this.refreshCapacity();
      this.requestRender();
    };
    const onCheckpoint = event => {
      if (event.taskId) this.checkpoints.set(event.taskId, event.savedAt || new Date().toISOString());
      this.lastCheckpointAt = event.savedAt || new Date().toISOString();
      this.recordTimeline(event.taskId ? `Checkpoint saved for ${safeText(event.taskId)}` : 'Mission checkpoint saved');
      this.requestRender();
    };
    scheduler.on('task', onTask);
    scheduler.on('run', onRun);
    scheduler.on('output', onOutput);
    scheduler.on('worker-start', onWorkerStart);
    scheduler.on('worker-process', onWorkerProcess);
    scheduler.on('worker-waiting', onWorkerWaiting);
    scheduler.on('worker-end', onWorkerEnd);
    scheduler.on('checkpoint', onCheckpoint);
    this.listeners = [
      ['task', onTask], ['run', onRun], ['output', onOutput],
      ['worker-start', onWorkerStart], ['worker-process', onWorkerProcess],
      ['worker-waiting', onWorkerWaiting], ['worker-end', onWorkerEnd], ['checkpoint', onCheckpoint]
    ];
    for (const task of initialTasks) this.taskStatusCache.set(task.id, task.status);
    this.refreshCapacity();
  }

  recordTimeline(text) {
    const clean = safeText(text).slice(0, 220);
    if (!clean) return;
    const at = new Date().toISOString().slice(11, 19);
    this.timeline.push({ at, text: clean });
    if (this.timeline.length > MAX_TIMELINE_EVENTS) this.timeline.splice(0, this.timeline.length - MAX_TIMELINE_EVENTS);
  }

  refreshCapacity() {
    if (!this.capacityProvider || this.capacityRefreshPending) return;
    this.capacityRefreshPending = true;
    let result;
    try { result = this.capacityProvider(); }
    catch { this.capacityRefreshPending = false; return; }
    const save = snapshot => {
      if (snapshot && typeof snapshot === 'object') this.capacitySnapshot = snapshot;
      this.capacityRefreshPending = false;
      if (this.embedded && this.scheduler && !this.scheduler.settled) this.onUpdate?.();
    };
    if (!result || typeof result.then !== 'function') { save(result); return; }
    Promise.resolve(result).then(save, () => { this.capacityRefreshPending = false; });
  }

  appendOutput(event) {
    const key = `${event.taskId}:${event.channel || 'stdout'}`;
    const task = this.tasks.find(item => item.id === event.taskId);
    if (!task) return;
    if (!this.outputBuffers.has(key) && this.outputBuffers.size >= MAX_OUTPUT_STREAMS) {
      const oldest = this.outputBuffers.keys().next().value;
      this.outputBuffers.delete(oldest);
      this.lastSafeOutput.delete(oldest);
    }
    const combined = ((this.outputBuffers.get(key) || '') + String(event.text || '')).slice(-4096);
    this.outputBuffers.delete(key);
    this.outputBuffers.set(key, combined);
    const safe = safeOutputText(combined).slice(-640);
    if (!this.outputTailTaskIds.has(event.taskId) && this.outputTailTaskIds.size >= MAX_LOG_WORKERS) {
      const oldestTaskId = this.outputTailTaskIds.keys().next().value;
      this.outputTailTaskIds.delete(oldestTaskId);
      const oldestTask = this.tasks.find(item => item.id === oldestTaskId);
      if (oldestTask) delete oldestTask.outputTail;
      this.workerLogs.delete(oldestTaskId);
      for (const streamKey of this.outputBuffers.keys()) {
        if (streamKey.startsWith(`${oldestTaskId}:`)) {
          this.outputBuffers.delete(streamKey);
          this.lastSafeOutput.delete(streamKey);
        }
      }
    }
    this.outputTailTaskIds.delete(event.taskId);
    this.outputTailTaskIds.set(event.taskId, true);
    task.outputTail = safe;
    const allLines = safe.split(/\r?\n/).filter(Boolean);
    const completeLineOutput = /[\r\n]$/.test(combined);
    const lines = completeLineOutput ? allLines : allLines.slice(0, -1);
    const at = new Date().toISOString().slice(11, 19);
    if (!lines.length) return;
    const previous = this.lastSafeOutput.get(key) || { lines: [] };
    let overlap = 0;
    for (let count = Math.min(previous.lines.length, lines.length); count > 0; count -= 1) {
      const same = previous.lines.slice(-count).every((line, index) => line === lines[index]);
      if (same) { overlap = count; break; }
    }
    let freshLines = lines.slice(overlap);
    if (previous.lines.length === 1 && lines.length === 1 && lines[0].startsWith(previous.lines[0])) freshLines = [];
    this.lastSafeOutput.set(key, { lines: lines.slice(-MAX_LOGS_PER_WORKER), safe });
    if (!this.workerLogs.has(event.taskId) && this.workerLogs.size >= MAX_LOG_WORKERS) {
      this.workerLogs.delete(this.workerLogs.keys().next().value);
    }
    if (!this.workerLogs.has(event.taskId)) this.workerLogs.set(event.taskId, []);
    const workerLog = this.workerLogs.get(event.taskId);
    for (const line of freshLines.slice(-MAX_LOGS_PER_WORKER)) {
      const entry = { at, taskId: event.taskId, channel: event.channel || 'stdout', text: fitText(line, 280) };
      if (entry.text) workerLog.push(entry);
      this.logs.push(entry);
    }
    if (workerLog.length > MAX_LOGS_PER_WORKER) workerLog.splice(0, workerLog.length - MAX_LOGS_PER_WORKER);
    if (this.logs.length > this.logLimit) this.logs.splice(0, this.logs.length - this.logLimit);
  }

  requestRender() {
    if (this.updateTimer) return;
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      if (this.embedded) this.onUpdate?.();
      else this.render();
    }, this.plainMode ? 750 : 80);
    this.updateTimer.unref?.();
  }

  startEmbedded() {
    this.embedded = true;
    this.onUpdate?.();
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.refreshCapacity();
        this.onUpdate?.();
      }, 1000);
      this.timer.unref?.();
    }
  }

  start() {
    if (process.stdin.isTTY) {
      process.stdin.resume();
      readline.emitKeypressEvents(process.stdin);
      process.stdin.setRawMode(true);
      this.keypressHandler = (str, key) => this.handleKey(str, key || {});
      process.stdin.on('keypress', this.keypressHandler);
    }
    this.resizeHandler = () => this.requestRender();
    process.stdout.on('resize', this.resizeHandler);
    this.render();
    if (process.stdout.isTTY) {
      this.timer = setInterval(() => {
        this.render();
      }, 1000);
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.updateTimer = null;
    if (this.resizeHandler) process.stdout.removeListener('resize', this.resizeHandler);
    this.resizeHandler = null;
    if (this.keypressHandler) process.stdin.removeListener('keypress', this.keypressHandler);
    this.keypressHandler = null;
    if (!this.embedded) {
      if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
      if (process.stdin.isTTY) process.stdin.pause();
    }
    for (const [event, listener] of this.listeners) this.scheduler?.removeListener(event, listener);
    this.listeners = [];
    if (this.embedded) this.onUpdate?.(); else this.render();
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
    const name = String(key.name || str || '').toLowerCase();
    if (key.name === 'escape' || name === 'escape') {
      this.viewMode = 'overview';
      this.currentPhase = 'Overview';
      this.render();
      return;
    }
    if (this.readOnly && ['p', 'enter', 'return', 'x', 'c', 'r', 'e', 'n', 'q'].includes(name)) {
      this.currentPhase = 'Read-only mission view · task controls are disabled';
      this.render();
      return;
    }
    const reviewKeys = ['up', 'down', 'left', 'right', 'escape', 'g', 'w', 'b', 'i', 'd', 'm', 'y', '?', '[', ']', 'f', 'v'];
    if (this.scheduler.settled && !reviewKeys.includes(name)) {
      this.currentPhase = 'Mission is finished; use the review views or return to presets.';
      this.render();
      return;
    }
    if (key.ctrl && key.name === 'c') {
      if (this.readOnly) return;
      if (!await this.confirm('Cancel all active workers? Their external side effects may be uncertain.')) return;
      this.scheduler.cancelAll();
      this.currentPhase = 'CANCEL REQUESTED';
      this.render();
      return;
    }
    if (key.name === 'up' || key.name === 'down') {
      if (this.viewMode === 'logs') {
        this.logScrollOffset = Math.max(0, this.logScrollOffset + (key.name === 'up' ? 1 : -1));
        this.render();
        return;
      }
      if (this.tasks.length) {
        const direction = key.name === 'up' ? -1 : 1;
        this.selectedIndex = (this.selectedIndex + direction + this.tasks.length) % this.tasks.length;
        this.render();
      }
      return;
    }
    if (key.name === 'left' || key.name === 'right') {
      if (this.tasks.length) {
        const direction = key.name === 'left' ? -1 : 1;
        this.selectedIndex = (this.selectedIndex + direction + this.tasks.length) % this.tasks.length;
        this.logScrollOffset = 0;
        this.render();
      }
      return;
    }
    if (name === 'p') {
      if (this.scheduler.paused) this.scheduler.resume(); else this.scheduler.pause();
    } else if (name === 'return' || name === 'enter') {
      if (this.scheduler.paused) this.scheduler.resume();
      else if (this.currentPhase === 'IDLE') this.scheduler.complete();
    } else if (name === 'q') {
      if (this.currentPhase === 'IDLE' || this.scheduler.settled) this.scheduler.complete();
      else this.currentPhase = 'Workers are active. Press X to cancel all, or wait for IDLE.';
    } else if (name === 'x') {
      if (await this.confirm('Cancel all active workers? Their external side effects may be uncertain.')) {
        this.scheduler.cancelAll();
        this.currentPhase = 'CANCEL REQUESTED';
      }
    } else if (name === 'c') {
      const task = this.tasks[this.selectedIndex];
      if (task && await this.confirm(`Cancel task ${safeText(task.title || task.id)}? Its external side effects may be uncertain.`)) this.scheduler.cancel(task.id);
    } else if (name === 'r') {
      await this.reassignSelected();
    } else if (name === 'e') {
      await this.editSelectedPrompt();
    } else if (name === 'n') {
      await this.addTaskPrompt();
    } else if (name === 'v') {
      this.viewMode = this.viewMode === 'diff' ? 'overview' : 'diff';
      const task = this.tasks[this.selectedIndex];
      if (this.viewMode === 'diff' && !task?.result?.workspacePath) {
        this.currentPhase = 'Select a completed isolated task to inspect its workspace diff.';
        this.viewMode = 'overview';
      }
    } else if (name === 'g') this.viewMode = 'dag';
    else if (name === 'w') this.viewMode = 'workers';
    else if (name === 'b') { this.viewMode = 'logs'; this.logScrollOffset = 0; }
    else if (name === 'i' || name === 'd') this.viewMode = 'details';
    else if (name === 'm') this.viewMode = 'providers';
    else if (name === 'y') this.viewMode = 'recovery';
    else if (name === '?') this.viewMode = 'help';
    else if (name === '[') this.layoutIndex = Math.max(0, this.layoutIndex - 1);
    else if (name === ']') this.layoutIndex = Math.min(LAYOUT_PRESETS.length - 1, this.layoutIndex + 1);
    else if (name === 'f') {
      if (this.tasks.length) this.selectedIndex = (this.selectedIndex + 1) % this.tasks.length;
    }
    this.tasks = this.scheduler.getSnapshot();
    this.render();
  }

  async confirm(question) {
    if (this.confirmAction) return Boolean(await this.confirmAction(question));
    if (!process.stdin.isTTY) return false;
    return /^y(?:es)?$/i.test(await this.promptLine(`\n${question}\nType yes to confirm, anything else to cancel\n> `));
  }

  async reassignSelected() {
    const task = this.tasks[this.selectedIndex];
    if (!task) return;
    const candidates = this.providers.filter(provider => Boolean(selectProvider(
      { ...task, agent: null }, [provider], {
        budgetMode: this.budgetMode,
        confidential: this.confidential,
        remoteWorkersAllowed: this.remoteWorkers
      }
    ).provider)).sort((a, b) => {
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
    if (this.promptLifecycle?.begin) this.promptLifecycle.begin();
    else if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
    try {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      return await new Promise(resolve => rl.question(question, value => { rl.close(); resolve(value.trim()); }));
    } finally {
      if (this.promptLifecycle?.end) this.promptLifecycle.end();
      else if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
        if (this.keypressHandler) process.stdin.on('keypress', this.keypressHandler);
      }
    }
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
    if (this.embedded) {
      this.requestRender();
      return;
    }
    if (process.stdout.isTTY && !this.plainMode) process.stdout.write('\x1b[H\x1b[2J');
    console.log(this.renderPanel({ width: process.stdout.columns || 100, rows: process.stdout.rows || 40 }).join('\n'));
  }

  renderPanel({ width = 100, rows = 40 } = {}) {
    const terminalWidth = Math.max(38, Math.floor(width) - 2);
    const compact = rows < 28;
    const columns = terminalWidth >= 196 ? 4 : terminalWidth >= 142 ? 3 : terminalWidth >= 94 ? 2 : 1;
    const capacity = this.capacitySnapshot || {};
    const capacityActive = Number.isInteger(capacity.activeWorkers) ? capacity.activeWorkers
      : Number.isInteger(capacity.active) ? capacity.active
        : [...this.workerStates.values()].filter(worker => worker.state === 'RUNNING').length;
    const slotLimit = Number.isInteger(capacity.globalConcurrency) ? capacity.globalConcurrency
      : Number.isInteger(capacity.limit) ? capacity.limit : this.globalConcurrency;
    const liveTasks = this.scheduler?.getSnapshot();
    const tasks = liveTasks?.length
      ? liveTasks.map(task => ({ ...normalizeTask(task), outputTail: this.tasks.find(item => item.id === task.id)?.outputTail || '' }))
      : this.tasks;
    const taskById = new Map(tasks.map(task => [task.id, task]));
    const activeTasks = tasks.filter(task => task.status === 'RUNNING');
    const localWorkerCount = [...this.workerStates.values()].filter(worker => worker.state === 'RUNNING').length;
    const slotCount = Math.max(capacityActive, activeTasks.length, localWorkerCount);
    const waitingSlots = [...this.workerStates.values()].filter(worker => worker.state === 'WAITING SLOT').length;
    const queued = tasks.filter(task => task.status === 'QUEUED').length;
    const readyTasks = tasks.filter(task => task.status === 'QUEUED' && (task.dependencies || []).every(id => taskById.get(id)?.status === 'SUCCEEDED'));
    const runnable = [...activeTasks, ...readyTasks.filter(task => !activeTasks.some(active => active.id === task.id))];
    const reviewTasks = tasks.filter(task => ['SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELED', 'CANCELLED', 'INTERRUPTED'].includes(task.status));
    const done = tasks.filter(task => task.status === 'SUCCEEDED').length;
    const failed = tasks.filter(task => ['FAILED', 'BLOCKED', 'CANCELED', 'CANCELLED', 'INTERRUPTED'].includes(task.status)).length;
    const preset = LAYOUT_PRESETS[this.layoutIndex] || 4;
    const globallyAvailable = Math.max(0, slotLimit - slotCount);
    const missionSlotCapacity = Math.min(slotLimit, activeTasks.length + globallyAvailable);
    const paneLimit = Math.max(0, Math.min(preset, missionSlotCapacity));
    const selectedTaskForPanes = tasks[this.selectedIndex];
    const selectedRunnable = runnable.find(task => task.id === selectedTaskForPanes?.id);
    const orderedRunnable = selectedRunnable ? [selectedRunnable, ...runnable.filter(task => task.id !== selectedRunnable.id)] : runnable;
    const paneTasks = (orderedRunnable.length ? orderedRunnable : reviewTasks).slice(0, paneLimit);
    const phase = safeText(this.currentPhase || 'PLAN READY');
    const objective = safeText(this.objective || this.taskTitle);
    const modeLabel = this.simulated ? 'SIMULATED' : [...this.workerStates.values()].some(worker => worker.executionMode === 'live')
      ? 'LIVE ATTEMPT' : 'LIVE MODE | NO WORKER ATTEMPT';
    const budgetLabel = { 'configured-account': 'account', 'no-new-api-billing': 'no-new-billing', 'free-only': 'free-only' }[this.budgetMode] || this.budgetMode;
    const plain = this.plainMode || !COLOR_ENABLED;
    const paint = (value, style = COLORS.white) => {
      const clipped = fitText(value, terminalWidth);
      return plain ? clipped : `${style}${clipped}${COLORS.reset}`;
    };
    const divider = plain ? '-'.repeat(terminalWidth) : `${COLORS.gray}${'─'.repeat(terminalWidth)}${COLORS.reset}`;
    const lines = [];
    const viewNames = { overview: 'LIVE OVERVIEW', workers: 'WORKER PANES', dag: 'DEPENDENCY DAG', logs: 'WORKER LOGS', details: 'TASK DETAILS', providers: 'MODEL / PROVIDER STATUS', recovery: 'RECOVERY QUEUE', help: 'KEYBOARD GUIDE', diff: 'ISOLATED WORKSPACE DIFF' };
    lines.push(paint(`CHAITUCODES MISSION CONTROL  [${this.simulated ? 'SIMULATED · NO PROVIDER CALLS' : safeText(this.missionId || 'PLANNING')}]  ${viewNames[this.viewMode] || 'LIVE OVERVIEW'}`, COLORS.cyan + COLORS.bold));
    if (objective && (!compact || terminalWidth >= 70)) lines.push(paint(`Goal: ${objective}`, COLORS.bold));
    const limitText = slotLimit > 0 ? `${slotCount}/${slotLimit}` : `${slotCount}/0`;
    if (terminalWidth < 70) {
      lines.push(paint(`${phase} | slots ${limitText} | per-provider cap ${this.providerConcurrency} | running ${activeTasks.length} | waiting ${waitingSlots} | queued ${queued} | done ${done}/${tasks.length}`, COLORS.gray));
    } else {
      lines.push(paint(`${modeLabel} | ${phase} | slots ${limitText} | per-provider cap ${this.providerConcurrency}`, COLORS.gray));
      lines.push(paint(`running ${activeTasks.length} | waiting ${waitingSlots} | ready ${readyTasks.length} | queued ${queued} | done ${done}/${tasks.length} | issues ${failed}`, COLORS.gray));
    }
    lines.push(paint(`budget ${budgetLabel} | cost unknown | confidential ${this.confidential ? 'ON' : 'OFF'} | remote ${this.remoteWorkers ? 'ON' : 'OFF'}`, COLORS.gray));
    if (!compact && this.remoteWorkers) lines.push(paint('Remote workers enabled: prompts and selected workspace files may leave this machine.', COLORS.yellow));
    lines.push(divider);

    const selected = tasks[this.selectedIndex] || null;
    const selectedProvider = selected ? this.providers.find(item => item.id === selected.agent) : null;
    const workerLabel = (task, provider) => safeText(provider?.label || task.agent || 'unassigned');
    const workerMode = task => {
      const state = this.workerStates.get(task.id);
      if (this.simulated || state?.executionMode === 'simulated') return 'SIMULATED';
      if (state?.executionMode === 'live') return 'LIVE ATTEMPT';
      if (state?.state === 'WAITING SLOT') return 'WAITING SLOT';
      if (task.status === 'RUNNING') return 'RUNNING | worker event pending';
      return 'NOT STARTED';
    };
    const elapsedFor = task => {
      const state = this.workerStates.get(task.id);
      if (state?.startedMonotonic !== undefined) {
        const end = state.finishedMonotonic ?? performance.now();
        return formatDuration(end - state.startedMonotonic);
      }
      const start = Date.parse(state?.startedAt || task.startedAt || '');
      const end = Date.parse(state?.finishedAt || task.finishedAt || '');
      if (Number.isFinite(start) && Number.isFinite(end)) return formatDuration(end - start);
      return state?.state === 'RUNNING' || task.status === 'RUNNING' ? 'elapsed unknown' : 'not started';
    };
    const providerAuth = provider => {
      if (!provider) return 'provider unassigned';
      if (provider.authStatus === 'authenticated') return 'CLI login verified; inference/quota unverified';
      if (provider.status === 'ready' && provider.orchestratable === true) return 'adapter ready; inference not tested';
      if (provider.catalogOnly === true || provider.modelCatalog === true) return 'catalog entry only; not runnable';
      return `status ${safeText(provider.status || 'unknown')}; auth unverified`;
    };
    const workerCard = task => {
      const provider = this.providers.find(item => item.id === task.agent);
      const state = this.workerStates.get(task.id) || {};
      const title = safeText(task.title || task.id);
      const model = task.result?.model ? `reported ${task.result.model}`
        : state.configuredModel || provider?.modelId ? `configured ${state.configuredModel || provider.modelId} (runtime not confirmed)`
          : 'model not reported';
      const changed = Array.isArray(task.result?.changedFiles) ? task.result.changedFiles.length : null;
      const linesForCard = [
        `[${safeText(task.status || 'QUEUED')}] ${title}`,
        `Worker: ${workerLabel(task, provider)}`,
        `${workerMode(task)} | model: ${safeText(model)}`,
        `duration ${elapsedFor(task)} | PID ${state.pid || 'not reported'}`
      ];
      if (state.workspaceDir) linesForCard.push(`Working directory: ${safeText(state.workspaceDir)}`);
      if (task.result?.workspacePath) linesForCard.push(`Isolated workspace: ${task.result.changed ? 'has changes' : 'no changes'}`);
      if (changed !== null) linesForCard.push(`Changed files: ${changed} | line delta: not computed`);
      if (task.outputTail) {
        const outputLines = safeText(task.outputTail).split(/\r?\n/).filter(Boolean);
        const output = outputLines.length > 1 ? `${outputLines[0].slice(-20)} | ${outputLines.at(-1).slice(-18)}` : outputLines[0];
        linesForCard.push(`Log ${output}`);
      }
      else if (task.error || task.detail) linesForCard.push(`Note: ${safeText(task.error || task.detail)}`);
      return linesForCard;
    };
    const addCards = (cardTasks, maxCards = paneLimit) => {
      // In a short embedded terminal reserve only the rows the header and
      // controls actually need. Narrow layouts use a six-line focused card,
      // so an overly conservative reserve would hide PID, workspace and log
      // evidence even when the terminal has room for them.
      const verticalBudget = Math.max(1, rows - (this.embedded ? (compact ? 18 : 24) : (compact ? 6 : 10)));
      const visibleLimit = compact ? (terminalWidth < 70 ? 1 : verticalBudget * columns) : verticalBudget * columns;
      let shown = cardTasks.slice(0, Math.min(maxCards, visibleLimit));
      if (!shown.length) {
        const waitingForCapacity = readyTasks.length > 0 && paneLimit === 0;
        lines.push(paint(!tasks.length ? 'No task in the graph yet.' : waitingForCapacity ? 'Dependency-ready tasks are waiting for a free global worker lease.' : 'No dependency-ready task can occupy a worker pane.', COLORS.gray));
        return;
      }
      const tileWidth = Math.max(20, Math.floor((terminalWidth - (2 * (columns - 1))) / columns));
      const makeCardRows = selectedTasks => selectedTasks.map(task => compact && terminalWidth >= 70
        ? [`[${safeText(task.status || 'QUEUED')}] ${safeText(task.title || task.id)} | ${workerLabel(task, this.providers.find(provider => provider.id === task.agent))} | ${workerMode(task)} | ${elapsedFor(task)}`]
        : workerCard(task).flatMap(line => line.startsWith('Working directory:')
          ? [fitText(line, Math.max(16, tileWidth - 4))]
          : wrapText(line, Math.max(16, tileWidth - 4))));
      let cardRows = makeCardRows(shown);
      const rowLimit = compact && terminalWidth >= 70 ? 1 : compact ? Math.min(6, verticalBudget, Math.max(...cardRows.map(card => card.length))) : Math.max(...cardRows.map(card => card.length));
      const renderedRows = count => rowLimit * Math.ceil(count / columns) + (compact ? 0 : Math.ceil(count / columns));
      while (shown.length > 1 && renderedRows(shown.length) > verticalBudget) {
        shown = shown.slice(0, -1);
        cardRows = makeCardRows(shown);
      }
      const rowCount = rowLimit;
      for (let row = 0; row < rowCount; row += 1) {
        const cells = cardRows.map((card, index) => {
          const prefix = cardTasks[index]?.id === selected?.id ? '> ' : '  ';
          const clipped = fitText(prefix + (card[row] || ''), tileWidth - 2);
          return clipped + ' '.repeat(Math.max(0, tileWidth - 2 - displayWidth(clipped)));
        });
        const visualRows = [];
        for (let i = 0; i < cells.length; i += columns) visualRows.push(cells.slice(i, i + columns).join('  '));
        for (const line of visualRows) lines.push(paint(line, row === 0 ? COLORS.cyan : COLORS.white));
        if (!compact) lines.push(paint('-'.repeat(Math.min(terminalWidth, tileWidth * Math.min(columns, cells.length))), COLORS.gray));
      }
      if (cardTasks.length > shown.length) lines.push(paint(`${cardTasks.length - shown.length} additional runnable tasks; use DAG or task selection.`, COLORS.gray));
      const displayedReady = shown.filter(task => task.status === 'QUEUED' && readyTasks.some(ready => ready.id === task.id)).length;
      const spare = Math.max(0, Math.min(slotLimit - slotCount - displayedReady, readyTasks.length - displayedReady));
      if (!compact && spare > 0) lines.push(paint(`${spare} additional execution slot(s) can accept a dependency-ready task when scheduling advances.`, COLORS.gray));
    };

    if (this.viewMode === 'diff') {
      lines.push(paint('Review only. Changes are never applied automatically.', COLORS.yellow));
      lines.push(...this.renderSelectedDiff(terminalWidth));
    } else if (this.viewMode === 'overview' || this.viewMode === 'workers') {
      lines.push(paint(`WORKER / TASK PANES · ${paneTasks.length} pane(s) shown · layout ${preset} · terminal grid ${columns} column(s)`, COLORS.bold));
      addCards(paneTasks);
      const queuedBehindDependencies = tasks.filter(task => task.status === 'QUEUED' && (task.dependencies || []).some(id => taskById.get(id)?.status !== 'SUCCEEDED'));
      const stopped = tasks.filter(task => ['FAILED', 'BLOCKED', 'CANCELED', 'CANCELLED', 'INTERRUPTED'].includes(task.status));
      const selectedNotShown = selected && !paneTasks.some(task => task.id === selected.id);
      if (compact) {
        if (selectedNotShown) lines.push(paint(`Selected: [${selected.status}] ${selected.title || selected.id} | inspect with I or Y`, COLORS.yellow));
        if (queuedBehindDependencies.length || stopped.length) lines.push(paint(`Waiting dependencies ${queuedBehindDependencies.length} | failed/blocked/cancelled/interrupted ${stopped.length} | see G/Y`, COLORS.gray));
      } else {
        if (selectedNotShown) lines.push(paint(`Selected: [${selected.status}] ${selected.title || selected.id} | ${selected.error || selected.detail || 'not in a runnable worker pane'}`, COLORS.yellow));
        for (const task of queuedBehindDependencies.slice(0, 3)) {
          const waitingOn = (task.dependencies || []).filter(id => taskById.get(id)?.status !== 'SUCCEEDED');
          lines.push(paint(`[QUEUED · WAITING FOR DEPENDENCIES] ${safeText(task.title || task.id)} | ${waitingOn.map(id => safeText(taskById.get(id)?.title || id)).join(', ')}`, COLORS.gray));
        }
        for (const task of stopped.slice(0, 3)) {
          lines.push(paint(`[${safeText(task.status)}] ${safeText(task.title || task.id)} | ${safeText(task.agent || 'unassigned')} | ${safeText(task.error || task.detail || 'manual review')}`, COLORS.yellow));
        }
      }
      if (!compact) {
        lines.push(paint('RECENT MISSION EVENTS', COLORS.bold));
        const events = this.timeline.slice(-3);
        if (!events.length) lines.push(paint('No scheduler events yet.', COLORS.gray));
        for (const event of events) lines.push(paint(`${event.at}  ${event.text}`, COLORS.gray));
      }
    } else if (this.viewMode === 'dag') {
      const providerLabels = Object.fromEntries(this.providers.map(provider => [provider.id, provider.label || provider.id]));
      const providerModels = Object.fromEntries(this.providers.filter(provider => provider.modelId).map(provider => [provider.id, provider.modelId]));
      const workerStates = Object.fromEntries(this.workerStates);
      const graph = GraphRenderer.renderLiveDAG(tasks, {
        width: terminalWidth,
        plain,
        compact: true,
        maxTasks: Math.max(1, Math.floor((rows - 18) / 5)),
        selectedIndex: this.selectedIndex,
        selectedId: selected?.id,
        providerLabels,
        providerModels,
        workerStates
      });
      for (const line of graph.split('\n')) lines.push(line);
      const blocked = tasks.filter(task => task.status === 'QUEUED' && (task.dependencies || []).some(id => taskById.get(id)?.status !== 'SUCCEEDED')).length;
      lines.push(paint('Ready ' + readyTasks.length + ' | dependency-blocked ' + blocked + ' | running ' + activeTasks.length + ' | failed/interrupted/cancelled ' + failed, COLORS.gray));
    } else if (this.viewMode === 'logs') {
      lines.push(paint(`SANITIZED IN-MEMORY LOG · selected task ${selected ? safeText(selected.title || selected.id) : 'none'} · newest at bottom`, COLORS.bold));
      const workerLog = selected ? (this.workerLogs.get(selected.id) || []) : [];
      const visible = Math.max(1, rows - (compact ? 7 : 10));
      const end = Math.max(0, workerLog.length - this.logScrollOffset);
      const start = Math.max(0, end - visible);
      if (!workerLog.length) lines.push(paint('No worker output has been received for this task.', COLORS.gray));
      for (const log of workerLog.slice(start, end)) lines.push(paint(`${log.at} ${safeText(log.channel)} | ${safeText(log.text)}`, COLORS.gray));
      lines.push(paint(`Showing ${start + 1}-${end} of ${workerLog.length}; logs are not persisted by default.`, COLORS.gray));
    } else if (this.viewMode === 'details') {
      if (!selected) lines.push(paint('Select a task to inspect it.', COLORS.gray));
      else {
        const state = this.workerStates.get(selected.id) || {};
        const changedFiles = Array.isArray(selected.result?.changedFiles) ? selected.result.changedFiles : [];
        const model = state.model || selected.result?.model || (selectedProvider?.modelId ? `configured ${selectedProvider.modelId}` : 'not reported');
        const facts = [
          `Task: ${safeText(selected.title || selected.id)} (${safeText(selected.id)})`,
          `State: ${safeText(selected.status || 'QUEUED')} | capability: ${safeText(selected.capability || 'unspecified')}`,
          `Assignment: ${workerLabel(selected, selectedProvider)} | ${providerAuth(selectedProvider)}`,
        `Execution: ${workerMode(selected)} | model: ${safeText(selected.result?.model ? `reported ${selected.result.model}` : state.configuredModel || selectedProvider?.modelId ? `configured ${state.configuredModel || selectedProvider.modelId} (runtime not confirmed)` : 'not reported')}`,
          `Dependencies: ${selected.dependencies?.length ? selected.dependencies.join(', ') : 'none'}`,
          `Started: ${state.startedAt || selected.startedAt || 'not started'} | elapsed: ${elapsedFor(selected)}`,
          `PID: ${state.pid || 'not reported'} | workspace: ${state.workspaceDir || selected.result?.workspacePath || 'not reported'}`,
          `Checkpoint: ${this.checkpoints.get(selected.id) || 'mission checkpoint state'}`,
          `Result: ${safeText(selected.result?.summary || selected.result?.status || selected.detail || 'no result reported')}`,
          `Changed files: ${changedFiles.length} | line delta: not computed | usage/cost: not reported by worker`,
          `Privacy: ${this.confidential ? 'confidential/local-only policy active' : this.remoteWorkers ? 'remote workers explicitly enabled' : 'remote worker opt-in state: off'}`
        ];
        for (const fact of facts) lines.push(paint(fact, COLORS.white));
        if (selected.error) lines.push(paint(`Error: ${safeText(selected.error)}`, COLORS.red));
        for (const file of changedFiles.slice(0, compact ? 4 : 12)) lines.push(paint(`Changed: ${safeText(file.path || file)}`, COLORS.yellow));
      }
    } else if (this.viewMode === 'providers') {
      lines.push(paint('Only workers eligible for this selected task and current safety policy are listed.', COLORS.bold));
      if (!selected) lines.push(paint('No selected task.', COLORS.gray));
      else {
        const eligibilityOptions = {
          budgetMode: this.budgetMode,
          confidential: this.confidential,
          remoteWorkersAllowed: this.remoteWorkers
        };
        const eligible = this.providers.filter(provider => Boolean(selectProvider(
          { ...selected, agent: null }, [provider], eligibilityOptions
        ).provider)).slice(0, compact ? 8 : 16);
        if (!eligible.length) lines.push(paint('No configured eligible worker; no inference was attempted.', COLORS.yellow));
        for (const provider of eligible) {
          const configuredModel = provider.modelId ? ` | catalog/configured model ${safeText(provider.modelId)}` : '';
          const eligibility = provider.orchestratable === true ? 'adapter listed as runnable; inference not verified' : 'catalog only; cannot run yet';
          const leaseProviderId = provider.gatewayId || provider.id;
          const providerSlots = capacity.providerSlots?.[leaseProviderId];
          const providerLimit = capacity.providerLimits?.[leaseProviderId] ?? providerSlots?.limit;
          const slots = providerSlots ? ` | provider slots ${providerSlots.active}/${providerLimit ?? 'unbounded'}` : '';
          lines.push(paint(`${safeText(provider.label || provider.id)} | ${safeText(provider.mode || 'unknown')} | ${safeText(provider.costClass || 'cost unknown')} | ${providerAuth(provider)}${configuredModel}${slots}`, COLORS.white));
          lines.push(paint(`  ${eligibility}${provider.id === selected.agent ? ' | assigned' : ''}`, COLORS.gray));
        }
      }
      lines.push(paint(`Budget: ${this.budgetMode} | confidential: ${this.confidential ? 'on' : 'off'} | remote-worker opt-in: ${this.remoteWorkers ? 'on' : 'off'}`, COLORS.gray));
    } else if (this.viewMode === 'recovery') {
      lines.push(paint('Recovery candidates · uncertain side effects are never replayed automatically.', COLORS.yellow));
      const recovery = tasks.filter(task => ['FAILED', 'BLOCKED', 'CANCELED', 'CANCELLED', 'INTERRUPTED'].includes(task.status));
      if (!recovery.length) lines.push(paint('No failed, cancelled, or interrupted tasks in this mission.', COLORS.gray));
      for (const task of recovery) lines.push(paint(`[${safeText(task.status)}] ${safeText(task.title || task.id)} | manual review, then explicit reassign/resume`, COLORS.white));
      lines.push(paint(`Mission checkpoint: ${this.lastCheckpointAt || 'status is checkpointed by the mission store'}`, COLORS.gray));
    } else if (this.viewMode === 'help') {
      const help = [
        '↑/↓ select tasks; ←/→ select task while viewing logs; Tab or 1-5 switches the outer studio tabs.',
        '[ and ] choose 1/2/4/6/8 pane layouts; panes display scheduler tasks and never create workers.',
        'G DAG | W workers | B logs | I details | M eligible providers | Y recovery | V isolated diff | Esc overview.',
        'P pause/resume | R assign | E edit queued task while paused | N add while paused.',
        'C cancel task | X cancel all; both ask for explicit confirmation. Q follows outer mission finish flow.',
        '/ opens the existing command palette. D starts only the existing deterministic simulated demo when idle.',
        'NO_COLOR disables color. CHAITUCODES_PLAIN_TUI=1 requests plain text. Resize the terminal to reflow panes.',
        'Worker logs are bounded and in-memory; terminal workspace isolation is not an OS security sandbox.'
      ];
      for (const item of help) lines.push(paint(item, COLORS.white));
    }

    if (!compact && this.viewMode !== 'overview' && this.viewMode !== 'workers' && this.timeline.length) {
      lines.push(divider, paint(`Latest event: ${this.timeline.at(-1).at} ${this.timeline.at(-1).text}`, COLORS.gray));
    }
    if (!this.embedded) {
      lines.push(divider);
      lines.push(paint('Enter start/resume/finish | P pause | G DAG | W workers | B logs | I details | M providers | Y recovery | ? help', COLORS.cyan));
      lines.push(paint('↑/↓ select or scroll | [ ] layout | R assign | V diff | Q close', COLORS.cyan));
    } else {
      const qAction = this.scheduler?.settled ? 'return to presets' : this.scheduler?.idle ? 'finish idle run; Q again to return' : 'finish when idle';
      if (this.readOnly || this.scheduler?.settled) {
        lines.push(divider);
        lines.push(paint(`Read-only review | Q ${qAction} | ↑/↓ select | ? help`, COLORS.cyan));
        lines.push(paint('G DAG | W workers | B logs | I details | M providers | Y recovery | V diff | Esc overview', COLORS.cyan));
      } else if (compact) {
        lines.push(paint(`Q ${qAction} | E edit | N add | C cancel | X all`, COLORS.cyan));
        lines.push(paint('↑/↓ select | P pause | ? help | [ ] panes | Esc', COLORS.cyan));
      } else if (rows < 34) {
        lines.push(divider);
        lines.push(paint(`Q ${qAction} | Enter start/finish | P pause | ↑/↓ select | R assign`, COLORS.cyan));
        lines.push(paint('G DAG | W workers | B logs | I details | M providers | Y recovery | ? help | [ ] panes | Esc', COLORS.cyan));
        lines.push(paint('E edit | N add | C cancel | X cancel all | V diff', COLORS.cyan));
      } else {
        lines.push(divider);
        lines.push(paint(`Q ${qAction} | Enter start/finish | P pause | ↑/↓ select | R assign | V diff`, COLORS.cyan));
        lines.push(paint('G DAG | W workers | B logs | I details | M providers | Y recovery | ? help | [ ] panes | Esc overview', COLORS.cyan));
        lines.push(paint('E edit | N add | C cancel task | X cancel all', COLORS.cyan));
      }
    }
    if (plain) {
      return lines.map(line => line
        .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '')
        .replace(/[─━]/g, '-')
        .replace(/[·•]/g, '|')
        .replace(/↑/g, 'Up')
        .replace(/↓/g, 'Down')
        .replace(/→/g, '->')
        .replace(/←/g, '<-')
        .replace(/…/g, '...'))
        .map(line => fitText(line, terminalWidth));
    }
    return lines;
  }

  renderSelectedDiff(width) {
    const styledLine = (text, style) => `${style}${fitText(text, width)}${COLORS.reset}`;
    const task = this.tasks[this.selectedIndex];
    if (!task?.result?.workspacePath || !this.baseWorkspacePath || !this.isolationRoot) {
      return [`  ${COLORS.gray}No isolated result is available for the selected task.${COLORS.reset}`];
    }
    let target;
    let root;
    let base;
    try {
      target = fs.realpathSync(path.resolve(task.result.workspacePath));
      root = fs.realpathSync(path.resolve(this.isolationRoot));
      base = fs.realpathSync(path.resolve(this.baseWorkspacePath));
    } catch {
      return [`  ${COLORS.red}The isolated workspace or baseline is missing; diff blocked.${COLORS.reset}`];
    }
    if (!within(root, target) || !within(root, base)) return [`  ${COLORS.red}Diff path is outside the managed isolation root; blocked.${COLORS.reset}`];
    try {
      const diff = diffWorkspaceTrees(base, target, { maxFiles: 8, maxLines: 40 });
      const lines = [];
      const conflicts = findWorkspaceConflicts(base, root, this.tasks)
        .filter(conflict => conflict.tasks.includes(task.id));
      if (conflicts.length) {
        lines.push(styledLine('DIVERGENT PARALLEL EDITS', COLORS.red));
        for (const conflict of conflicts.slice(0, 4)) {
          lines.push(styledLine(`  ${safeText(conflict.path)} · ${conflict.tasks.map(safeText).join(' <> ')}`, COLORS.red));
        }
        if (conflicts.length > 4) lines.push(styledLine('Additional conflicts omitted.', COLORS.yellow));
      } else {
        lines.push(styledLine('No divergent edits from independent task results detected.', COLORS.green));
      }
      lines.push(styledLine('No files applied. Use mission prepare, review, verify; apply --approve.', COLORS.yellow));
      if (!diff.files.length) return [...lines, styledLine('  No file changes in this isolated workspace.', COLORS.gray)];
      for (const preview of diff.previews) {
        lines.push(`${COLORS.bold}${fitText(`${preview.status.toUpperCase()} ${safeText(preview.path)}`, width)}${COLORS.reset}`);
        for (const line of preview.lines) {
          const clean = safeText(line);
          const color = clean.startsWith('+ ') ? COLORS.green : clean.startsWith('- ') ? COLORS.red : COLORS.gray;
          lines.push(`  ${color}${fitText(clean, width - 4)}${COLORS.reset}`);
        }
      }
      if (diff.truncated) lines.push(styledLine('Additional changed files omitted from preview.', COLORS.yellow));
      return lines;
    } catch (error) {
      return [styledLine(`  Could not read the isolated diff: ${safeText(error.message)}`, COLORS.red)];
    }
  }
}

module.exports = { TelemetryTUI, safeText, displayWidth, fitText };
