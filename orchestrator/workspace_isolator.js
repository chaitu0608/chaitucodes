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

function safeFileMap(rootDir, { maxFiles = 50000, maxBytes = 512 * 1024 * 1024 } = {}) {
  const root = fs.realpathSync(rootDir);
  const files = new Map();
  let totalBytes = 0;
  function visit(directory, relativeDir) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.join(relativeDir, entry.name);
      if (isExcludedRelative(relative, entry.isDirectory())) continue;
      const fullPath = path.join(directory, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isDirectory()) visit(fullPath, relative);
      else if (stat.isFile()) {
        if (files.size >= maxFiles) throw new Error('Diff scan exceeded the 50,000-file display safety limit.');
        totalBytes += stat.size;
        if (totalBytes > maxBytes) throw new Error('Diff scan exceeded the 512 MiB display safety limit.');
        files.set(relative, { fullPath, size: stat.size });
      }
    }
  }
  visit(root, '');
  return files;
}

function diffWorkspaceTrees(baseDir, workerDir, { maxFiles = 12, maxBytesPerFile = 65536, maxLines = 64 } = {}) {
  const baseRoot = fs.realpathSync(baseDir);
  const workerRoot = fs.realpathSync(workerDir);
  const before = safeFileMap(baseRoot);
  const after = safeFileMap(workerRoot);
  const changed = [...new Set([...before.keys(), ...after.keys()])].sort()
    .filter(relative => before.get(relative)?.size !== after.get(relative)?.size ||
      !before.has(relative) || !after.has(relative) ||
      createHash('sha256').update(fs.readFileSync(before.get(relative).fullPath)).digest('hex') !==
      createHash('sha256').update(fs.readFileSync(after.get(relative).fullPath)).digest('hex'));
  const previews = [];
  for (const relative of changed.slice(0, maxFiles)) {
    const oldFile = before.get(relative);
    const newFile = after.get(relative);
    const status = !oldFile ? 'added' : !newFile ? 'deleted' : 'modified';
    const row = { path: relative, status, lines: [] };
    if ((oldFile?.size || 0) > maxBytesPerFile || (newFile?.size || 0) > maxBytesPerFile) {
      row.lines.push('[Preview omitted: file exceeds the 64 KiB display limit.]');
    } else {
      const oldBuffer = oldFile ? fs.readFileSync(oldFile.fullPath) : Buffer.alloc(0);
      const newBuffer = newFile ? fs.readFileSync(newFile.fullPath) : Buffer.alloc(0);
      if (oldBuffer.includes(0) || newBuffer.includes(0)) {
        row.lines.push('[Binary file preview omitted.]');
      } else {
        const oldLines = oldBuffer.toString('utf8').split(/\r?\n/);
        const newLines = newBuffer.toString('utf8').split(/\r?\n/);
        let prefix = 0;
        while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
        let suffix = 0;
        while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
          oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1;
        const oldEnd = oldLines.length - suffix;
        const newEnd = newLines.length - suffix;
        const start = Math.max(0, prefix - 2);
        const endOld = Math.min(oldLines.length, oldEnd + 2);
        const endNew = Math.min(newLines.length, newEnd + 2);
        const contextBefore = oldLines.slice(start, prefix).map(line => '  ' + line);
        const removed = oldLines.slice(prefix, oldEnd).map(line => '- ' + line);
        const added = newLines.slice(prefix, newEnd).map(line => '+ ' + line);
        const contextAfter = oldLines.slice(oldEnd, endOld).map(line => '  ' + line);
        row.lines.push(...contextBefore, ...removed, ...added, ...contextAfter);
        if (row.lines.length > maxLines) row.lines = [...row.lines.slice(0, maxLines), '… preview truncated …'];
      }
    }
    previews.push(row);
  }
  return { files: changed, previews, truncated: changed.length > maxFiles };
}

