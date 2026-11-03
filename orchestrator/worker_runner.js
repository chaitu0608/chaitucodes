'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { runApiWorker } = require('./api_worker');
const { withoutGatewayCredentials } = require('./gateway_env');

function providerEnvironment(env = process.env) {
  const childEnv = withoutGatewayCredentials(env);
  // Hosted gateway credentials belong to the engine's API adapter. Do not
  // expose them to an unrelated CLI worker process.
  const home = childEnv.HOME || '';
  const extras = [path.join(home, '.local', 'bin'), '/opt/homebrew/bin'];
  return { ...childEnv, PATH: [...extras, childEnv.PATH || ''].filter(Boolean).join(path.delimiter) };
}

function commandFor(provider, task, workspaceDir) {
  if (!provider || !provider.executable) throw new Error('Provider has no verified executable.');
  if (provider.id === 'codex') {
    const args = ['exec', '--json'];
    const readOnly = task.readOnly === true || task.mode === 'plan';
    args.push('--sandbox', readOnly ? 'read-only' : 'workspace-write');
    args.push('-C', workspaceDir, task.prompt);
    return { command: provider.executable, args, readOnly };
  }
  if (provider.id === 'opencode') {
    const args = ['run', '--format', 'json'];
    const readOnly = task.readOnly === true || task.mode === 'plan';
    if (readOnly) args.push('--agent', 'plan');
    // OpenCode v2 scopes a run to the process working directory. `--dir` is
    // not a supported `run` flag; spawn() already sets cwd to this workspace.
    args.push(task.prompt);
    return { command: provider.executable, args, readOnly };
  }
  if (provider.id === 'agy') {
    const mode = task.readOnly === true || task.mode === 'plan' ? 'plan' : 'accept-edits';
    return {
      command: provider.executable,
      args: ['--print', '--output-format', 'stream-json', '--mode', mode, '--sandbox', '--prompt', task.prompt],
      readOnly: mode === 'plan'
    };
  }
  throw new Error('No task adapter is verified for provider ' + provider.id + '.');
}

