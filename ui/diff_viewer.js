/**
 * CHAITUCODES // IN-TERMINAL GIT DIFF & WORKSPACE INSPECTOR
 * Formats git status, additions, deletions, and live diffs with color syntax.
 */

const { execSync } = require('child_process');

const COLOR_ENABLED = !Object.prototype.hasOwnProperty.call(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb' && process.env.CHAITUCODES_PLAIN_TUI !== '1';
const color = value => COLOR_ENABLED ? value : '';
const C = {
  reset: color('\x1b[0m'),
  bold: color('\x1b[1m'),
  dim: color('\x1b[2m'),
  cyan: color('\x1b[36m'),
  green: color('\x1b[32m'),
  red: color('\x1b[31m'),
  yellow: color('\x1b[33m'),
  gray: color('\x1b[90m')
};

class DiffViewer {
  static getStatusSummary(workspaceDir) {
    try {
      const status = execSync(`git -C "${workspaceDir}" status --short 2>/dev/null`, { encoding: 'utf8' }).trim();
      if (!status) return `${C.green}✔ Working tree is clean. No uncommitted agent changes.${C.reset}\n`;

      const lines = status.split('\n');
      let out = `  ${C.bold}Changed Files (${lines.length}):${C.reset}\n`;
      lines.forEach(l => {
        const flag = l.slice(0, 2);
        const file = l.slice(3);
        let color = C.yellow;
        if (flag.includes('A')) color = C.green;
        if (flag.includes('D')) color = C.red;
        if (flag.includes('??')) color = C.cyan;
        out += `   ${color}${flag}${C.reset} ${file}\n`;
      });
      return out;
    } catch {
      return `${C.gray}Not a git repository.${C.reset}\n`;
    }
  }

  static getColoredDiff(workspaceDir, maxLines = 40) {
    try {
      const diff = execSync(`git -C "${workspaceDir}" diff --stat 2>/dev/null`, { encoding: 'utf8' }).trim();
      const rawDiff = execSync(`git -C "${workspaceDir}" diff -U2 2>/dev/null | head -n ${maxLines}`, { encoding: 'utf8' }).trim();

      if (!diff && !rawDiff) {
        return `  ${C.gray}No diff to display.${C.reset}\n`;
      }

      let out = `  ${C.bold}Stat Summary:${C.reset}\n`;
      out += diff.split('\n').map(l => `   ${C.dim}${l}${C.reset}`).join('\n') + '\n\n';

      out += `  ${C.bold}Recent Code Changes (Max ${maxLines} lines):${C.reset}\n`;
      rawDiff.split('\n').forEach(line => {
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
          out += `   ${C.bold}${C.cyan}${line}${C.reset}\n`;
        } else if (line.startsWith('+')) {
          out += `   ${C.green}${line}${C.reset}\n`;
        } else if (line.startsWith('-')) {
          out += `   ${C.red}${line}${C.reset}\n`;
        } else if (line.startsWith('@@')) {
          out += `   ${C.yellow}${line}${C.reset}\n`;
        } else {
          out += `   ${C.gray}${line}${C.reset}\n`;
        }
      });

      return out;
    } catch (e) {
      return `  ${C.red}Error fetching diff: ${e.message}${C.reset}\n`;
    }
  }
}

module.exports = { DiffViewer };
