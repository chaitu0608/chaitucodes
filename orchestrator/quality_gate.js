/**
 * CHAITUCODES AI ORCHESTRATOR // AUTOMATED QUALITY GATE & SECURITY SCANNER
 * Enforces Definition of Done: Forge Build, Tests, Slither Audit & Secret Scanning.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

class QualityGate {
  constructor(workspaceDir) {
    this.workspaceDir = workspaceDir;
    this.env = {
      ...process.env,
      PATH: `${path.join(process.env.HOME, '.local', 'bin')}:/opt/homebrew/bin:${process.env.PATH}`
    };
  }

  runFullAudit() {
    const results = {
      passed: true,
      checks: {},
      diagnostics: [],
      rawOutput: ''
    };

    // 1. Scan for hardcoded secrets or forbidden commands in git diff
    const securityCheck = this.scanSecurityViolations();
    results.checks.security = securityCheck;
    if (!securityCheck.passed) {
      results.passed = false;
      results.diagnostics.push(...securityCheck.issues);
    }

    // 2. Check if Foundry project exists
    const hasFoundry = fs.existsSync(path.join(this.workspaceDir, 'foundry.toml')) || fs.existsSync(path.join(this.workspaceDir, 'contracts', 'foundry.toml'));

    if (hasFoundry) {
      const foundryDir = fs.existsSync(path.join(this.workspaceDir, 'foundry.toml'))
        ? this.workspaceDir
        : path.join(this.workspaceDir, 'contracts');

      // 3. Forge fmt & build
      try {
        execSync('forge fmt', { cwd: foundryDir, stdio: 'pipe', env: this.env });
        results.checks.forgeFmt = { passed: true };
      } catch (e) {
        results.checks.forgeFmt = { passed: false, error: e.message };
      }

      try {
        const buildOut = execSync('forge build', { cwd: foundryDir, encoding: 'utf8', env: this.env });
        results.checks.forgeBuild = { passed: true, output: buildOut };
      } catch (e) {
        results.passed = false;
        results.checks.forgeBuild = { passed: false, error: e.stderr || e.stdout || e.message };
        results.diagnostics.push({
          type: 'compiler',
          message: e.stderr || e.stdout || 'Forge compilation failed'
        });
      }

      // 4. Forge test
      if (results.checks.forgeBuild && results.checks.forgeBuild.passed) {
        try {
          const testOut = execSync('forge test -vvv', { cwd: foundryDir, encoding: 'utf8', env: this.env });
          results.checks.forgeTest = { passed: true, output: testOut };
        } catch (e) {
          results.passed = false;
          results.checks.forgeTest = { passed: false, error: e.stdout || e.stderr || e.message };
          results.diagnostics.push({
            type: 'test_failure',
            message: e.stdout || e.stderr || 'Forge tests failed'
          });
        }
      }

      // 5. Slither Static Analysis (Warning level, non-blocking for false positives unless High)
      try {
        const slitherOut = execSync('slither . --exclude-dependencies --filter-paths "lib|test|script"', {
          cwd: foundryDir,
          encoding: 'utf8',
          env: this.env
        });
        results.checks.slither = { passed: true, output: slitherOut };
      } catch (e) {
        const output = (e.stdout || '') + (e.stderr || '');
        const hasHigh = output.includes('High:') || output.includes('CRITICAL:');
        results.checks.slither = { passed: !hasHigh, output };
        if (hasHigh) {
          results.passed = false;
          results.diagnostics.push({
            type: 'security_high',
            message: 'Slither detected High or Critical severity findings.'
          });
        }
      }
    }

    // 6. Clinqy Browser Context & Frontend Runtime Error Check
    try {
      const pageText = execSync('clinqy page read 2>/dev/null || true', { encoding: 'utf8', env: this.env }).trim();
      if (pageText && (pageText.includes('Unhandled Runtime Error') || pageText.includes('Hydration failed') || pageText.includes('Console Error:'))) {
        results.passed = false;
        results.diagnostics.push({
          type: 'browser_runtime_error',
          message: `Clinqy caught runtime errors on active browser tab: ${pageText.slice(0, 300)}`
        });
      }
    } catch {}

    return results;
  }

  scanSecurityViolations() {
    const issues = [];
    try {
      const diff = execSync(`git -C "${this.workspaceDir}" diff HEAD 2>/dev/null || git -C "${this.workspaceDir}" status --porcelain 2>/dev/null`, {
        encoding: 'utf8'
      });

      // Check for .env commits
      if (diff.includes('.env') && !diff.includes('.env.example')) {
        issues.push({ type: 'security', message: 'Detected .env file staged or modified. Private keys must stay out of git.' });
      }

      // Check for forbidden commands in code/scripts
      if (diff.includes('--broadcast') && !diff.includes('without --broadcast') && !diff.includes('--account burner')) {
        issues.push({ type: 'security', message: 'Detected unapproved --broadcast flag in automated script.' });
      }

      if (diff.includes('cast send') || diff.includes('cast wallet')) {
        issues.push({ type: 'security', message: 'Detected cast send / cast wallet in script or diff.' });
      }
    } catch {}

    return {
      passed: issues.length === 0,
      issues
    };
  }
}

module.exports = { QualityGate };
