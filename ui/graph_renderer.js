'use strict';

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

  static renderLiveDAG(dagTasks, activeSpinner = '●') {
    const rows = [];
    const statusIcon = { QUEUED: '○', RUNNING: activeSpinner, SUCCEEDED: '✔', FAILED: '✖', BLOCKED: '⊘', CANCELED: '■' };
    const statusColor = { QUEUED: C.gray, RUNNING: C.yellow, SUCCEEDED: C.green, FAILED: C.red, BLOCKED: C.magenta, CANCELED: C.gray };
    for (const [index, task] of dagTasks.entries()) {
      const status = task.status || 'QUEUED';
      const color = statusColor[status] || C.gray;
      const deps = task.dependencies?.length ? ` ← ${task.dependencies.join(', ')}` : '';
      const agent = task.agent || 'unassigned';
      rows.push(`  ${color}${statusIcon[status] || '?'} ${status.padEnd(9)}${C.reset} ${String(task.title || task.id).slice(0, 42)}  ${C.dim}${agent}${deps}${C.reset}`);
      if (task.detail || task.error) rows.push(`    ${C.dim}${String(task.error || task.detail).slice(0, 110)}${C.reset}`);
      if (index < dagTasks.length - 1) rows.push(`    ${C.gray}│${C.reset}`);
    }
    return `\n  ${C.bold}${C.white}LIVE TASK GRAPH${C.reset}\n\n${rows.join('\n')}\n`;
  }
}

module.exports = { GraphRenderer };
