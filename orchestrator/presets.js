'use strict';

const PRESETS = [
  {
    id: 'feature',
    title: 'Build a Feature',
    desc: 'Plan, implement, verify, and review a scoped change in this project',
    prompt: 'Inspect the project instructions and current implementation, identify one small, clearly useful feature that fits the existing product, then implement it with focused verification. If the product intent is too ambiguous to choose safely, make no source changes and report the best options.'
  },
  {
    id: 'bug-fix',
    title: 'Diagnose and Fix a Bug',
    desc: 'Reproduce the issue, identify its cause, add coverage, and verify the fix',
    prompt: 'Inspect the project for a concrete, reproducible defect in existing behavior. Reproduce it when practical, find the root cause, add or update a regression check, and run relevant verification. If no clear bug can be established, make no source changes and report evidence. Do not make unrelated changes.'
  },
  {
    id: 'tests',
    title: 'Improve Test Coverage',
    desc: 'Map critical paths and add focused tests without changing product behavior',
    prompt: 'Review this project for important untested behavior and add focused tests for the highest-value gaps. Preserve existing behavior, follow repository instructions, run the relevant test suite, and report coverage limits.'
  },
  {
    id: 'security-review',
    title: 'Security Review',
    desc: 'Inspect trust boundaries, input handling, auth, secrets, and risky operations',
    prompt: 'Perform a read-only security review of this project. Trace trust boundaries, authentication and authorization, input validation, secret handling, and external side effects. Report findings with severity, evidence, and concrete remediation. Do not edit files or access credential values.'
  },
  {
    id: 'project-map',
    title: 'Map the Project',
    desc: 'Explain the architecture, entry points, commands, and likely change surfaces',
    prompt: 'Create a concise, evidence-based map of this project: architecture, key entry points, main data flows, local development and verification commands, and areas that are difficult to change safely. Do not modify files.'
  },
  {
    id: 'docs',
    title: 'Improve Documentation',
    desc: 'Find outdated setup or usage docs and update them to match actual behavior',
    prompt: 'Inspect this project’s documentation against its actual implementation and update the most important gaps. Keep claims verifiable, include concrete setup and usage examples, and do not invent unsupported features.'
  }
];

module.exports = { PRESETS };
