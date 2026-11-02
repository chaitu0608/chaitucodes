'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validMissionId } = require('./mission_store');

const EXCLUDED_NAMES = new Set([
  '.git', '.worktrees', '.aws', '.ssh', '.azure', '.gcloud', '.kube', '.docker',
  '.terraform', '.pulumi', '.env', '.envrc', '.npmrc', '.netrc', '.pypirc',
  '.yarnrc.yml', 'pip.conf'
]);
const OMIT_DIRS = new Set(['.git', '.worktrees', '.aws', '.ssh', '.azure', '.gcloud', '.kube', '.docker', '.terraform', '.pulumi']);
const MAX_FILES = 200000;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;

function isSensitiveName(name) {
  const lower = String(name).toLowerCase();
  return EXCLUDED_NAMES.has(lower) || lower.startsWith('.env.') ||
    /(^|[._-])(secret|secrets|credential|credentials|token)([._-]|$)/i.test(lower) ||
    /^id_(rsa|dsa|ed25519|ecdsa)(?:\..*)?$/i.test(lower) ||
    /\.(pem|key|p12|pfx|mobileprovision)$/i.test(lower) ||
    /\.tfstate(?:\.backup)?$/i.test(lower);
}

function isExcludedRelative(relative, directory) {
  const parts = relative.split(path.sep).filter(Boolean);
  if (parts.some(part => isSensitiveName(part))) return true;
  return directory && parts.some(part => OMIT_DIRS.has(part.toLowerCase()));
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function hashTree(rootDir) {
  const root = fs.realpathSync(rootDir);
  const entries = [];
  function visit(dir, relativeDir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.join(relativeDir, entry.name);
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        if (isExcludedRelative(relative, true)) continue;
        entries.push('d:' + relative);
        visit(full, relative);
      } else if (stat.isSymbolicLink()) {
        entries.push('l:' + relative + ':' + fs.readlinkSync(full));
      } else if (stat.isFile()) {
        entries.push('f:' + relative + ':' + createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
      }
    }
  }
  visit(root, '');
  return createHash('sha256').update(entries.join('\n'), 'utf8').digest('hex');
}

function copySafeTree(sourceDir, destinationDir, { maxFiles = MAX_FILES, maxBytes = MAX_BYTES, excludePaths = [] } = {}) {
  const root = fs.realpathSync(sourceDir);
  const destination = path.resolve(destinationDir);
  const excluded = excludePaths.map(item => path.resolve(item));
  let copiedFiles = 0;
  let copiedBytes = 0;
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });

  function copyDirectory(source, target, relativeDir) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(source, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.join(relativeDir, entry.name);
      if (isExcludedRelative(relative, entry.isDirectory())) continue;
      const sourcePath = path.join(source, entry.name);
      if (excluded.some(item => within(item, sourcePath))) continue;
      const targetPath = path.join(target, entry.name);
      const stat = fs.lstatSync(sourcePath);
      if (stat.isDirectory()) {
        copyDirectory(sourcePath, targetPath, relative);
      } else if (stat.isSymbolicLink()) {
        let resolved;
        try { resolved = fs.realpathSync(sourcePath); } catch { continue; }
        if (!within(root, resolved) || excluded.some(item => within(item, resolved))) continue;
        const targetRelative = path.relative(root, resolved);
        if (targetRelative && isExcludedRelative(targetRelative, fs.statSync(resolved).isDirectory())) continue;
        const copiedTarget = path.join(destination, targetRelative);
        const linkValue = path.relative(path.dirname(targetPath), copiedTarget) || '.';
        fs.symlinkSync(linkValue, targetPath, fs.statSync(resolved).isDirectory() ? 'dir' : 'file');
      } else if (stat.isFile()) {
        copiedFiles += 1;
        copiedBytes += stat.size;
        if (copiedFiles > maxFiles) throw new Error('Isolation snapshot exceeded the file-count safety limit.');
        if (copiedBytes > maxBytes) throw new Error('Isolation snapshot exceeded the 2 GiB safety limit.');
        fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
        try { fs.chmodSync(targetPath, stat.mode & 0o777); } catch {}
      }
    }
  }

  try {
    copyDirectory(root, destination, '');
    return { copiedFiles, copiedBytes, workspaceHash: hashTree(destination) };
  } catch (error) {
    try { fs.rmSync(destination, { recursive: true, force: true }); } catch {}
    throw error;
  }
}

