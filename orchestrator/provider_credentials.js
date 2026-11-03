'use strict';

const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawnSync } = require('node:child_process');
const { GATEWAYS } = require('./model_catalog');
const { probeProviders } = require('./provider_registry');
const { GATEWAY_ENV_NAMES } = require('./gateway_env');

const KEYCHAIN_BIN = '/usr/bin/security';
const KEYCHAIN_SERVICE_PREFIX = 'com.chaitucodes.gateway';

const PROVIDER_FIELDS = Object.freeze({
  openrouter: [{ envKey: 'OPENROUTER_API_KEY', label: 'API key' }],
  kilo: [{ envKey: 'KILO_API_KEY', label: 'optional API key', optional: true }],
  groq: [{ envKey: 'GROQ_API_KEY', label: 'API key' }],
  gemini: [{ envKey: 'GEMINI_API_KEY', label: 'API key', aliases: ['GOOGLE_API_KEY'] }],
  cloudflare: [
    { envKey: 'CLOUDFLARE_API_TOKEN', label: 'API token' },
    { envKey: 'CLOUDFLARE_ACCOUNT_ID', label: 'account ID' }
  ],
  huggingface: [{ envKey: 'HF_TOKEN', label: 'access token', aliases: ['HUGGINGFACEHUB_API_TOKEN'] }],
  mistral: [{ envKey: 'MISTRAL_API_KEY', label: 'API key' }],
  nvidia: [{ envKey: 'NVIDIA_API_KEY', label: 'API key', aliases: ['NVIDIA_NIM_API_KEY'] }]
});

const SETUP_PROVIDERS = Object.freeze(GATEWAYS
  .filter(gateway => Object.hasOwn(PROVIDER_FIELDS, gateway.id))
  .map(gateway => ({
    id: gateway.id,
    label: gateway.label,
    privacy: gateway.privacy,
    costClass: gateway.costClass || 'unknown',
    freeRoute: gateway.freeRoute || null,
    fields: PROVIDER_FIELDS[gateway.id]
  })));

function serviceName(providerId) {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(String(providerId || ''))) throw new Error('Unknown provider ID.');
  return KEYCHAIN_SERVICE_PREFIX + '.' + providerId;
}

function runKeychain(args, {
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  stdio = ['ignore', 'pipe', 'ignore'],
  timeout = 4000
} = {}) {
  if (platform !== 'darwin' && args[0] !== 'test') return null;
  try {
    return spawnSyncImpl(KEYCHAIN_BIN, args, { encoding: 'utf8', timeout, stdio, windowsHide: true });
  } catch {
    return null;
  }
}

function readProviderCredential(providerId, envKey, options = {}) {
  if (options.platform && options.platform !== 'darwin') return null;
  const result = runKeychain([
    'find-generic-password', '-s', serviceName(providerId), '-a', envKey, '-w'
  ], options);
  if (!result || result.error || result.status !== 0 || typeof result.stdout !== 'string') return null;
  const secret = result.stdout.replace(/[\r\n]+$/, '');
  return secret ? secret : null;
}

function storeProviderCredential(providerId, envKey, {
  platform = process.platform,
  spawnSyncImpl = spawnSync
} = {}) {
  if (platform !== 'darwin') throw new Error('Secure provider setup currently requires macOS Keychain.');
  if (!/^[A-Z][A-Z0-9_]{1,80}$/.test(String(envKey || ''))) throw new Error('Invalid provider credential field.');
  // macOS security prompts for the value because -w is last and has no argument.
  // Never add the credential to argv, a file, or captured output.
  const result = runKeychain([
    'add-generic-password', '-U', '-s', serviceName(providerId), '-a', envKey, '-w'
  ], { platform, spawnSyncImpl, stdio: 'inherit', timeout: 120000 });
  if (!result || result.error || result.status !== 0) {
    throw new Error('macOS Keychain did not confirm storage for ' + providerId + '. The credential was not accepted as configured.');
  }
  return true;
}

function loadProviderEnvironment(env = process.env, {
  platform = process.platform,
  spawnSyncImpl = spawnSync
} = {}) {
  const result = { ...env };
  if (platform !== 'darwin') return result;
  for (const provider of SETUP_PROVIDERS) {
    for (const field of provider.fields) {
      const aliases = [field.envKey, ...(field.aliases || [])];
      if (aliases.some(name => Boolean(result[name]))) continue;
      const secret = readProviderCredential(provider.id, field.envKey, { platform, spawnSyncImpl });
      if (secret) result[field.envKey] = secret;
    }
  }
  return result;
}

function promptLine(prompt, { stdin = process.stdin, stdout = process.stdout } = {}) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  return new Promise(resolve => rl.question(prompt, answer => {
    rl.close();
    resolve(String(answer || '').trim());
  }));
}

