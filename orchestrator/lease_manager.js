'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Canceled while waiting for a worker slot.'));
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason || new Error('Canceled while waiting for a worker slot.'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

class LeaseManager {
  constructor({ stateDir = path.join(os.homedir(), '.chaitucodes', 'state'), globalConcurrency = 8, leaseMs = 60000, pollMs = 100 } = {}) {
    if (!Number.isInteger(globalConcurrency) || globalConcurrency < 1 || globalConcurrency > 32) {
      throw new Error('Global concurrency must be an integer from 1 to 32.');
    }
    this.stateDir = path.resolve(stateDir);
    this.root = path.join(this.stateDir, 'coordination');
    this.globalConcurrency = globalConcurrency;
    this.leaseMs = Math.max(10000, leaseMs);
    this.pollMs = Math.max(20, pollMs);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.stateDir, 0o700); } catch {}
    try { fs.chmodSync(this.root, 0o700); } catch {}
  }

  async withStateLock(fn, signal) {
    const lockDir = path.join(this.root, '.state-lock');
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('Canceled while coordinating workers.');
      try {
        fs.mkdirSync(lockDir, { mode: 0o700 });
        const owner = { pid: process.pid, host: os.hostname(), token: randomUUID(), createdAt: Date.now() };
        fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner), { mode: 0o600, flag: 'wx' });
        try {
          return fn();
        } finally {
          fs.rmSync(lockDir, { recursive: true, force: true });
        }
      } catch (error) {
        if (error?.code !== 'EEXIST' && error?.code !== 'ENOENT') throw error;
        this.reclaimStaleMutex(lockDir);
        await sleep(this.pollMs, signal);
      }
    }
  }

  reclaimStaleMutex(lockDir) {
    let before;
    try { before = fs.statSync(lockDir); } catch { return; }
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')); } catch {}
    const age = Date.now() - before.mtimeMs;
    const deadOwner = owner?.host === os.hostname() && !pidAlive(Number(owner.pid));
    const abandoned = !owner && age > 3000;
    if (!deadOwner && !abandoned) return;
    try {
      const after = fs.statSync(lockDir);
      if (after.ino === before.ino && after.mtimeMs === before.mtimeMs) {
        fs.rmSync(lockDir, { recursive: true, force: true });
      }
    } catch {}
  }

  leaseFiles(prefix) {
    return fs.readdirSync(this.root).filter(name => name.startsWith(prefix) && name.endsWith('.json'));
  }

  leaseIsStale(file) {
    try {
      const filePath = path.join(this.root, file);
      const stat = fs.statSync(filePath);
      let record;
      try { record = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {}
      const age = Date.now() - stat.mtimeMs;
      if (!record) return age > this.leaseMs * 2;
      if (record.host === os.hostname()) {
        const owners = [Number(record.pid), ...(Array.isArray(record.childPids) ? record.childPids.map(Number) : [])];
        return !owners.some(pidAlive);
      }
      return age > this.leaseMs * 2;
    } catch {
      return true;
    }
  }

  cleanStaleLeases(prefix = null) {
    const prefixes = prefix ? [prefix] : ['worker-', 'mission-', 'workspace-'];
    for (const item of prefixes) {
      for (const file of this.leaseFiles(item)) {
        if (this.leaseIsStale(file)) {
          try { fs.unlinkSync(path.join(this.root, file)); } catch {}
        }
      }
    }
  }

  readLimit() {
    const file = path.join(this.root, 'global-limit.json');
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Number(record.limit);
    } catch {
      return null;
    }
  }

  setLimitIfSafe() {
    const file = path.join(this.root, 'global-limit.json');
    const current = this.readLimit();
    if (current === null) {
      this.writeJson(file, { limit: this.globalConcurrency, updatedAt: new Date().toISOString() });
      return;
    }
    if (current === this.globalConcurrency) return;
    const activeWorkers = this.leaseFiles('worker-').filter(name => !this.leaseIsStale(name)).length;
    const activeMissions = this.leaseFiles('mission-').filter(name => !this.leaseIsStale(name)).length;
    if (activeWorkers > 0 || activeMissions > 0) {
      throw new Error('Global concurrency is currently ' + current + ' with active missions or workers; wait for their leases to clear before changing it.');
    }
    this.writeJson(file, { limit: this.globalConcurrency, updatedAt: new Date().toISOString() });
  }

  providerLimitFile() {
    return path.join(this.root, 'provider-limits.json');
  }

  readProviderLimits() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.providerLimitFile(), 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid provider limit map');
      return parsed;
    } catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw new Error('Provider concurrency state is unreadable; refusing to start a worker.');
    }
  }

  activeProviderWorkers(providerId) {
    let active = 0;
    for (const file of this.leaseFiles('worker-')) {
      if (this.leaseIsStale(file)) continue;
      let record;
      try { record = JSON.parse(fs.readFileSync(path.join(this.root, file), 'utf8')); } catch {
        throw new Error('An active worker lease is unreadable; refusing to bypass the provider concurrency limit.');
      }
      // Older running CLI processes did not record their provider. Treat them as
      // ambiguous so a rolling upgrade cannot silently exceed a provider cap.
      if (!record.providerId) {
        throw new Error('An active worker uses an older lease format; wait for it to finish before starting provider-limited work.');
      }
      if (record.providerId === providerId) active += 1;
    }
    return active;
  }

  setProviderLimitIfSafe(providerId, providerConcurrency) {
    const digest = createHash('sha256').update(providerId, 'utf8').digest('hex');
    const limits = this.readProviderLimits();
    const current = limits[digest];
    if (current && current.providerId !== providerId) {
      throw new Error('Provider concurrency key collision; refusing to start a worker.');
    }
    if (current && current.limit === providerConcurrency) return;
    const active = this.activeProviderWorkers(providerId);
    if (active > 0) {
      throw new Error('Provider concurrency for ' + providerId + ' is ' + (current?.limit ?? 'unset') + ' with active workers; wait for them to finish before changing it.');
    }
    limits[digest] = { providerId, limit: providerConcurrency, updatedAt: new Date().toISOString() };
    this.writeJson(this.providerLimitFile(), limits);
  }

  writeJson(file, value) {
    const temporary = file + '.tmp-' + process.pid + '-' + randomUUID();
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(value), 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, file);
      try { fs.chmodSync(file, 0o600); } catch {}
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch {}
      }
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  createLeaseFile(name, metadata) {
    const file = path.join(this.root, name + '.json');
    const token = randomUUID();
    const record = {
      token,
      pid: process.pid,
      host: os.hostname(),
      startedAt: new Date().toISOString(),
      kind: metadata.kind,
      missionId: metadata.missionId || null,
      globalConcurrency: metadata.globalConcurrency || null,
      providerId: metadata.providerId || null,
      providerConcurrency: metadata.providerConcurrency || null
    };
    const descriptor = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(record), 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    return this.createHandle(file, token);
  }

  createHandle(file, token) {
    const heartbeat = setInterval(() => {
      try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (record.token !== token) return;
        const now = new Date();
        fs.utimesSync(file, now, now);
      } catch {}
    }, Math.floor(this.leaseMs / 3));
    heartbeat.unref?.();
    let released = false;
    return {
      file,
      trackProcess: pid => {
        if (!Number.isInteger(pid) || pid <= 0) return;
        try {
          const record = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (record.token !== token) return;
          record.childPids = [...new Set([...(record.childPids || []).map(Number), pid])];
          this.writeJson(file, record);
        } catch (error) {
          throw error;
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        await this.withStateLock(() => {
          try {
            const record = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (record.token === token) fs.unlinkSync(file);
          } catch {}
        });
      }
    };
  }

  async acquireWorker(signal, { providerId = null, providerConcurrency = 2 } = {}) {
    if (providerId !== null && (typeof providerId !== 'string' || !providerId.trim() || providerId.length > 240)) {
      throw new Error('Provider id must be a non-empty string of at most 240 characters.');
    }
    if (!Number.isInteger(providerConcurrency) || providerConcurrency < 1 || providerConcurrency > 8) {
      throw new Error('Provider concurrency must be an integer from 1 to 8.');
    }
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('Canceled while waiting for a worker slot.');
      const lease = await this.withStateLock(() => {
        this.cleanStaleLeases();
        this.setLimitIfSafe();
        const active = this.leaseFiles('worker-').filter(name => !this.leaseIsStale(name)).length;
        if (active >= this.globalConcurrency) return null;
        if (providerId) {
          this.setProviderLimitIfSafe(providerId, providerConcurrency);
          if (this.activeProviderWorkers(providerId) >= providerConcurrency) return null;
        }
        return this.createLeaseFile('worker-' + process.pid + '-' + randomUUID(), {
          kind: 'worker',
          globalConcurrency: this.globalConcurrency,
          providerId,
          providerConcurrency: providerId ? providerConcurrency : null
        });
      }, signal);
      if (lease) return lease;
      await sleep(this.pollMs, signal);
    }
  }

  async acquireWorkspaceWrite(workspace, signal) {
    let resolved;
    try { resolved = fs.realpathSync(workspace); } catch { resolved = path.resolve(workspace); }
    const key = createHash('sha256').update(resolved, 'utf8').digest('hex');
    const name = 'workspace-' + key;
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('Canceled while waiting for the shared workspace write lease.');
      const lease = await this.withStateLock(() => {
        this.cleanStaleLeases(name + '.');
        const fileName = name + '.json';
        const file = path.join(this.root, fileName);
        if (fs.existsSync(file) && !this.leaseIsStale(fileName)) return null;
        try { fs.unlinkSync(file); } catch {}
        return this.createLeaseFile(name, { kind: 'workspace-write', workspaceKey: key });
      }, signal);
      if (lease) return lease;
      await sleep(this.pollMs, signal);
    }
  }

  async acquireMission(missionId) {
    const safe = String(missionId).replace(/[^a-f0-9-]/gi, '');
    if (!safe || safe !== missionId) throw new Error('Invalid mission id.');
    return this.withStateLock(() => {
      this.cleanStaleLeases();
      this.setLimitIfSafe();
      const name = 'mission-' + missionId;
      const file = path.join(this.root, name + '.json');
      if (fs.existsSync(file) && !this.leaseIsStale(name + '.json')) {
        throw new Error('Mission ' + missionId + ' is already active in another ChaituCodes process.');
      }
      try { fs.unlinkSync(file); } catch {}
      return this.createLeaseFile(name, { kind: 'mission', missionId });
    });
  }

  async snapshot() {
    return this.withStateLock(() => {
      this.cleanStaleLeases();
      const activeWorkerFiles = this.leaseFiles('worker-').filter(name => !this.leaseIsStale(name));
      const providerCounts = new Map();
      for (const file of activeWorkerFiles) {
        try {
          const record = JSON.parse(fs.readFileSync(path.join(this.root, file), 'utf8'));
          if (typeof record.providerId === 'string' && record.providerId) {
            providerCounts.set(record.providerId, (providerCounts.get(record.providerId) || 0) + 1);
          }
        } catch {}
      }
      let configuredLimits = {};
      try { configuredLimits = this.readProviderLimits(); } catch {}
      const providerSlots = {};
      for (const [providerId, active] of providerCounts) {
        const digest = createHash('sha256').update(providerId, 'utf8').digest('hex');
        const limit = configuredLimits[digest]?.providerId === providerId ? configuredLimits[digest].limit : null;
        providerSlots[providerId] = { active, limit: Number.isInteger(limit) ? limit : null };
      }
      const providerLimits = {};
      for (const [digest, record] of Object.entries(configuredLimits)) {
        if (typeof record?.providerId === 'string' && Number.isInteger(record.limit)) {
          providerLimits[record.providerId] = record.limit;
        }
      }
      return {
        globalConcurrency: this.readLimit() || this.globalConcurrency,
        activeWorkers: activeWorkerFiles.length,
        activeMissions: this.leaseFiles('mission-').filter(name => !this.leaseIsStale(name)).length,
        providerSlots,
        providerLimits
      };
    });
  }
}

module.exports = { LeaseManager };
