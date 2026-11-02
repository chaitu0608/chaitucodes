'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { redactSensitive } = require('./redaction');

function tableCell(value) {
  return redactSensitive(value || '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function istTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day} ${byType.hour}:${byType.minute}`;
}

class AutoLogger {
  constructor(workspaceDir) {
    this.workspaceDir = workspaceDir;
    this.logFile = path.join(workspaceDir, 'AI_USAGE.md');
  }

  logRun({ taskDescription, agentsUsed = [], filesChanged = [], reviewNotes = '' }) {
    if (!fs.existsSync(this.logFile)) return false;
    let commitHash = 'uncommitted';
    try {
      commitHash = execFileSync('git', ['-C', this.workspaceDir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    } catch {}
    const task = tableCell(String(taskDescription || '').split(/\s+/).slice(0, 10).join(' '));
    const agents = tableCell(`chaitucodes (${[...new Set(agentsUsed)].join('+') || 'no worker launched'})`);
    const files = tableCell(filesChanged.length ? filesChanged.slice(0, 4).join(', ') : 'none reported');
    const row = `| ${istTimestamp()} | ${agents} | ${task} | ${files} | ${tableCell(reviewNotes)} | ${tableCell(commitHash)} |\n`;
    fs.appendFileSync(this.logFile, row, { encoding: 'utf8', flag: 'a' });
    return true;
  }
}

module.exports = { AutoLogger, istTimestamp, tableCell };
