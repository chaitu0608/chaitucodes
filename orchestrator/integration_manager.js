'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { redactSensitive } = require('./redaction');
const { copySafeTree, diffWorkspaceTrees, hashTree, within, isSensitiveName } = require('./workspace_isolator');
const { validMissionId } = require('./mission_store');

const MAX_INTEGRATION_FILE_BYTES = 16 * 1024 * 1024;
const VERIFY_BINARIES = new Set([
  'bun', 'cargo', 'cmake', 'deno', 'dotnet', 'eslint', 'forge', 'go', 'make',
  'mvn', 'node', 'npm', 'pnpm', 'prettier', 'pytest', 'python', 'python3',
  'swift', 'swiftc', 'tsc', 'yarn'
]);
const BLOCKED_VERIFY_ARGUMENT = /(?:--broadcast|--publish|\bdeploy\b|\brelease\b|\bpublish\b|\bpush\b|\bdelete\b|\binstall\b|\badd\b|\bupgrade\b|\bterraform\s+apply\b|\brm\s+-rf\b)/i;

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function validateRelative(relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || relative.includes('\\') ||
      relative.startsWith('/') || /^[a-zA-Z]:/.test(relative) || /[\x00-\x1f\x7f]/.test(relative)) {
    throw new Error('Unsafe integration path was rejected.');
  }
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || isSensitiveName(part))) {
    throw new Error('Sensitive or unsafe integration path was rejected.');
  }
  return parts;
}

function resolveFile(rootPath, relative, { createParents = false, directoryMode = 0o700 } = {}) {
  const parts = validateRelative(relative);
  const root = fs.realpathSync(rootPath);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Integration path crosses a symlink or non-directory.');
    } catch (error) {
      if (error.code !== 'ENOENT' || !createParents) throw error;
      fs.mkdirSync(current, { mode: directoryMode });
      fs.chmodSync(current, directoryMode);
    }
  }
  const target = path.join(current, parts.at(-1));
  if (!within(root, target)) throw new Error('Integration path escaped its workspace.');
  return target;
}

function readState(root, relative) {
  const target = resolveFile(root, relative);
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Integration target is not a regular file.');
    if (stat.size > MAX_INTEGRATION_FILE_BYTES) throw new Error('Integration file exceeds the 16 MiB safety limit.');
    const bytes = fs.readFileSync(target);
    return { exists: true, hash: sha256(bytes), bytes, mode: stat.mode & 0o777 };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, hash: null, bytes: null, mode: null };
    throw error;
  }
}

function inspectWorkerFile(root, relative) {
  const state = readState(root, relative);
  if (!state.exists) return state;
  if (state.bytes.includes(0)) throw new Error('Binary worker output cannot be integrated automatically: ' + relative);
  const text = state.bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(state.bytes)) throw new Error('Non-UTF-8 worker output cannot be integrated automatically: ' + relative);
  if (redactSensitive(text) !== text) throw new Error('Credential-like content was detected in worker output: ' + relative);
  return state;
}

