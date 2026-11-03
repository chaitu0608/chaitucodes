'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PROVIDERS, probeCli, selectProvider } = require('../../orchestrator/provider_registry');

function fakeExecutable(t, command) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-provider-auth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const executable = path.join(dir, command);
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(executable, 0o755);
  return { dir, env: { PATH: dir }, executable };
}

function probe(t, id, replies) {
  const definition = PROVIDERS.find(provider => provider.id === id);
  const fixture = fakeExecutable(t, definition.command);
  const calls = [];
  const result = probeCli(definition, fixture.env, (_command, args) => {
    calls.push(args);
    return replies(args);
  });
  return { result, calls };
}

test('Codex routes only after its supported login status reports an account login', t => {
  const { result, calls } = probe(t, 'codex', args => args[0] === '--version'
    ? { status: 0, stdout: 'codex-cli 1.0' }
    : { status: 0, stdout: 'Logged in using ChatGPT\naccount chaitu0608@gmail.com' });
  assert.equal(result.status, 'ready');
  assert.equal(result.authStatus, 'authenticated');
  assert.equal(result.credentialKind, 'account');
  assert.equal(calls.some(args => args.join(' ') === 'login status'), true);
  assert.equal(JSON.stringify(result).includes('chaitu0608@gmail.com'), false);
});

test('Codex API-key login is conservatively marked as potentially metered', t => {
  const { result } = probe(t, 'codex', args => args[0] === '--version'
    ? { status: 0, stdout: 'codex-cli 1.0' }
    : { status: 0, stdout: 'Logged in using API key' });
  assert.equal(result.status, 'ready');
  assert.equal(result.costClass, 'paid-api');
  assert.equal(result.hosted, true);
  assert.equal(selectProvider({ capability: 'code' }, [result], { budgetMode: 'no-new-api-billing' }).provider, null);
});

test('OpenCode auth list marks a configured provider without retaining credential output', t => {
  const { result, calls } = probe(t, 'opencode', args => args[0] === '--version'
    ? { status: 0, stdout: 'opencode 2.0' }
    : { status: 0, stdout: JSON.stringify([{ provider: 'openai', type: 'oauth' }]) });
  assert.equal(result.status, 'ready');
  assert.equal(result.authStatus, 'authenticated');
  assert.equal(calls.some(args => args[0] === 'auth' && args[1] === 'list'), true);
  assert.equal(JSON.stringify(result).includes('oauth'), false);
});

test('unauthenticated and unverifiable CLIs stay installed but cannot be routed', t => {
  const noCodexAuth = probe(t, 'codex', args => args[0] === '--version'
    ? { status: 0, stdout: 'codex-cli 1.0' }
    : { status: 1, stdout: 'Not logged in' }).result;
  const unknownOpenCodeAuth = probe(t, 'opencode', args => args[0] === '--version'
    ? { status: 0, stdout: 'opencode 2.0' }
    : { status: 1, stderr: 'auth probe unavailable' }).result;
  const unknownAntigravityAuth = probe(t, 'agy', args => ({ status: 0, stdout: 'agy 1.4' })).result;

  for (const provider of [noCodexAuth, unknownOpenCodeAuth, unknownAntigravityAuth]) {
    assert.equal(provider.status, 'installed-unverified');
    assert.equal(selectProvider({ capability: 'code' }, [provider]).provider, null);
  }
  assert.equal(noCodexAuth.authStatus, 'unauthenticated');
  assert.equal(unknownOpenCodeAuth.authStatus, 'unknown');
  assert.equal(unknownAntigravityAuth.authStatus, 'unknown');
});

test('provider discovery does not pass gateway credentials into coding-agent subprocesses', t => {
  const definition = PROVIDERS.find(provider => provider.id === 'codex');
  const fixture = fakeExecutable(t, definition.command);
  let observedEnv;
  probeCli(definition, {
    ...fixture.env,
    OPENROUTER_API_KEY: 'gateway-secret',
    CLOUDFLARE_ACCOUNT_ID: 'account-secret',
    OPENAI_API_KEY: 'codex-auth-secret'
  }, (_command, args, options) => {
    observedEnv = options.env;
    return args[0] === '--version'
      ? { status: 0, stdout: 'codex-cli 1.0' }
      : { status: 0, stdout: 'Logged in with account' };
  });
  assert.equal(observedEnv.OPENROUTER_API_KEY, undefined);
  assert.equal(observedEnv.CLOUDFLARE_ACCOUNT_ID, undefined);
  assert.equal(observedEnv.OPENAI_API_KEY, 'codex-auth-secret');
});
