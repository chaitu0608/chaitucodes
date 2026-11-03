'use strict';

const { EventEmitter } = require('node:events');

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELED', 'INTERRUPTED']);

function validateGraph(tasks) {
  const byId = new Map();
  for (const task of tasks) {
    if (!task || typeof task.id !== 'string' || !task.id.trim()) {
      throw new Error('Every task needs a non-empty id.');
    }
    if (byId.has(task.id)) throw new Error('Duplicate task id: ' + task.id);
    byId.set(task.id, task);
  }

  for (const task of tasks) {
    for (const dependency of task.dependencies || []) {
      if (!byId.has(dependency)) {
        throw new Error('Task ' + task.id + ' depends on missing task ' + dependency);
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error('Dependency cycle includes task ' + id);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependencies || []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
}

class DAGScheduler extends EventEmitter {
  constructor({ concurrency = 3, providerConcurrency = 8, providerKeyForAgent = null, maxConcurrentWrites = 1, defaultTimeoutMs = 10 * 60 * 1000, allowConcurrentWrites = false } = {}) {
    super();
    this.concurrency = Math.max(1, Math.floor(concurrency));
    if (!Number.isInteger(providerConcurrency) || providerConcurrency < 1 || providerConcurrency > 8) {
      throw new Error('Provider concurrency must be an integer from 1 to 8.');
    }
    this.providerConcurrency = providerConcurrency;
    this.providerKeyForAgent = typeof providerKeyForAgent === 'function' ? providerKeyForAgent : null;
    this.maxConcurrentWrites = Math.max(1, Math.floor(maxConcurrentWrites));
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.allowConcurrentWrites = allowConcurrentWrites === true;
    this.tasks = new Map();
    this.worker = null;
    this.active = new Map();
    this.paused = false;
    this.started = false;
    this.settled = false;
    this.holdOpen = false;
    this.idle = false;
    this._resolve = null;
    this.promise = null;
  }

  start(tasks, worker, { paused = false, holdOpen = false, initialStates = null } = {}) {
    if (this.started) throw new Error('This scheduler has already started.');
    if (!Array.isArray(tasks) || typeof worker !== 'function') {
      throw new TypeError('start requires a task array and worker function.');
    }
    validateGraph(tasks);
    this.started = true;
    this.worker = worker;
    this.paused = Boolean(paused);
    this.holdOpen = Boolean(holdOpen);
    for (const original of tasks) {
      const saved = initialStates instanceof Map ? initialStates.get(original.id) : initialStates?.[original.id];
      const savedStatus = saved?.status || 'QUEUED';
      const validStatuses = new Set(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELED', 'INTERRUPTED']);
      const status = !validStatuses.has(savedStatus) ? 'QUEUED' : savedStatus === 'RUNNING' ? 'INTERRUPTED' : savedStatus;
      this.tasks.set(original.id, {
        ...original,
        dependencies: [...(original.dependencies || [])],
        status,
        detail: saved?.detail || '',
        output: '',
        attempts: Array.isArray(saved?.attempts) ? [...saved.attempts] : [...(original.attempts || [])],
        result: saved?.result || original.result,
        startedAt: saved?.startedAt || null,
        finishedAt: saved?.finishedAt || null,
        error: saved?.error || null
      });
    }
    this.promise = new Promise(resolve => { this._resolve = resolve; });
    this._schedule();
    return this.promise;
  }

  getSnapshot() {
    return [...this.tasks.values()].map(task => ({ ...task, dependencies: [...task.dependencies] }));
  }

  pause() {
    if (!this.started || this.settled) return;
    this.paused = true;
    this.emit('run', { state: 'PAUSED' });
  }

  resume() {
    if (!this.started || this.settled) return;
    this.paused = false;
    this.emit('run', { state: 'RUNNING' });
    this._schedule();
  }

  cancelAll() {
    let canceled = false;
    this.paused = true;
    for (const task of this.tasks.values()) {
      if (TERMINAL.has(task.status)) continue;
      canceled = true;
      if (task.status === 'RUNNING') {
        this.active.get(task.id)?.controller.abort(new Error('Canceled by user'));
        continue;
      }
      task.status = 'CANCELED';
      task.finishedAt = new Date().toISOString();
      task.detail = 'Canceled before start';
      this._changed(task);
    }
    this.paused = false;
    this.emit('run', { state: 'CANCELING' });
    this._schedule();
    return canceled;
  }

  complete() {
    this.holdOpen = false;
    this._schedule();
  }

  cancel(taskId) {
    const task = this.tasks.get(taskId);
    if (!task || TERMINAL.has(task.status)) return false;
    if (task.status === 'QUEUED') {
      task.status = 'CANCELED';
      task.finishedAt = new Date().toISOString();
      task.detail = 'Canceled before start';
      this._changed(task);
      this._schedule();
      return true;
    }
    const active = this.active.get(taskId);
    if (!active) return false;
    active.controller.abort(new Error('Canceled by user'));
    this.emit('cancel-requested', { task: { ...task } });
    return true;
  }

  reassign(taskId, providerId) {
    if (this.settled) throw new Error('This run has finished. Start a new run to reassign a task.');
    const task = this.tasks.get(taskId);
    if (!task) throw new Error('Unknown task: ' + taskId);
    if (task.status === 'RUNNING') {
      throw new Error('Cancel the running worker and wait for it to stop before reassigning.');
    }
    if (!['QUEUED', 'CANCELED', 'FAILED', 'BLOCKED', 'INTERRUPTED'].includes(task.status)) {
      throw new Error('Only queued or stopped tasks can be reassigned.');
    }
    if (!providerId || typeof providerId !== 'string') throw new TypeError('providerId is required.');
    task.agent = providerId;
    task.status = 'QUEUED';
    task.detail = 'Reassigned to ' + providerId;
    task.error = null;
    task.startedAt = null;
    task.finishedAt = null;
    this._changed(task);
    this._resetBlockedDependents(taskId);
    this.idle = false;
    this._schedule();
  }

  addTask(task) {
    if (!this.started || this.settled) throw new Error('Tasks can only be added during an active run.');
    if (!task || !task.id || this.tasks.has(task.id)) throw new Error('Task id must be unique.');
    const next = {
      ...task,
      dependencies: [...(task.dependencies || [])],
      status: 'QUEUED',
      detail: '',
      output: '',
      startedAt: null,
      finishedAt: null,
      error: null
    };
    const all = [...this.tasks.values(), next];
    validateGraph(all);
    this.tasks.set(next.id, next);
    this.idle = false;
    this._changed(next);
    this._schedule();
  }

  updateTask(taskId, changes) {
    if (this.settled) throw new Error('This run has finished. Start a new run to edit a task.');
    const task = this.tasks.get(taskId);
    if (!task) throw new Error('Unknown task: ' + taskId);
    if (task.status !== 'QUEUED' || !this.paused) {
      throw new Error('Pause the run and select a queued task before editing it.');
    }
    const allowed = ['title', 'prompt', 'agent', 'capability'];
    for (const key of Object.keys(changes || {})) {
      if (!allowed.includes(key)) throw new Error('Task field cannot be edited: ' + key);
      if (typeof changes[key] !== 'string' || !changes[key].trim()) {
        throw new Error(key + ' must be a non-empty string.');
      }
      task[key] = changes[key].trim();
    }
    this._changed(task);
    return { ...task, dependencies: [...task.dependencies] };
  }

  _resetBlockedDependents(taskId) {
    const visited = new Set([taskId]);
    const queue = [taskId];
    while (queue.length) {
      const dependencyId = queue.shift();
      for (const task of this.tasks.values()) {
        if (visited.has(task.id) || task.status !== 'BLOCKED' || !task.dependencies.includes(dependencyId)) continue;
        visited.add(task.id);
        task.status = 'QUEUED';
        task.detail = 'Ready to retry after dependency reassignment';
        task.error = null;
        task.startedAt = null;
        task.finishedAt = null;
        this._changed(task);
        queue.push(task.id);
      }
    }
  }

  _schedule() {
    if (!this.started || this.settled) return;
    this._blockFailedDependents();
    if (!this.paused) {
      const activeTasks = [...this.active.keys()]
        .map(id => this.tasks.get(id))
        .filter(Boolean);
      let activeWrites = activeTasks.filter(activeTask => activeTask.readOnly !== true).length;
      const activeByProvider = new Map();
      for (const activeTask of activeTasks) {
        const providerKey = this._providerKey(activeTask);
        activeByProvider.set(providerKey, (activeByProvider.get(providerKey) || 0) + 1);
      }
      const ready = [...this.tasks.values()].filter(task => task.status === 'QUEUED' &&
        task.dependencies.map(id => this.tasks.get(id)).every(dependency => dependency.status === 'SUCCEEDED'));
      ready.sort((a, b) => Number(b.readOnly === true) - Number(a.readOnly === true));
      for (const task of ready) {
        if (this.active.size >= this.concurrency) break;
        const providerKey = this._providerKey(task);
        if ((activeByProvider.get(providerKey) || 0) >= this.providerConcurrency) continue;
        if (task.readOnly === true && activeWrites > 0 && !this.allowConcurrentWrites) continue;
        if (task.readOnly !== true && (activeWrites >= this.maxConcurrentWrites || (!this.allowConcurrentWrites && this.active.size > 0))) continue;
        this._launch(task);
        activeByProvider.set(providerKey, (activeByProvider.get(providerKey) || 0) + 1);
        if (task.readOnly !== true) activeWrites += 1;
      }
    }
    this._finishIfSettled();
  }

  _providerKey(task) {
    const agent = task?.agent || 'unassigned';
    try {
      const resolved = this.providerKeyForAgent?.(agent, task);
      return typeof resolved === 'string' && resolved ? resolved : agent;
    } catch {
      return agent;
    }
  }

  _blockFailedDependents() {
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of this.tasks.values()) {
        if (task.status !== 'QUEUED') continue;
        const failed = task.dependencies
          .map(id => this.tasks.get(id))
          .find(dependency => ['FAILED', 'BLOCKED', 'CANCELED', 'INTERRUPTED'].includes(dependency.status));
        if (!failed) continue;
        task.status = 'BLOCKED';
        task.detail = 'Blocked because dependency ' + failed.id + ' did not succeed';
        task.finishedAt = new Date().toISOString();
        changed = true;
        this._changed(task);
      }
    }
  }

  _launch(task) {
    task.status = 'RUNNING';
    task.startedAt = new Date().toISOString();
    task.attempts = [...(task.attempts || []), { provider: task.agent || null, startedAt: task.startedAt, status: 'RUNNING' }];
    task.detail = 'Starting ' + (task.agent || 'unassigned');
    this._changed(task);

    const controller = new AbortController();
    const timeoutMs = Number.isFinite(task.timeoutMs) ? task.timeoutMs : this.defaultTimeoutMs;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        const error = new Error('Task timed out after ' + timeoutMs + 'ms');
        error.code = 'TASK_TIMEOUT';
        controller.abort(error);
      }, timeoutMs)
      : null;
    this.active.set(task.id, { controller, timer });

    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) throw controller.signal.reason || new Error('Canceled before worker launch');
        return this.worker({ ...task }, {
          signal: controller.signal,
          emit: (type, payload = {}) => this.emit(type, { taskId: task.id, ...payload })
        });
      })
      .then(result => {
        if (controller.signal.aborted && controller.signal.reason?.code === 'TASK_TIMEOUT') {
          task.status = 'FAILED';
          task.error = controller.signal.reason.message;
          task.detail = task.error;
        } else if (controller.signal.aborted) {
          task.status = 'CANCELED';
          task.detail = controller.signal.reason?.message || 'Canceled';
        } else if (result && result.success === true) {
          task.status = 'SUCCEEDED';
          task.detail = result.message || 'Completed';
          task.result = result;
        } else {
          task.status = 'FAILED';
          task.error = result?.error || 'Worker did not report success.';
          task.detail = task.error;
        }
      })
      .catch(error => {
        if (controller.signal.aborted && controller.signal.reason?.code === 'TASK_TIMEOUT') {
          task.status = 'FAILED';
          task.error = controller.signal.reason.message;
          task.detail = task.error;
        } else if (controller.signal.aborted || error?.name === 'AbortError') {
          task.status = 'CANCELED';
          task.detail = controller.signal.reason?.message || 'Canceled';
        } else {
          task.status = 'FAILED';
          task.error = error?.message || String(error);
          task.detail = task.error;
        }
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
        this.active.delete(task.id);
        task.finishedAt = new Date().toISOString();
        const latestAttempt = task.attempts?.[task.attempts.length - 1];
        if (latestAttempt) {
          latestAttempt.finishedAt = task.finishedAt;
          latestAttempt.status = task.status;
          if (task.error) latestAttempt.errorCode = task.error.code || 'worker-failed';
        }
        this._changed(task);
        this._schedule();
      });
  }

  _changed(task) {
    this.emit('task', { ...task, dependencies: [...task.dependencies] });
  }

  _finishIfSettled() {
    if (this.settled || this.paused || this.active.size > 0) return;
    if ([...this.tasks.values()].some(task => !TERMINAL.has(task.status))) return;
    if (this.holdOpen) {
      if (!this.idle) {
        this.idle = true;
        this.emit('run', { state: 'IDLE', tasks: this.getSnapshot() });
      }
      return;
    }
    this.settled = true;
    const snapshot = this.getSnapshot();
    this.emit('run', { state: 'FINISHED', tasks: snapshot });
    this._resolve(snapshot);
  }
}

module.exports = { DAGScheduler, validateGraph };