async function runProviderSetupWizard({
  env = process.env,
  platform = process.platform,
  stdin = process.stdin,
  stdout = process.stdout,
  prompt = promptLine,
  spawnSyncImpl = spawnSync,
  providerProbe = probeProviders,
  readCredential = readProviderCredential,
  storeCredential = storeProviderCredential
} = {}) {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Provider setup is interactive. Run `chaitucodes setup` directly in Terminal.');
  if (platform !== 'darwin') throw new Error('This setup wizard requires macOS Keychain. Use provider environment variables on this platform; no plaintext credential file is created.');

  stdout.write('\nCHAITUCODES · LOCAL PROVIDER SETUP\n');
  stdout.write('Setup checks installations and saves credentials only. It makes no model inference calls.\n');
  stdout.write('Credentials are entered in the macOS Keychain prompt and are never shown or written into project files.\n\n');

  let detected = [];
  try {
    detected = await providerProbe({ env, home: env.HOME || os.homedir() });
  } catch {
    stdout.write('Installed-agent detection was unavailable; gateway setup can continue.\n');
  }
  stdout.write('Installed agents, local services, and configured adapters (credentials are never shown):\n');
  for (const provider of detected) {
    const installed = provider.mode === 'api' ? 'gateway adapter available'
      : provider.mode === 'local-api' ? (provider.status === 'installed-offline' ? 'installed, service offline' : 'local adapter available')
        : provider.configured === false || provider.status === 'offline' ? 'not ready/installed status: ' + (provider.status || 'unknown')
          : 'installed';
    const authentication = provider.authStatus || (provider.mode === 'local-api' ? 'not required' : provider.configured ? 'configured, unverified' : 'not configured');
    const inference = provider.inferenceState || 'untested';
    const taskCapability = provider.taskVerified === true ? 'task-verified'
      : provider.orchestratable ? 'worker adapter available; task unverified'
        : provider.mode === 'local-api' ? 'model capability check required'
          : 'not a task worker';
    const models = Array.isArray(provider.models) && provider.models.length ? ' · ' + provider.models.length + ' local model(s)' : '';
    stdout.write('  ' + provider.label + ' · installed=' + installed + ' · auth=' + authentication + ' · inference=' + inference + ' · task=' + taskCapability + models + '\n');
  }
  for (const provider of detected.filter(item => item.mode === 'headless' && !['authenticated'].includes(item.authStatus))) {
    const instruction = provider.id === 'codex' ? 'codex login'
      : provider.id === 'opencode' ? 'opencode auth login'
        : provider.id === 'agy' ? 'Open the Antigravity app and finish Google sign-in, then run `agy models`'
          : null;
    if (instruction) stdout.write('  Sign-in action for ' + provider.label + ': ' + instruction + '\n');
  }

  stdout.write('\nSupported hosted gateways (privacy and billing vary; skip any provider you do not want):\n');
  for (const provider of SETUP_PROVIDERS) {
    const freeRoute = provider.freeRoute ? ' · free route: ' + provider.freeRoute + ' (provider quota and terms apply)' : '';
    stdout.write('  ' + provider.id.padEnd(12) + provider.label + ' · access=' + provider.costClass + ' · ' + provider.privacy + freeRoute + '\n');
  }
  stdout.write('  ollama      Local models; detected above and require no API key.\n');
  stdout.write('  vllm        Local OpenAI-compatible endpoint; configure VLLM_BASE_URL in your shell.\n\n');

  const selection = (await prompt('Enter gateway IDs separated by commas, `all`, or `skip`: ', { stdin, stdout })).toLowerCase();
  const chosen = selection === 'all' ? SETUP_PROVIDERS.map(provider => provider.id)
    : selection === 'skip' || !selection ? []
      : [...new Set(selection.split(',').map(value => value.trim()).filter(Boolean))];
  const unknown = chosen.filter(id => !SETUP_PROVIDERS.some(provider => provider.id === id));
  if (unknown.length) throw new Error('Unknown gateway ID(s): ' + unknown.join(', '));

  const configured = [];
  const skipped = [];
  for (const id of chosen) {
    const provider = SETUP_PROVIDERS.find(item => item.id === id);
    let providerConfigured = true;
    for (const field of provider.fields) {
      const aliases = [field.envKey, ...(field.aliases || [])];
      if (aliases.some(name => Boolean(env[name]))) {
        stdout.write(provider.label + ' · ' + field.label + ' already supplied by environment (value hidden).\n');
        continue;
      }
      const saved = readCredential(provider.id, field.envKey, { platform, spawnSyncImpl });
      if (saved) {
        stdout.write(provider.label + ' · ' + field.label + ' already in Keychain (value hidden).\n');
        continue;
      }
      const optionalText = field.optional ? ' optional' : '';
      const answer = (await prompt('Store ' + provider.label + ' ' + field.label + optionalText + ' in Keychain? [y/N]: ', { stdin, stdout })).toLowerCase();
      if (!['y', 'yes'].includes(answer)) {
        if (!field.optional) providerConfigured = false;
        continue;
      }
      storeCredential(provider.id, field.envKey, { platform, spawnSyncImpl });
      stdout.write('  Saved in Keychain. Value hidden.\n');
    }
    if (providerConfigured) configured.push(provider.id);
    else skipped.push(provider.id);
  }

  stdout.write('\nSetup complete. Configured: ' + (configured.join(', ') || 'none') + '. Skipped/incomplete: ' + (skipped.join(', ') || 'none') + '.\n');
  stdout.write('Next: `chaitucodes models sync` fetches catalog metadata only; it does not run inference.\n');
  stdout.write('Then inspect exact IDs with `chaitucodes models list`; catalog presence is not an inference or task-capability check.\n');
  stdout.write('A remote free-tier check requires an exact model and explicit approval: `chaitucodes --remote-workers models probe --model PROVIDER:MODEL_ID --tier free --max-requests 1 --confirm --accept-remote-privacy`.\n');
  stdout.write('Hosted task execution still requires an explicit `--remote-workers` opt-in and an appropriate budget/privacy choice. No provider is tested or billed automatically.\n');
  return { configured, skipped, detected: detected.map(provider => ({ id: provider.id, status: provider.status, authStatus: provider.authStatus || null })) };
}

module.exports = {
  GATEWAY_ENV_NAMES,
  KEYCHAIN_BIN,
  KEYCHAIN_SERVICE_PREFIX,
  PROVIDER_FIELDS,
  SETUP_PROVIDERS,
  loadProviderEnvironment,
  readProviderCredential,
  runProviderSetupWizard,
  serviceName,
  storeProviderCredential
};