function atomicWrite(target, bytes, mode = 0o600) {
  const directory = path.dirname(target);
  const temporary = path.join(directory, '.chaitucodes-tmp-' + randomUUID());
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, target);
    try {
      const directoryFd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {}
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function atomicDelete(target) {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Integration delete target is not a regular file.');
    fs.unlinkSync(target);
    try {
      const directoryFd = fs.openSync(path.dirname(target), 'r');
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {}
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function atomicJson(file, value) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = file + '.tmp-' + randomUUID();
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, file);
    try { fs.chmodSync(file, 0o600); } catch {}
    try {
      const directoryFd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {}
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function normalizeTaskStatus(status) {
  return ['COMPLETED', 'SUCCEEDED'].includes(status);
}

class IntegrationManager {
  constructor({ stateDir = path.join(os.homedir(), '.chaitucodes', 'state') } = {}) {
    this.stateDir = path.resolve(stateDir);
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.stateDir, 0o700); } catch {}
    this.stateDir = fs.realpathSync(this.stateDir);
    this.integrationsDir = path.join(this.stateDir, 'integrations');
    fs.mkdirSync(this.integrationsDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.integrationsDir, 0o700); } catch {}
    this.integrationsDir = fs.realpathSync(this.integrationsDir);
  }

  missionDir(missionId) {
    if (!validMissionId(missionId)) throw new Error('Invalid mission id.');
    return path.join(this.integrationsDir, missionId);
  }

  lockFile(missionId) {
    if (!validMissionId(missionId)) throw new Error('Invalid mission id.');
    return path.join(this.integrationsDir, 'locks', missionId + '.lock');
  }

  withLock(missionId, operation) {
    const file = this.lockFile(missionId);
    const directory = path.dirname(file);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(directory, 0o700); } catch {}
    const token = randomUUID();
    let fd;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      if (owner?.host === os.hostname() && Number.isInteger(owner.pid) && owner.pid > 0) {
        let alive = true;
        try { process.kill(owner.pid, 0); } catch (probeError) { alive = probeError.code !== 'ESRCH'; }
        if (!alive) {
          fs.unlinkSync(file);
          return this.withLock(missionId, operation);
        }
      }
      throw new Error('Another ChaituCodes process is preparing or applying this mission integration.');
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString() }) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } catch (error) {
      try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(file); } catch {}
      throw error;
    }
    fs.closeSync(fd);
    try {
      const directoryFd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {}
    try {
      return operation();
    } finally {
      try {
        const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (owner.token === token) fs.unlinkSync(file);
      } catch {}
    }
  }

  validateMission(mission) {
    if (!mission || !validMissionId(mission.id) || !mission.workspace || !mission.baseWorkspacePath || !mission.isolationRoot) {
      throw new Error('This mission has no durable isolated worker results to integrate. Run it with --isolated-workers first.');
    }
    const workspace = fs.realpathSync(mission.workspace);
    const isolationRoot = fs.realpathSync(mission.isolationRoot);
    const base = fs.realpathSync(mission.baseWorkspacePath);
    if (!within(isolationRoot, base)) throw new Error('Mission baseline is outside its managed isolation root.');
    return { workspace, isolationRoot, base };
  }

  latestFile(missionId) { return path.join(this.missionDir(missionId), 'latest.json'); }

  loadLatest(missionId) {
    const missionDir = this.missionDir(missionId);
    const missionStat = fs.lstatSync(missionDir);
    if (missionStat.isSymbolicLink() || !missionStat.isDirectory() || !within(this.integrationsDir, fs.realpathSync(missionDir))) {
      throw new Error('Integration mission state is outside its managed directory.');
    }
    const latestFile = this.latestFile(missionId);
    let latest;
    try {
      const latestStat = fs.lstatSync(latestFile);
      if (latestStat.isSymbolicLink() || !latestStat.isFile()) throw new Error('Integration pointer is not a regular file.');
      latest = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
    }
    catch { throw new Error('No prepared integration exists. Run `chaitucodes mission prepare MISSION_ID` first.'); }
    if (typeof latest.planId !== 'string' || !/^[a-f0-9-]{36}$/i.test(latest.planId)) throw new Error('Integration pointer is invalid.');
    const planDir = path.join(missionDir, latest.planId);
    const planDirStat = fs.lstatSync(planDir);
    if (planDirStat.isSymbolicLink() || !planDirStat.isDirectory() || !within(fs.realpathSync(missionDir), fs.realpathSync(planDir))) throw new Error('Prepared integration is outside its managed directory.');
    const planFile = path.join(planDir, 'plan.json');
    const planStat = fs.lstatSync(planFile);
    if (planStat.isSymbolicLink() || !planStat.isFile()) throw new Error('Prepared integration state is not a regular file.');
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    if (plan.schemaVersion !== 1 || plan.id !== latest.planId || plan.missionId !== missionId) throw new Error('Prepared integration state is invalid.');
    return { plan, planDir, planFile };
  }

  prepare(mission, taskIds = []) {
    return this.withLock(mission?.id, () => this.prepareUnlocked(mission, taskIds));
  }

  prepareUnlocked(mission, taskIds = []) {
    const { workspace, isolationRoot, base } = this.validateMission(mission);
    const allTasks = mission.tasks || [];
    const allTasksById = new Map(allTasks.map(task => [task.id, task]));
    if (taskIds.some(id => !allTasksById.has(id))) throw new Error('One or more selected task IDs are not in this mission.');
    const includedIds = new Set(taskIds.length ? taskIds : allTasks
      .filter(task => normalizeTaskStatus(task.status) && task.result?.success === true && task.result?.workspacePath)
      .map(task => task.id));
    const includeDependencies = taskId => {
      const task = allTasksById.get(taskId);
      for (const dependencyId of task?.dependencies || []) {
        if (!allTasksById.has(dependencyId)) throw new Error('A selected task refers to a missing dependency.');
        if (includedIds.has(dependencyId)) continue;
        includedIds.add(dependencyId);
        includeDependencies(dependencyId);
      }
    };
    for (const taskId of [...includedIds]) includeDependencies(taskId);
    const selected = allTasks.filter(task => includedIds.has(task.id));
    if (!selected.length) throw new Error('No successful isolated task results are available to integrate.');
    if (selected.some(task => !normalizeTaskStatus(task.status) || task.result?.success !== true || !task.result?.workspacePath)) {
      throw new Error('Every selected task and its prerequisites must be completed successfully with an isolated workspace result.');
    }

    const contributions = new Map();
    const conflicts = [];
    const dependsOn = (taskId, ancestorId, seen = new Set()) => {
      if (seen.has(taskId)) return false;
      seen.add(taskId);
      const task = allTasksById.get(taskId);
      for (const dependencyId of task?.dependencies || []) {
        if (dependencyId === ancestorId || dependsOn(dependencyId, ancestorId, seen)) return true;
      }
      return false;
    };
    for (const task of selected) {
      const worker = fs.realpathSync(task.result.workspacePath);
      if (!within(isolationRoot, worker)) throw new Error('A task result is outside the mission isolation root.');
      let taskBasePath = task.result.baseWorkspacePath;
      if (!taskBasePath && task.dependencies?.length) {
        const dependencyOutputs = task.dependencies.map(id => {
          const dependency = allTasksById.get(id);
          if (!dependency?.result?.workspacePath) throw new Error('A dependency workspace is missing from saved mission history.');
          const candidate = fs.realpathSync(dependency.result.workspacePath);
          return { path: candidate, hash: hashTree(candidate) };
        });
        const uniqueDependencyOutputs = [...new Map(dependencyOutputs.map(item => [item.hash, item])).values()];
        if (uniqueDependencyOutputs.length !== 1) throw new Error('Legacy mission has multiple divergent dependency workspaces; resolve them manually before integration.');
        taskBasePath = uniqueDependencyOutputs[0].path;
      }
      const taskBase = taskBasePath ? fs.realpathSync(taskBasePath) : base;
      if (!within(isolationRoot, taskBase)) throw new Error('A task baseline is outside the mission isolation root.');
      const changedFiles = diffWorkspaceTrees(taskBase, worker, { maxFiles: 50000 }).files;
      for (const relative of changedFiles) {
        validateRelative(relative);
        const after = inspectWorkerFile(worker, relative);
        const projectBase = inspectWorkerFile(base, relative);
        const live = inspectWorkerFile(workspace, relative);
        const change = {
          taskId: task.id,
          path: relative,
          beforeHash: projectBase.hash,
          initialTargetHash: live.hash,
          afterHash: after.hash,
          deleted: !after.exists,
          workerWorkspace: worker,
          tasks: [task.id],
          alreadyApplied: live.hash === after.hash
        };
        const forPath = contributions.get(relative) || [];
        forPath.push(change);
        contributions.set(relative, forPath);
        if (live.hash !== projectBase.hash && live.hash !== after.hash) {
          conflicts.push({ path: relative, tasks: [task.id], reason: 'project-file-changed-since-mission' });
        }
      }
    }

    const byPath = new Map();
    for (const [relative, entries] of contributions) {
      const distinct = new Set(entries.map(entry => entry.afterHash));
      if (distinct.size > 1) {
        const maximal = entries.filter(entry => !entries.some(other => other.taskId !== entry.taskId && dependsOn(other.taskId, entry.taskId)));
        const maximalHashes = new Set(maximal.map(entry => entry.afterHash));
        if (maximalHashes.size > 1) {
          conflicts.push({ path: relative, tasks: maximal.map(entry => entry.taskId), reason: 'different-worker-results' });
          continue;
        }
      }
      const chosen = entries.reduce((current, entry) => {
        if (!current) return entry;
        if (dependsOn(entry.taskId, current.taskId)) return entry;
        if (dependsOn(current.taskId, entry.taskId)) return current;
        return current;
      }, null);
      if (chosen) {
        chosen.tasks = [...new Set(entries.filter(entry => entry.afterHash === chosen.afterHash).map(entry => entry.taskId))];
        byPath.set(relative, chosen);
      }
    }

    const uniqueConflicts = [...new Map(conflicts.map(item => [JSON.stringify([item.path, item.tasks, item.reason]), item])).values()];
    const id = randomUUID();
    const missionDir = this.missionDir(mission.id);
    fs.mkdirSync(missionDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(missionDir, 0o700); } catch {}
    const missionDirStat = fs.lstatSync(missionDir);
    if (missionDirStat.isSymbolicLink() || !missionDirStat.isDirectory() || !within(this.integrationsDir, fs.realpathSync(missionDir))) throw new Error('Integration mission state is outside its managed directory.');
    const planDir = path.join(missionDir, id);
    fs.mkdirSync(planDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(planDir, 0o700); } catch {}
    const changes = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    const plan = {
      schemaVersion: 1,
      id,
      missionId: mission.id,
      createdAt: new Date().toISOString(),
      status: uniqueConflicts.length ? 'CONFLICTED' : 'PREPARED',
      workspace,
      baseWorkspacePath: base,
      isolationRoot,
      selectedTaskIds: selected.map(task => task.id),
      changes,
      conflicts: uniqueConflicts,
      verification: { status: 'not-run' },
      transactionId: null
    };

    if (!uniqueConflicts.length) {
      const stagedWorkspace = path.join(planDir, 'workspace');
      const excludes = [this.stateDir, isolationRoot].filter(item => within(workspace, item));
      copySafeTree(workspace, stagedWorkspace, { excludePaths: excludes });
      for (const change of changes) {
        const destination = resolveFile(stagedWorkspace, change.path, { createParents: !change.deleted });
        if (change.deleted) atomicDelete(destination);
        else {
          const source = readState(change.workerWorkspace, change.path);
          atomicWrite(destination, source.bytes, 0o644);
        }
      }
      plan.stagedWorkspace = stagedWorkspace;
      plan.stagedHash = hashTree(stagedWorkspace);
    }

    atomicJson(path.join(planDir, 'plan.json'), plan);
    atomicJson(this.latestFile(mission.id), { planId: id });
    return plan;
  }

  review(missionId) {
    const loaded = this.loadLatest(missionId);
    const { plan } = loaded;
    const allDiff = plan.stagedWorkspace ? diffWorkspaceTrees(plan.baseWorkspacePath, plan.stagedWorkspace, { maxFiles: 50000, maxLines: 80 }) : { files: [], previews: [], truncated: false };
    const paths = new Set(plan.changes.map(change => change.path));
    const files = allDiff.files.filter(file => paths.has(file));
    const previews = allDiff.previews.filter(file => paths.has(file.path));
    const diff = { files, previews, truncated: files.length > 100 };
    return { ...loaded, diff };
  }

  savePlan(plan, planFile) { atomicJson(planFile, plan); }

  verify(missionId, command) {
    return this.withLock(missionId, () => this.verifyUnlocked(missionId, command));
  }

  verifyUnlocked(missionId, command) {
    if (!Array.isArray(command) || command.length < 1 || command.length > 33 || command.some(value => typeof value !== 'string' || value.includes('\0') || value.length > 2000)) {
      throw new Error('Provide a bounded JSON command array, for example `["npm","test"]`.');
    }
    const executable = command[0];
    if (!VERIFY_BINARIES.has(executable) || executable.includes('/') || executable.includes('\\')) throw new Error('Verification executable is not on the local-check allowlist.');
    if (BLOCKED_VERIFY_ARGUMENT.test(command.slice(1).join(' '))) throw new Error('Deployment, publishing, broadcasting, destructive and release arguments are blocked in verification.');
    const loaded = this.loadLatest(missionId);
    const { plan, planDir, planFile } = loaded;
    if (plan.status !== 'PREPARED' || !plan.stagedWorkspace || !fs.existsSync(plan.stagedWorkspace)) throw new Error('Integration is not in a prepared, conflict-free state.');
    if (hashTree(plan.stagedWorkspace) !== plan.stagedHash) throw new Error('Prepared integration files changed; prepare a fresh review before verification.');
    const isolatedHome = path.join(planDir, 'verification-home');
    const isolatedTmp = path.join(planDir, 'verification-tmp');
    const verificationWorkspace = path.join(planDir, 'verification-workspace');
    fs.mkdirSync(isolatedHome, { recursive: true, mode: 0o700 });
    fs.mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });
    if (fs.existsSync(verificationWorkspace)) {
      const stat = fs.lstatSync(verificationWorkspace);
      if (stat.isSymbolicLink() || !stat.isDirectory() || !within(planDir, fs.realpathSync(verificationWorkspace))) throw new Error('Previous verification workspace is outside the managed integration directory.');
      fs.rmSync(verificationWorkspace, { recursive: true, force: true });
    }
    copySafeTree(plan.stagedWorkspace, verificationWorkspace);
    const env = {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: isolatedHome,
      TMPDIR: isolatedTmp,
      LANG: process.env.LANG || 'C',
      LC_ALL: process.env.LC_ALL || 'C',
      CI: '1'
    };
    const started = Date.now();
    const result = spawnSync(executable, command.slice(1), {
      cwd: verificationWorkspace,
      env,
      shell: false,
      encoding: 'utf8',
      timeout: 5 * 60 * 1000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });
    const finished = Date.now();
    const output = redactSensitive([result.stdout || '', result.stderr || '', result.error?.message || ''].join('\n'))
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .split(/\r?\n/).slice(-80).join('\n').slice(-20000);
    plan.verification = {
      status: !result.error && result.status === 0 ? 'passed' : 'failed',
      executable,
      exitCode: Number.isInteger(result.status) ? result.status : null,
      timedOut: result.error?.code === 'ETIMEDOUT',
      durationMs: Math.max(0, finished - started),
      outputHash: sha256(Buffer.from(output, 'utf8')),
      workspaceHash: hashTree(verificationWorkspace),
      completedAt: new Date(finished).toISOString()
    };
    this.savePlan(plan, planFile);
    return { plan, output };
  }

  revalidate(plan) {
    const { workspace, isolationRoot, base } = this.validateMission({
      id: plan.missionId, workspace: plan.workspace, isolationRoot: plan.isolationRoot, baseWorkspacePath: plan.baseWorkspacePath
    });
    for (const change of plan.changes) {
      validateRelative(change.path);
      if (!within(isolationRoot, fs.realpathSync(change.workerWorkspace))) throw new Error('Worker result escaped its managed isolation root.');
      const target = inspectWorkerFile(workspace, change.path);
      if (target.hash !== change.initialTargetHash && target.hash !== change.afterHash) {
        throw new Error('Project file changed after review; prepare a new integration before applying: ' + change.path);
      }
      const baseline = inspectWorkerFile(base, change.path);
      if (baseline.hash !== change.beforeHash) throw new Error('Mission baseline changed since review: ' + change.path);
      const worker = inspectWorkerFile(change.workerWorkspace, change.path);
      if (worker.hash !== change.afterHash) throw new Error('Worker result changed after review: ' + change.path);
    }
  }

  apply(missionId, options = {}) {
    return this.withLock(missionId, () => this.applyUnlocked(missionId, options));
  }

  applyUnlocked(missionId, { approve = false, allowUnverified = false } = {}) {
    if (approve !== true) throw new Error('Applying worker changes requires explicit `--approve`.');
    const loaded = this.loadLatest(missionId);
    const { plan, planDir, planFile } = loaded;
    if (plan.status !== 'PREPARED') throw new Error('Only a prepared, conflict-free integration can be applied.');
    if (!plan.stagedWorkspace || hashTree(plan.stagedWorkspace) !== plan.stagedHash) throw new Error('Prepared integration changed after review; prepare a fresh integration before applying.');
    if (plan.verification?.status !== 'passed' && allowUnverified !== true) throw new Error('Successful verification is required. Run `mission verify`, or explicitly use `--allow-unverified` after reviewing the risk.');
    this.revalidate(plan);
    const transactionId = randomUUID();
    const transactionDir = path.join(planDir, 'transactions', transactionId);
    const backupRoot = path.join(transactionDir, 'files');
    fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(transactionDir, 0o700); fs.chmodSync(backupRoot, 0o700); } catch {}
    const entries = [];
    for (const change of plan.changes) {
      const target = inspectWorkerFile(plan.workspace, change.path);
      const source = change.deleted ? null : readState(change.workerWorkspace, change.path);
      const backupPath = target.exists ? path.join(backupRoot, ...validateRelative(change.path)) : null;
      if (target.exists) atomicWrite(resolveFile(backupRoot, change.path, { createParents: true }), target.bytes, 0o600);
      entries.push({ path: change.path, existed: target.exists, originalHash: target.hash, originalMode: target.mode,
        backupPath, appliedHash: source?.hash || null });
    }
    const manifest = { schemaVersion: 1, transactionId, missionId, createdAt: new Date().toISOString(), status: 'PREPARED', entries };
    atomicJson(path.join(transactionDir, 'transaction.json'), manifest);
    plan.status = 'APPLYING';
    plan.transactionId = transactionId;
    this.savePlan(plan, planFile);
    manifest.status = 'APPLYING';
    atomicJson(path.join(transactionDir, 'transaction.json'), manifest);
    try {
      for (const change of plan.changes) {
        const targetPath = resolveFile(plan.workspace, change.path, { createParents: !change.deleted, directoryMode: 0o755 });
        const live = inspectWorkerFile(plan.workspace, change.path);
        if (live.hash === change.afterHash) continue;
        if (live.hash !== change.initialTargetHash) throw new Error('Project changed during application; stopping safely at ' + change.path);
        if (change.deleted) atomicDelete(targetPath);
        else {
          const source = readState(change.workerWorkspace, change.path);
          atomicWrite(targetPath, source.bytes, live.mode || 0o644);
        }
      }
    } catch (error) {
      const rollbackErrors = [];
      for (const entry of [...entries].reverse()) {
        try {
          const current = inspectWorkerFile(plan.workspace, entry.path);
          if (current.hash === entry.originalHash) continue;
          if (current.hash !== entry.appliedHash) throw new Error('Changed again during rollback; preserved current file.');
          const target = resolveFile(plan.workspace, entry.path, { createParents: entry.existed, directoryMode: 0o755 });
          if (entry.existed) atomicWrite(target, fs.readFileSync(entry.backupPath), entry.originalMode || 0o644);
          else atomicDelete(target);
        } catch (rollbackError) { rollbackErrors.push(entry.path + ': ' + rollbackError.message); }
      }
      manifest.status = rollbackErrors.length ? 'ROLLBACK_INCOMPLETE' : 'ROLLED_BACK_AFTER_ERROR';
      manifest.error = redactSensitive(error.message).slice(0, 500);
      manifest.rollbackErrors = rollbackErrors;
      atomicJson(path.join(transactionDir, 'transaction.json'), manifest);
      plan.status = rollbackErrors.length ? 'ROLLBACK_INCOMPLETE' : 'ROLLED_BACK_AFTER_ERROR';
      plan.transactionId = transactionId;
      this.savePlan(plan, planFile);
      if (rollbackErrors.length) throw new Error('Integration failed and rollback needs attention. Recovery data: ' + transactionDir + ' (' + rollbackErrors.join('; ') + ')');
      throw new Error('Integration failed; applied files were restored from the recovery snapshot: ' + error.message);
    }
    manifest.status = 'APPLIED';
    manifest.appliedAt = new Date().toISOString();
    atomicJson(path.join(transactionDir, 'transaction.json'), manifest);
    plan.status = 'APPLIED';
    plan.transactionId = transactionId;
    plan.appliedAt = manifest.appliedAt;
    plan.appliedUnverified = plan.verification?.status !== 'passed';
    this.savePlan(plan, planFile);
    return { plan, transactionDir, appliedFiles: entries.filter(entry => entry.originalHash !== entry.appliedHash).length };
  }

  rollback(missionId, options = {}) {
    return this.withLock(missionId, () => this.rollbackUnlocked(missionId, options));
  }

  rollbackUnlocked(missionId, { approve = false } = {}) {
    if (approve !== true) throw new Error('Rollback requires explicit `--approve`.');
    const loaded = this.loadLatest(missionId);
    const { plan, planDir, planFile } = loaded;
    if (!['APPLIED', 'APPLYING', 'ROLLBACK_INCOMPLETE'].includes(plan.status) || !plan.transactionId) throw new Error('There is no applied or interrupted integration transaction to roll back.');
    const transactionFile = path.join(planDir, 'transactions', plan.transactionId, 'transaction.json');
    const manifest = JSON.parse(fs.readFileSync(transactionFile, 'utf8'));
    if (!['PREPARED', 'APPLYING', 'APPLIED', 'ROLLBACK_INCOMPLETE'].includes(manifest.status) || manifest.missionId !== missionId) throw new Error('Recovery transaction is invalid or already used.');
    for (const entry of manifest.entries) {
      const live = inspectWorkerFile(plan.workspace, entry.path);
      if (live.hash !== entry.appliedHash && live.hash !== entry.originalHash) throw new Error('Project changed after integration; rollback stopped before modifying files: ' + entry.path);
    }
    let restoredFiles = 0;
    for (const entry of manifest.entries) {
      const current = inspectWorkerFile(plan.workspace, entry.path);
      if (current.hash === entry.originalHash) continue;
      const target = resolveFile(plan.workspace, entry.path, { createParents: entry.existed, directoryMode: 0o755 });
      if (entry.existed) atomicWrite(target, fs.readFileSync(entry.backupPath), entry.originalMode || 0o644);
      else atomicDelete(target);
      restoredFiles += 1;
    }
    manifest.status = 'ROLLED_BACK';
    manifest.rolledBackAt = new Date().toISOString();
    atomicJson(transactionFile, manifest);
    plan.status = 'ROLLED_BACK';
    plan.rolledBackAt = manifest.rolledBackAt;
    this.savePlan(plan, planFile);
    return { plan, restoredFiles };
  }
}

module.exports = { IntegrationManager, validateRelative, readState, MAX_INTEGRATION_FILE_BYTES };
