'use strict';

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', cyan: '\x1b[36m', brightCyan: '\x1b[96m',
  yellow: '\x1b[33m', red: '\x1b[31m', white: '\x1b[37m', gray: '\x1b[90m'
};

class HelpTour {
  static renderInteractiveGuide() {
    return `
  ${C.brightCyan}┌────────────────────────────────────────────────────────────────────────────┐${C.reset}
  ${C.brightCyan}│${C.reset}                 ${C.bold}${C.white}CHAITUCODES  /  QUICK GUIDE${C.reset}                         ${C.brightCyan}│${C.reset}
  ${C.brightCyan}├────────────────────────────────────────────────────────────────────────────┤${C.reset}
  ${C.brightCyan}│${C.reset}                                                                            ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.bold}${C.yellow}HOW TASK ROUTING WORKS${C.reset}                                                     ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • The planner sees the objective and project names/scripts, not source files.${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Ollama plans locally when running with a downloaded model.              ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Free planning is opt-in: ${C.cyan}--free-api${C.reset} uses OpenRouter Free if configured,   ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    otherwise Kilo Auto Free. Project metadata goes to that gateway.       ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Kilo Auto Free may route to providers that log prompts and outputs. Do ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    not use hosted/free routes for confidential source code.                 ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}--remote-workers${C.reset} opts into API model workers; prompts and requested ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    files can leave your machine. They have file tools, never shell or tests. ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}--confidential${C.reset} keeps work local and excludes hosted API/CLI workers. ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}--budget free-only${C.reset} uses only local and live entries marked free.   ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}chaitucodes models${C.reset} checks live catalogs; names are preferences, not    ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    guarantees of availability, tool support, price, or privacy.           ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • On Code, ${C.cyan}V${C.reset} prefers a verified model; ${C.cyan}P${C.reset} connects providers.     ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}M${C.reset} opens the catalog; sync refreshes metadata, never inference.       ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Without a planner model, a project-agnostic plan is used. Workers are   ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    selected by capability, budget, priority, and current task load.       ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}                                                                            ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.bold}${C.yellow}MISSION CONTROL KEYS${C.reset}                                                        ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Enter starts/resumes the graph; when idle, Enter finishes the run.     ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ↑/↓ selects tasks. P pauses; R reassigns; E edits a queued task prompt.${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • N adds a task; C cancels selected; X cancels all workers; Q finishes idle.${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    Press Q again after the final result to return to presets.              ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • G DAG; W workers; B logs; I details; M eligible models; Y recovery.    ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • On an idle Orchestrator tab, Y opens saved missions; Enter resumes.      ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ? help; Esc overview; [ ] select 1/2/4/6/8 panes; Tab keeps five tabs.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ${C.cyan}--isolated-workers${C.reset} gives each edit a private workspace for parallel work.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}    Review with mission prepare/review/verify; apply needs --approve.    ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}                                                                            ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.bold}${C.yellow}PROVIDER STATES${C.reset}                                                             ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Codex/OpenCode login is checked before routing; auth values stay hidden. ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Antigravity login, inference access, and quotas remain unverified.      ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Installed or signed-in does not guarantee inference or quota access.   ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Cursor opens interactively. Clinqy supports active-tab page read only. ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Account-based CLI usage, free quotas, and provider policies can vary.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}                                                                            ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.bold}${C.yellow}ONE SIMPLE ENTRY POINT${C.reset}                                                     ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Run ${C.cyan}chaitucodes${C.reset}; press Enter and describe the engineering outcome.    ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Or run ${C.cyan}chaitucodes "objective"${C.reset} directly in a project directory.       ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • ChaituCodes selects the workers; the live dashboard opens for the run.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Press V for a verified model preference; P connects providers locally. ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  • Press A for installed agents or M for the full model catalog.         ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}                                                                            ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.bold}${C.yellow}ADVANCED COMMANDS${C.reset}                                                          ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes --workspace PATH run "objective"${C.reset}  Select a project and run.       ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes --concurrency 4 run "..."${C.reset}       Bound parallel read workers.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes --provider-concurrency 2 run "..."${C.reset} Cap each provider's workers.   ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes setup${C.reset}                            Save gateway keys in Keychain.    ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes test${C.reset}                             Run detected local project checks.${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes status${C.reset}                           Show installed provider probes.  ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes demo${C.reset}                             Run a fake-worker DAG offline.     ${C.brightCyan}│${C.reset}
  ${C.brightCyan}│${C.reset}  ${C.cyan}chaitucodes models${C.reset}                           Query live model catalogs.        ${C.brightCyan}│${C.reset}
  ${C.brightCyan}└────────────────────────────────────────────────────────────────────────────┘${C.reset}

  ${C.dim}Recovery commands: chaitucodes missions | chaitucodes resume MISSION_ID
  Run chaitucodes demo or, in the five-tab app, press 2 then D for a SIMULATED parallel-worker DAG; both use fake workers and make no model/API calls.
  During a mission, Orchestrator controls the engine; DAG and Review inspect the same run.
  Prompts are omitted from saved state unless you opt in with --persist-prompts.

  A zero exit from an agent means its CLI turn ended successfully. Review the diff
  and test output before treating the requested work as complete. Ctrl-C cancels workers.${C.reset}
`;
  }
}

module.exports = { HelpTour };
