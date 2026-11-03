'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  KEYCHAIN_BIN,
  SETUP_PROVIDERS,
  loadProviderEnvironment,
  readProviderCredential,
  runProviderSetupWizard,
  serviceName,
  storeProviderCredential
} = require('../../orchestrator/provider_credentials');

test('Keychain lookup uses provider-scoped item identity and never prints the returned value', () => {
  let call;
  const secret = 'fixture-secret-value';
  const result = readProviderCredential('openrouter', 'OPENROUTER_API_KEY', {
    platform: 'darwin',
    spawnSyncImpl: (command, args, options) => {
      call = { command, args, options };
      return { status: 0, stdout: secret + '\n' };
    }
  });
  assert.equal(result, secret);
  assert.equal(call.command, KEYCHAIN_BIN);
  assert.deepEqual(call.args, ['find-generic-password', '-s', 'com.chaitucodes.gateway.openrouter', '-a', 'OPENROUTER_API_KEY', '-w']);
  assert.equal(JSON.stringify(call.args).includes(secret), false);
  assert.equal(serviceName('groq'), 'com.chaitucodes.gateway.groq');
});

test('Keychain storage asks the native utility to prompt instead of placing credentials in argv', () => {
  let call;
  assert.equal(storeProviderCredential('groq', 'GROQ_API_KEY', {
    platform: 'darwin',
    spawnSyncImpl: (command, args, options) => {
      call = { command, args, options };
      return { status: 0 };
    }
  }), true);
  assert.equal(call.command, KEYCHAIN_BIN);
  assert.deepEqual(call.args, ['add-generic-password', '-U', '-s', 'com.chaitucodes.gateway.groq', '-a', 'GROQ_API_KEY', '-w']);
  assert.equal(call.args.at(-1), '-w');
  assert.equal(call.options.stdio, 'inherit');
  assert.throws(() => storeProviderCredential('groq', 'GROQ_API_KEY', { platform: 'linux' }), /requires macOS Keychain/);
});

test('runtime environment loads Keychain credentials only when no environment alias is present', () => {
  const calls = [];
  const runtime = loadProviderEnvironment({ PATH: '/bin', GROQ_API_KEY: 'from-env' }, {
    platform: 'darwin',
    spawnSyncImpl: (_command, args) => {
      calls.push(args);
      return args.includes('OPENROUTER_API_KEY') ? { status: 0, stdout: 'from-keychain\n' } : { status: 1, stdout: '' };
    }
  });
  assert.equal(runtime.OPENROUTER_API_KEY, 'from-keychain');
  assert.equal(runtime.GROQ_API_KEY, 'from-env');
  assert.equal(calls.some(args => args.includes('GROQ_API_KEY')), false);
  const nonMacCalls = [];
  const nonMac = loadProviderEnvironment({ PATH: '/bin' }, {
    platform: 'linux', spawnSyncImpl: (...args) => { nonMacCalls.push(args); return { status: 0, stdout: 'never' }; }
  });
  assert.deepEqual(nonMac, { PATH: '/bin' });
  assert.equal(nonMacCalls.length, 0);
});

test('setup wizard detects agents, offers supported gateways, and lets users skip providers without inference', async () => {
  const output = { isTTY: true, text: '', write(value) { this.text += String(value); } };
  const prompts = ['openrouter,cloudflare', 'y', 'n', 'y'];
  const saved = [];
  const result = await runProviderSetupWizard({
    env: { HOME: '/tmp', PATH: '/bin' }, platform: 'darwin',
    stdin: { isTTY: true }, stdout: output,
    prompt: async () => prompts.shift(),
    providerProbe: async () => [
      { id: 'codex', label: 'Codex CLI', status: 'ready', mode: 'headless', orchestratable: true, authStatus: 'authenticated' },
      { id: 'opencode', label: 'OpenCode', status: 'installed-unverified', mode: 'headless', authStatus: 'unknown' },
      { id: 'agy', label: 'Antigravity CLI', status: 'installed-unverified', mode: 'headless', authStatus: 'unknown' },
      { id: 'ollama', label: 'Ollama Local', status: 'ready', mode: 'local-api', models: ['gemma4:latest'] }
    ],
    readCredential: () => null,
    storeCredential: (providerId, envKey) => { saved.push({ providerId, envKey }); }
  });
  assert.deepEqual(saved, [
    { providerId: 'openrouter', envKey: 'OPENROUTER_API_KEY' },
    { providerId: 'cloudflare', envKey: 'CLOUDFLARE_ACCOUNT_ID' }
  ]);
  assert.deepEqual(result.configured, ['openrouter']);
  assert.deepEqual(result.skipped, ['cloudflare']);
  assert.match(output.text, /Codex CLI · installed=installed · auth=authenticated · inference=untested · task=worker adapter available; task unverified/);
  assert.match(output.text, /opencode auth login/);
  assert.match(output.text, /agy models/);
  assert.match(output.text, /catalog presence is not an inference or task-capability check/);
  assert.match(output.text, /no model inference calls/i);
  assert.ok(SETUP_PROVIDERS.some(provider => provider.id === 'groq'));
  assert.ok(SETUP_PROVIDERS.some(provider => provider.id === 'gemini'));
  assert.equal(output.text.includes('fixture-secret-value'), false);
});

test('setup wizard fails closed outside interactive macOS terminal sessions', async () => {
  await assert.rejects(runProviderSetupWizard({ stdin: { isTTY: false }, stdout: { isTTY: false } }), /interactive/);
  await assert.rejects(runProviderSetupWizard({ platform: 'linux', stdin: { isTTY: true }, stdout: { isTTY: true } }), /requires macOS Keychain/);
});