function findWorkspaceConflicts(baseDir, isolationRoot, tasks = []) {
  const base = fs.realpathSync(baseDir);
  const root = fs.realpathSync(isolationRoot);
  if (!within(root, base)) throw new Error('Conflict baseline is outside the managed isolation root.');
  const before = safeFileMap(base);
  const results = new Map();
  for (const task of tasks) {
    if (task.status !== 'SUCCEEDED' || !task.result?.workspacePath) continue;
    const workspace = fs.realpathSync(path.resolve(task.result.workspacePath));
    if (!within(root, workspace)) throw new Error('A task result is outside the managed isolation root.');
    const after = safeFileMap(workspace);
    const paths = new Set([...before.keys(), ...after.keys()]);
    const changed = new Map();
    for (const relative of paths) {
      const oldFile = before.get(relative);
      const newFile = after.get(relative);
      const oldHash = oldFile ? createHash('sha256').update(fs.readFileSync(oldFile.fullPath)).digest('hex') : null;
      const newHash = newFile ? createHash('sha256').update(fs.readFileSync(newFile.fullPath)).digest('hex') : null;
      if (oldHash !== newHash) changed.set(relative, newHash || '[deleted]');
    }
    results.set(task.id, { task, changed });
  }

  const byId = new Map(tasks.map(task => [task.id, task]));
  const dependsOn = (taskId, ancestorId, seen = new Set()) => {
    if (seen.has(taskId)) return false;
    seen.add(taskId);
    const task = byId.get(taskId);
    for (const dependencyId of task?.dependencies || []) {
      if (dependencyId === ancestorId || dependsOn(dependencyId, ancestorId, seen)) return true;
    }
    return false;
  };
  const entries = [...results.values()];
  const conflicts = [];
  for (let leftIndex = 0; leftIndex < entries.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < entries.length; rightIndex += 1) {
      const left = entries[leftIndex];
      const right = entries[rightIndex];
      if (dependsOn(left.task.id, right.task.id) || dependsOn(right.task.id, left.task.id)) continue;
      for (const relative of left.changed.keys()) {
        if (right.changed.has(relative) && left.changed.get(relative) !== right.changed.get(relative)) {
          conflicts.push({ path: relative, tasks: [left.task.id, right.task.id] });
        }
      }
    }
  }
  return conflicts.sort((a, b) => a.path.localeCompare(b.path) || a.tasks.join(',').localeCompare(b.tasks.join(',')));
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
      baseWorkspacePath: source,
      baseHash: sourceHash,
      workspaceHash: copied.workspaceHash,
      changed: sourceHash !== copied.workspaceHash
    };
  }

  finishTaskWorkspace(workspacePath, baseHash, baseWorkspacePath) {
    const resolved = path.resolve(workspacePath);
    if (!within(this.root, resolved) || !fs.existsSync(resolved)) {
      throw new Error('Worker workspace is outside its managed isolation directory.');
    }
    const inferredBase = path.join(resolved, '..', '..', '..', 'base');
    const base = path.resolve(baseWorkspacePath || inferredBase);
    if (!within(this.root, base) || !fs.existsSync(base)) {
      throw new Error('The isolated workspace baseline is missing or outside its managed root.');
    }
    const realRoot = fs.realpathSync(this.root);
    const realWorkspace = fs.realpathSync(resolved);
    const realBase = fs.realpathSync(base);
    if (!within(realRoot, realWorkspace) || !within(realRoot, realBase)) {
      throw new Error('The isolated workspace or baseline resolves outside its managed root.');
    }
    const workspaceHash = hashTree(realWorkspace);
    const changedFiles = diffWorkspaceTrees(realBase, realWorkspace, { maxFiles: 50000 }).files;
    return {
      workspacePath: resolved,
      baseWorkspacePath: base,
      baseWorkspaceHash: baseHash,
      workspaceHash,
      changedFiles,
      changed: workspaceHash !== baseHash
    };
  }
}

module.exports = { WorkspaceIsolator, copySafeTree, hashTree, diffWorkspaceTrees, findWorkspaceConflicts, isSensitiveName, within };
