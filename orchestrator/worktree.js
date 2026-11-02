/**
 * CHAITUCODES AI ORCHESTRATOR // GIT WORKSPACE & WORKTREE ISOLATION
 * Provides concurrent agent isolation using Git worktrees or safe branch staging.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

class WorktreeManager {
  constructor(workspaceDir) {
    this.workspaceDir = workspaceDir;
    this.isGit = fs.existsSync(path.join(workspaceDir, '.git'));
    this.worktreeDir = path.join(workspaceDir, '.worktrees');
  }

  createWorktree(taskId) {
    if (!this.isGit) {
      return { path: this.workspaceDir, isIsolated: false };
    }

    const branchName = `orchestrator/${taskId}`;
    const targetPath = path.join(this.worktreeDir, taskId);

    try {
      if (!fs.existsSync(this.worktreeDir)) {
        fs.mkdirSync(this.worktreeDir, { recursive: true });
      }

      // Check if branch already exists and delete or reuse
      try {
        execSync(`git -C "${this.workspaceDir}" branch -D "${branchName}" 2>/dev/null`);
      } catch {}

      // Create new worktree
      execSync(`git -C "${this.workspaceDir}" worktree add -b "${branchName}" "${targetPath}" HEAD`, { stdio: 'pipe' });
      return { path: targetPath, branchName, isIsolated: true };
    } catch (err) {
      // Fallback to direct workspace execution if worktree creation fails
      return { path: this.workspaceDir, isIsolated: false, error: err.message };
    }
  }

  mergeAndCleanup(taskId, commitMessage) {
    if (!this.isGit) return { success: true };

    const targetPath = path.join(this.worktreeDir, taskId);
    const branchName = `orchestrator/${taskId}`;

    try {
      if (fs.existsSync(targetPath)) {
        // Stage any changes in worktree
        execSync(`git -C "${targetPath}" add . 2>/dev/null || true`);
        try {
          execSync(`git -C "${targetPath}" commit -m "${commitMessage || `feat: ${taskId}`}" 2>/dev/null || true`);
        } catch {}

        // Remove worktree
        execSync(`git -C "${this.workspaceDir}" worktree remove --force "${targetPath}" 2>/dev/null || true`);

        // Merge into current active branch
        execSync(`git -C "${this.workspaceDir}" merge --no-ff "${branchName}" -m "merge: ${commitMessage || taskId}" 2>/dev/null || true`);

        // Delete temporary branch
        execSync(`git -C "${this.workspaceDir}" branch -d "${branchName}" 2>/dev/null || true`);
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  cleanupAll() {
    if (this.isGit && fs.existsSync(this.worktreeDir)) {
      try {
        execSync(`git -C "${this.workspaceDir}" worktree prune 2>/dev/null || true`);
      } catch {}
    }
  }
}

module.exports = { WorktreeManager };