function runWorker(task, provider, workspaceDir, { signal, emit, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 10 * 60 * 1000, onChildProcess } = {}) {
  if (provider?.kind === 'api-model') {
    return runApiWorker(task, provider, workspaceDir, { signal, emit, env, fetchImpl, timeoutMs });
  }
  const spec = commandFor(provider, task, workspaceDir);
  const child = spawn(spec.command, spec.args, {
    cwd: workspaceDir,
    env: providerEnvironment(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let output = '';
  let stderr = '';
  let structuredBuffer = '';
  let structuredStatus = null;
  let structuredError = null;
  let structuredResponse = null;
  let structuredUsage = null;
  let structuredModel = provider.model || null;
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  let aborted = false;
  let killTimer = null;
  const maxCapture = 48 * 1024;

  function append(target, text) {
    const next = (target + text).slice(-maxCapture);
    return next;
  }
  function emitReadable(channel, text) {
    if (text) emit?.('output', { channel, text, agent: provider.id });
  }
  function eventText(line) {
    const raw = line.trim();
    if (!raw) return '';
    let event;
    try { event = JSON.parse(raw); } catch { return raw; }
    const type = String(event.type || event.event || 'agent event');
    const result = event.result && typeof event.result === 'object' ? event.result : null;
    const status = String(result?.status || event.status || '').toUpperCase();
    if (['SUCCESS', 'ERROR', 'FAILED', 'CANCELED', 'CANCELLED', 'INTERRUPTED', 'INVALID', 'WAITING', 'RUNNING'].includes(status)) {
      structuredStatus = status;
    }
    if (typeof result?.response === 'string' && result.response.trim()) structuredResponse = result.response.trim();
    if (typeof event.response === 'string' && event.response.trim()) structuredResponse = event.response.trim();
    const statusError = result?.error || event.error;
    if (typeof statusError === 'string' && statusError.trim()) structuredError = statusError.trim();
    else if (statusError && typeof statusError.message === 'string') structuredError = statusError.message;
    if (result?.usage && typeof result.usage === 'object') structuredUsage = result.usage;
    else if (event.usage && typeof event.usage === 'object') structuredUsage = event.usage;
    if (typeof result?.model === 'string') structuredModel = result.model;
    else if (typeof event.model === 'string') structuredModel = event.model;
    const textParts = [];
    const collect = value => {
      if (typeof value === 'string') textParts.push(value);
      else if (Array.isArray(value)) for (const part of value) collect(part);
      else if (value && typeof value === 'object') {
        if (typeof value.text === 'string') textParts.push(value.text);
        else if (typeof value.content === 'string' || Array.isArray(value.content)) collect(value.content);
      }
    };
    collect(event.text);
    collect(event.delta);
    collect(event.part);
    collect(event.step_update?.text_delta);
    collect(event.item?.text);
    collect(event.message?.content);
    collect(event.item?.content);
    if (result?.response) collect(result.response);
    if (typeof event.response === 'string') collect(event.response);
    if (typeof statusError === 'string') textParts.push(statusError);
    else if (statusError?.message) textParts.push(statusError.message);
    if (textParts.length) return textParts.join(' ');
    const itemType = event.item?.type;
    const toolName = event.item?.name || event.tool?.name;
    if (itemType === 'command_execution' || toolName) return `${type}${toolName ? ' · ' + toolName : ''}`;
    return type;
  }
  function flushStructuredLines(final = false) {
    let newline;
    while ((newline = structuredBuffer.indexOf('\n')) >= 0) {
      const line = structuredBuffer.slice(0, newline);
      structuredBuffer = structuredBuffer.slice(newline + 1);
      emitReadable('stdout', eventText(line));
    }
    if (final && structuredBuffer.trim()) {
      emitReadable('stdout', eventText(structuredBuffer));
      structuredBuffer = '';
    }
    if (structuredBuffer.length > maxCapture) structuredBuffer = structuredBuffer.slice(-maxCapture);
  }
  function stream(channel, chunk) {
    const text = decoders[channel].write(chunk);
    if (channel === 'stdout') {
      output = append(output, text);
      if (['codex', 'opencode', 'agy'].includes(provider.id)) {
        structuredBuffer += text;
        flushStructuredLines();
      } else emitReadable(channel, text);
    } else {
      stderr = append(stderr, text);
      emitReadable(channel, text);
    }
  }

  child.stdout.on('data', chunk => stream('stdout', chunk));
  child.stderr.on('data', chunk => stream('stderr', chunk));

  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ ...result, output: result.output === undefined ? output.trim() : result.output, stderr: stderr.trim(), provider: provider.id });
    };
    const stopChild = () => {
      if (aborted || child.exitCode !== null || child.signalCode !== null) return;
      aborted = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1500);
      killTimer.unref?.();
    };
    const onAbort = () => stopChild();
    const timer = timeoutMs > 0 ? setTimeout(stopChild, timeoutMs) : null;
    timer?.unref?.();

    child.once('error', error => finish({ success: false, error: error.message }));
    child.once('close', (code, closeSignal) => {
      const outputTail = decoders.stdout.end();
      const errorTail = decoders.stderr.end();
      if (outputTail) {
        output = append(output, outputTail);
        if (['codex', 'opencode', 'agy'].includes(provider.id)) {
          structuredBuffer += outputTail;
          flushStructuredLines(true);
        } else emitReadable('stdout', outputTail);
      }
      if (errorTail) {
        stderr = append(stderr, errorTail);
        emitReadable('stderr', errorTail);
      }
      if (['codex', 'opencode', 'agy'].includes(provider.id)) flushStructuredLines(true);
      if (signal?.aborted) {
        finish({ success: false, error: signal.reason?.message || 'Canceled', canceled: true });
      } else if (aborted) {
        finish({ success: false, error: 'Worker process exceeded its timeout.' });
      } else if (structuredStatus && structuredStatus !== 'SUCCESS') {
        finish({
          success: false,
          error: structuredError || `Worker reported terminal status ${structuredStatus}.`,
          status: structuredStatus,
          model: structuredModel,
          usage: structuredUsage
        });
      } else if (provider.id === 'agy' && structuredStatus !== 'SUCCESS') {
        finish({ success: false, error: 'Antigravity ended without a terminal SUCCESS result event.', status: structuredStatus || 'UNKNOWN' });
      } else if (code === 0 && (!spec.readOnly || (structuredResponse || output).trim())) {
        finish({
          success: true,
          message: 'Completed with exit code 0' + (structuredStatus ? ` · ${structuredStatus}` : ''),
          output: structuredResponse || output.trim(),
          status: structuredStatus || 'SUCCESS',
          model: structuredModel,
          usage: structuredUsage
        });
      } else if (code === 0) {
        finish({ success: false, error: 'Read-only worker returned no output.' });
      } else {
        const detail = stderr.trim() || output.trim() || (closeSignal ? 'Process ended by ' + closeSignal : 'Exit code ' + code);
        finish({ success: false, error: detail.slice(-4000) });
      }
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    if (child.pid && typeof onChildProcess === 'function') {
      try {
        onChildProcess(child.pid);
      } catch (error) {
        stopChild();
        finish({ success: false, error: 'Could not register worker process with the shared lease: ' + error.message });
      }
    }
  });
}

module.exports = { commandFor, providerEnvironment, runWorker };
