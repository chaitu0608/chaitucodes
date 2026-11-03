'use strict';

const { redactSensitive } = require('../orchestrator/redaction');

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', cyan: '\x1b[36m', green: '\x1b[32m',
  yellow: '\x1b[33m', magenta: '\x1b[35m', red: '\x1b[31m', white: '\x1b[37m', gray: '\x1b[90m'
};

class GraphRenderer {
  static renderArchitectureMap() {
    return `
  ${C.cyan}┌────────────────────────────────────────────────────────────────────────────┐${C.reset}
  ${C.cyan}│${C.reset}             ${C.bold}${C.white}CHAITUCODES  /  CAPABILITY-MESH ARCHITECTURE${C.reset}             ${C.cyan}│${C.reset}
  ${C.cyan}├────────────────────────────────────────────────────────────────────────────┤${C.reset}
  ${C.cyan}│${C.reset}                                                                            ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}  Objective + project names/scripts (source files are not sent to planner) ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                                      │                                     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}          ┌───────────────────────────┴───────────────────────────┐        ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}          │  Local Ollama planner  /  OpenRouter free opt-in       │        ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}          │  Validated plan  →  dependency graph  →  capability route│        ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}          └───────────────────────────┬───────────────────────────┘        ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                                      │                                     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}            ┌───────────────────────┼───────────────────────┐            ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}            ▼                       ▼                       ▼            ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}    ┌──────────────┐        ┌──────────────┐        ┌──────────────┐     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}    │ Codex CLI    │        │ OpenCode     │        │ Antigravity  │     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}    │ JSON events  │        │ JSON events  │        │ sandbox mode │     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}    └──────┬───────┘        └──────┬───────┘        └──────┬───────┘     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}           └───────────────────────┼───────────────────────┘            ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                                      ▼                                     ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}      ┌──────────────────────────────────────────────────────────┐          ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}      │ Live task graph · dependency gates · bounded concurrency │          ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}      │ one writer at a time · queued edits · cancel · reassign   │          ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}      └────────────────────────────┬─────────────────────────────┘          ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                                   │                                        ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                 ┌─────────────────┴────────────────┐              ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                 ▼                                  ▼              ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}       Evidence-based run summary        Optional AI_USAGE log             ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}       Provider exit ≠ quality proof     Only if file exists              ${C.cyan}│${C.reset}
  ${C.cyan}│${C.reset}                                                                            ${C.cyan}│${C.reset}
  ${C.cyan}└────────────────────────────────────────────────────────────────────────────┘${C.reset}

  ${C.dim}Provider presence and login are reported separately. OpenRouter planning requires --free-api;
  model availability, quotas, and account billing are controlled by the provider.${C.reset}
`;
  }

  static renderLiveDAG(dagTasks, activeSpinner = '●', renderOptions = {}) {
    const options = activeSpinner && typeof activeSpinner === 'object'
      ? activeSpinner
      : { ...renderOptions, activeSpinner };
    const tasks = Array.isArray(dagTasks) ? dagTasks : [];
    const width = Math.max(48, Math.floor(options.width || 100));
    const plain = options.plain === true || process.env.NO_COLOR !== undefined || process.env.CHAITUCODES_PLAIN_TUI === '1';
    const spinner = options.activeSpinner || '●';
    const statusIcon = { QUEUED: '○', RUNNING: spinner, SUCCEEDED: '✔', FAILED: '✖', BLOCKED: '⊘', CANCELED: '■', CANCELLED: '■', INTERRUPTED: '↻' };
    const statusColor = { QUEUED: C.gray, RUNNING: C.yellow, SUCCEEDED: C.green, FAILED: C.red, BLOCKED: C.magenta, CANCELED: C.gray, CANCELLED: C.gray, INTERRUPTED: C.yellow };
    const paint = (value, style) => plain || !style ? value : style + value + C.reset;
    const clean = value => redactSensitive(String(value == null ? '' : value))
      .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, '')
      .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    const widthOf = value => Array.from(String(value)).reduce((sum, char) => {
      const code = char.codePointAt(0);
      return sum + (code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x1f300 && code <= 0x1faff)) ? 2 : 1);
    }, 0);
    const fit = (value, maxWidth) => {
      const text = clean(value);
      if (maxWidth <= 0) return '';
      if (widthOf(text) <= maxWidth) return text;
      let result = '';
      let used = 0;
      for (const char of Array.from(text)) {
        const next = widthOf(char);
        if (used + next > Math.max(0, maxWidth - 1)) break;
        result += char;
        used += next;
      }
      return result + (maxWidth > 1 ? '…' : '');
    };
    const ids = new Set();
    const duplicateIds = new Set();
    for (const task of tasks) {
      const id = clean(task.id || '');
      if (ids.has(id)) duplicateIds.add(id);
      ids.add(id);
    }
    const byId = new Map(tasks.map(task => [clean(task.id || ''), task]));
    const depth = new Map();
    const remaining = new Set(tasks.map(task => clean(task.id || '')));
    let progress = true;
    while (progress && remaining.size) {
      progress = false;
      for (const id of [...remaining]) {
        const task = byId.get(id);
        const dependencies = (task.dependencies || []).map(clean).filter(dep => byId.has(dep));
        if (dependencies.some(dep => remaining.has(dep))) continue;
        depth.set(id, dependencies.reduce((max, dep) => Math.max(max, depth.get(dep) || 0), 0));
        depth.set(id, (depth.get(id) || 0) + 1);
        remaining.delete(id);
        progress = true;
      }
    }
    const cycleStage = Math.max(0, ...depth.values()) + 1;
    for (const id of remaining) depth.set(id, cycleStage);

    const stages = new Map();
    for (const task of tasks) {
      const id = clean(task.id || '');
      const stage = depth.get(id) || 1;
      if (!stages.has(stage)) stages.set(stage, []);
      stages.get(stage).push(task);
    }
    const stageEntries = [...stages.entries()].sort((a, b) => a[0] - b[0]);
    const selectedIndex = Math.max(0, Math.min(Number(options.selectedIndex) || 0, tasks.length - 1));
    const maxTasks = Math.max(1, Number(options.maxTasks) || tasks.length);
    const startIndex = Math.max(0, Math.min(selectedIndex - Math.floor(maxTasks / 2), tasks.length - maxTasks));
    const visibleTasks = tasks.slice(startIndex, startIndex + maxTasks);
    const visibleIds = new Set(visibleTasks.map(task => clean(task.id || '')));
    const visibleStages = new Map();
    for (const task of visibleTasks) {
      const id = clean(task.id || '');
      const stage = depth.get(id) || 1;
      if (!visibleStages.has(stage)) visibleStages.set(stage, []);
      visibleStages.get(stage).push(task);
    }
    const visibleStageEntries = [...visibleStages.entries()].sort((a, b) => a[0] - b[0]);
    const columns = width >= 122 ? 2 : 1;
    const gap = columns > 1 ? 3 : 0;
    const cardWidth = Math.max(30, Math.floor((width - gap) / columns));
    const rows = [];
    const summary = tasks.reduce((counts, task) => {
      const status = String(task.status || 'QUEUED').toUpperCase();
      counts[status] = (counts[status] || 0) + 1;
      return counts;
    }, {});
    const statusSummary = ['RUNNING', 'QUEUED', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELED', 'CANCELLED', 'INTERRUPTED']
      .filter(status => summary[status]).map(status => status.toLowerCase() + ' ' + summary[status]).join(' · ') || 'no tasks';
    rows.push(paint('LIVE ORCHESTRATION DAG', C.bold + C.white));
    rows.push(fit('Stages show dependency order; tasks in one stage are independent and may run in parallel.', width));
    rows.push(fit(tasks.length + ' task(s) · ' + stageEntries.length + ' stage(s) · ' + statusSummary, width));
    if (visibleTasks.length < tasks.length) rows.push(fit('Showing tasks ' + (startIndex + 1) + '-' + (startIndex + visibleTasks.length) + ' of ' + tasks.length + ' · use arrow keys to browse.', width));
    if (!tasks.length) {
      rows.push('No tasks are planned yet.');
      return rows.join('\n');
    }

    const providerLabels = options.providerLabels || {};
    const providerModels = options.providerModels || {};
    const workerStates = options.workerStates || {};
    const nodeCard = task => {
      const id = clean(task.id || 'missing-id');
      const status = String(task.status || 'QUEUED').toUpperCase();
      const icon = statusIcon[status] || '?';
      const color = statusColor[status] || C.gray;
      const title = clean(task.title || id);
      const worker = clean(task.workerLabel || providerLabels[task.agent] || task.agent || 'unassigned');
      const state = workerStates[id] || {};
      const model = task.reportedModel || task.result?.model || state.model || '';
      const configuredModel = task.configuredModel || state.configuredModel || providerModels[task.agent] || '';
      const modelText = model ? 'model reported: ' + model
        : configuredModel ? 'model configured: ' + configuredModel + ' (runtime unconfirmed)'
          : 'model: not reported';
      const ownership = Array.isArray(task.ownedFiles) && task.ownedFiles.length ? ' · owns ' + task.ownedFiles.join(', ') : '';
      const marker = options.selectedId && options.selectedId === id ? '> ' : '  ';
      const cardLines = options.compact
        ? [marker + icon + ' ' + status + ' · ' + title, '  ' + id + ' · ' + (task.capability || 'task') + ' · ' + worker + ' · ' + modelText]
        : [marker + '┌─ ' + icon + ' ' + status + ' · ' + title, '│  ' + (task.capability || 'task') + ' · ' + worker, '│  ' + modelText + ownership, '└─ id: ' + id];
      return cardLines.map((line, index) => paint(fit(line, cardWidth), index === 0 ? color : (index === cardLines.length - 1 ? C.gray : C.white)));
    };
    for (const [stage, stageTasks] of visibleStageEntries) {
      rows.push('');
      rows.push(paint('STAGE ' + String(stage).padStart(2, '0') + ' · ' + stageTasks.length + ' independent task(s)', C.cyan + C.bold));
      for (let index = 0; index < stageTasks.length; index += columns) {
        const cards = stageTasks.slice(index, index + columns).map(nodeCard);
        const cardHeight = options.compact ? 2 : 4;
        for (let line = 0; line < cardHeight; line += 1) rows.push(cards.map(card => card[line]).join(' '.repeat(gap)));
      }
    }

    const edges = [];
    const missing = [];
    for (const task of tasks) {
      const id = clean(task.id || '');
      for (const dependency of task.dependencies || []) {
        const dep = clean(dependency);
        if (!visibleIds.has(id) && !visibleIds.has(dep)) continue;
        const source = visibleIds.has(dep) ? dep : dep + ' (offscreen)';
        const target = visibleIds.has(id) ? id : id + ' (offscreen)';
        if (byId.has(dep)) edges.push(source + '  ──▶  ' + target);
        else missing.push('missing prerequisite ' + dep + '  ──▶  ' + target);
      }
    }
    if (edges.length || missing.length) {
      rows.push('');
      rows.push(paint('DEPENDENCY EDGES · only declared dependencies are drawn', C.bold + C.white));
      for (const edge of edges) rows.push(fit(edge, width));
      for (const edge of missing) rows.push(paint(fit(edge, width), C.yellow));
    } else {
      rows.push('');
      rows.push(paint('No dependency edges declared; all tasks are independent.', C.gray));
    }
    if (duplicateIds.size) rows.push(paint('INVALID GRAPH · duplicate task IDs: ' + [...duplicateIds].join(', '), C.red));
    if (remaining.size) rows.push(paint('INVALID GRAPH · dependency cycle detected among: ' + [...remaining].join(', '), C.red));
    return rows.join('\n');
  }
}

module.exports = { GraphRenderer };