class WorkspaceIsolator {
  constructor({ stateDir, maxFiles = MAX_FILES, maxBytes = MAX_BYTES } = {}) {
    if (!stateDir) throw new Error('Workspace isolation requires a state directory.');
    this.stateDir = path.resolve(stateDir);
    this.root = path.join(this.stateDir, 'isolated-workspaces');
    this.maxFiles = maxFiles;
    this.maxBytes = maxBytes;
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.root, 0o700); } catch {}
  }

  missionRoot(missionId) {
    if (!validMissionId(missionId)) throw new Error('Invalid mission id for workspace isolation.');
    return path.join(this.root, missionId);
  }

  initialize(missionId, sourceWorkspace) {
    const root = this.missionRoot(missionId);
    const base = path.join(root, 'base');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (fs.existsSync(base)) {
      return { root, base, workspaceHash: hashTree(base) };
    }
    const source = fs.realpathSync(sourceWorkspace);
    const resolvedStateDir = fs.realpathSync(this.stateDir);
    const excludedState = within(source, resolvedStateDir) ? [resolvedStateDir] : [];
    const copied = copySafeTree(source, base, { maxFiles: this.maxFiles, maxBytes: this.maxBytes, excludePaths: excludedState });
    return { root, base, ...copied };
  }

  createTaskWorkspace(missionId, task, dependencies, basePath) {
    const root = this.missionRoot(missionId);
    const candidateWorkspaces = (dependencies || [])
      .map(dependency => dependency.result?.workspacePath)
      .filter(Boolean)
      .map(workspacePath => path.resolve(workspacePath));
    const unique = [];
    for (const candidate of candidateWorkspaces) {
      if (!within(root, candidate) || !fs.existsSync(candidate)) {
        throw new Error('A dependency workspace is outside the mission isolation root.');
      }
      const hash = hashTree(candidate);
      if (!unique.some(item => item.hash === hash)) unique.push({ path: candidate, hash });
    }
    if (unique.length > 1) {
      throw new Error('This task has multiple dependency workspaces with different edits. Resolve them manually before continuing; ChaituCodes will not merge them.');
    }
    const source = unique[0]?.path || basePath;
    if (!within(root, source) || !fs.existsSync(source)) {
      throw new Error('The mission isolation base is missing or outside its safe root.');
    }
    const taskPart = String(task.id).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'task';
    const attemptNumber = Math.max(1, Array.isArray(task.attempts) ? task.attempts.length : 1);
    const target = path.join(root, 'workers', taskPart, 'attempt-' + String(attemptNumber).padStart(3, '0'));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const sourceHash = hashTree(source);
    const copied = copySafeTree(source, target, { maxFiles: this.maxFiles, maxBytes: this.maxBytes });
    return {
      workspacePath: target,
      baseHash: sourceHash,
      workspaceHash: copied.workspaceHash,
      changed: sourceHash !== copied.workspaceHash
    };
  }

  finishTaskWorkspace(workspacePath, baseHash) {
    const resolved = path.resolve(workspacePath);
    if (!within(this.root, resolved) || !fs.existsSync(resolved)) {
      throw new Error('Worker workspace is outside its managed isolation directory.');
    }
    const workspaceHash = hashTree(resolved);
    return {
      workspacePath: resolved,
      workspaceHash,
      changed: workspaceHash !== baseHash
    };
  }
}

module.exports = { WorkspaceIsolator, copySafeTree, hashTree, isSensitiveName, within };
