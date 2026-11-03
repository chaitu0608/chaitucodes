'use strict';

const os = require('node:os');
const path = require('node:path');
const { ModelRegistry, evaluateFreshness, listRecords, safeText, summarizeSnapshot } = require('./model_registry');
const { planModelProbes, runModelProbes } = require('./model_health');

const USAGE = [
  'Usage:',
  '  chaitucodes models                         Show the existing live catalog view',
  '  chaitucodes models sync [--provider ID]    Fetch metadata only and save a registry snapshot',
  '  chaitucodes models list [filters]           Read the offline cached inventory',
  '  chaitucodes models report [--format json|markdown]',
  '  chaitucodes models health                   Show recorded inference evidence only',
  '  chaitucodes --remote-workers models probe --model PROVIDER:MODEL_ID --tier free --confirm --accept-remote-privacy',
  'Filters: --provider ID --search TEXT --filter free|trial|account|metered|local|unknown|configured|coding|vision|reasoning|inactive --offset N --limit N',
  'Probe caps: --max-requests 1..5. Exact model IDs only; no paid/metered/unknown routes.'
].join('\n');

function parseModelArgs(args) {
  const result = { command: args[0] || 'help', providerIds: [], modelIds: [] };
  if (['--help', '-h'].includes(result.command)) { result.command = 'help'; result.help = true; }
  const valueFlags = new Map([
    ['--provider', 'providerIds'], ['--model', 'modelIds'], ['--search', 'search'], ['--filter', 'filter'],
    ['--offset', 'offset'], ['--limit', 'limit'], ['--format', 'format'], ['--tier', 'tier'], ['--max-requests', 'maxRequests']
  ]);
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--confirm') result.confirm = true;
    else if (arg === '--accept-remote-privacy') result.acceptRemotePrivacy = true;
    else if (arg === '--help' || arg === '-h') result.help = true;
    else if (valueFlags.has(arg)) {
      const key = valueFlags.get(arg);
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(arg + ' requires a value.');
      if (key === 'providerIds' || key === 'modelIds') result[key].push(value);
      else result[key] = value;
    } else {
      throw new Error('Unknown models option: ' + arg);
    }
  }
  for (const key of ['offset', 'limit', 'maxRequests']) {
    if (result[key] !== undefined) {
      const parsed = Number(result[key]);
      if (!Number.isInteger(parsed) || parsed < (key === 'offset' ? 0 : 1) || parsed > (key === 'limit' ? 200 : key === 'maxRequests' ? 5 : Number.MAX_SAFE_INTEGER)) {
        throw new Error('--' + (key === 'maxRequests' ? 'max-requests' : key) + ' is outside its safe integer range.');
      }
      result[key] = parsed;
    }
  }
  if (result.providerIds.length > 1) throw new Error('Use one --provider per metadata sync.');
  if (result.format && !['json', 'markdown'].includes(result.format)) throw new Error('--format must be json or markdown.');
  return result;
}

function markdownReport(snapshot) {
  const summary = summarizeSnapshot(snapshot);
  const lines = [
    '# ChaituCodes Model Registry',
    '',
    '- Snapshot: ' + (summary.snapshot_id || 'none'),
    '- Observed: ' + (summary.observed_at || 'not synced'),
    '- Mode: ' + summary.mode,
    '- Catalog records: ' + summary.total_records,
    '- New endpoints: ' + summary.newly_discovered + '; withdrawn: ' + summary.withdrawn + '; stale: ' + summary.stale,
    '- Inference calls made by sync: ' + (snapshot?.inferenceCallsMade || 0),
    '',
    '## Providers',
    '',
    '| Provider | Status | Catalog entries | Credentials | Privacy | Error |',
    '| --- | --- | ---: | --- | --- | --- |'
  ];
  for (const provider of summary.providers) {
    lines.push('| ' + provider.label + ' | ' + provider.status + ' | ' + provider.model_count + ' | ' + provider.credential_state + ' | ' + provider.privacy_class + ' | ' + (provider.error || '') + ' |');
  }
  lines.push('', '## Access tiers', '');
  for (const [tier, count] of Object.entries(summary.access_tiers).sort()) lines.push('- ' + tier + ': ' + count);
  lines.push('', '## Endpoint types', '');
  for (const [type, count] of Object.entries(summary.endpoint_types).sort()) lines.push('- ' + type + ': ' + count);
  lines.push('', '## Preferences', '');
  for (const [priority, count] of Object.entries(summary.preference_priorities)) lines.push('- ' + priority + ': ' + count);
  lines.push('', '## Inference evidence', '', 'Catalog presence is not proof of a callable endpoint or task capability. Task profiles remain untested until an explicitly authorized capability evaluation.');
  return lines.join('\n') + '\n';
}

function recordsText(rows, { json = false } = {}) {
  if (json) return JSON.stringify(rows, null, 2);
  if (!rows.records.length) return 'No matching cached model records. Run chaitucodes models sync to refresh metadata.\n';
  const lines = ['TOTAL ' + rows.total + ' · SHOWING ' + rows.records.length + ' · OFFSET ' + rows.offset, 'PROVIDER     MODEL ID                                                   ACCESS   ENDPOINT     INFERENCE'];
  for (const record of rows.records) {
    lines.push(
      safeText(record.provider, 12).padEnd(12) + ' ' +
      safeText(record.model_id, 56).padEnd(56) + ' ' +
      safeText(record.access_tier, 8).padEnd(8) + ' ' +
      safeText(record.supported_endpoint_type, 12).padEnd(12) + ' ' +
      safeText(record.inference_state, 16)
    );
  }
  return lines.join('\n') + '\n';
}

function healthText(snapshot, { json = false } = {}) {
  const rows = (snapshot?.records || []).map(record => ({
    endpoint_id: record.endpoint_id,
    provider: record.provider,
    model_id: record.model_id,
    inference_state: record.inference_state,
    last_checked_at: record.last_checked_at || null,
    last_success_at: record.last_success_at || null,
    last_probe: record.last_probe || null
  }));
  if (json) return JSON.stringify({ observedAt: snapshot?.syncCompletedAt || null, inferenceCallsMade: snapshot?.inferenceCallsMade || 0, records: rows }, null, 2);
  const count = {};
  for (const row of rows) count[row.inference_state] = (count[row.inference_state] || 0) + 1;
  const lines = ['Recorded inference evidence only · no health request was made by this command.'];
  if (!rows.length) lines.push('No model health records. Models are untested until a separate bounded probe is explicitly confirmed.');
  else {
    lines.push('STATES ' + Object.entries(count).map(([key, value]) => key + '=' + value).join(' · '));
    for (const row of rows.filter(item => item.last_checked_at).slice(0, 100)) {
      lines.push(row.endpoint_id + ' · ' + row.inference_state + ' · checked ' + row.last_checked_at);
    }
  }
  return lines.join('\n') + '\n';
}

async function runModelCommand({
  args = [], options = {}, env = process.env, stateDir, fetchImpl = globalThis.fetch,
  stdout = process.stdout, stderr = process.stderr, now
} = {}) {
  const write = value => stdout.write(String(value));
  const writeError = value => stderr.write(String(value));
  let parsed;
  try { parsed = parseModelArgs(args); }
  catch (error) { writeError(error.message + '\n' + USAGE + '\n'); return 2; }
  if (parsed.help || parsed.command === 'help') { write(USAGE + '\n'); return 0; }

  const confidential = options.confidential === true;
  const registry = new ModelRegistry({ stateDir: stateDir || path.join(env.HOME || os.homedir(), '.chaitucodes', 'state'), confidential });
  if (parsed.command === 'sync') {
    if (confidential && parsed.providerIds.some(id => !['ollama', 'vllm'].includes(id))) {
      writeError('--confidential allows model metadata discovery from loopback providers only.\n');
      return 2;
    }
    try {
      const snapshot = await registry.sync({ env, fetchImpl, confidential, providerIds: parsed.providerIds.length ? parsed.providerIds : null });
      write(markdownReport(snapshot));
      return 0;
    } catch (error) {
      writeError('Model metadata sync failed: ' + safeText(error.message, 180) + '\n');
      return 1;
    }
  }

  if (!['list', 'report', 'health', 'probe'].includes(parsed.command)) {
    writeError('Unknown models command: ' + parsed.command + '\n' + USAGE + '\n');
    return 2;
  }

  let snapshot;
  try { snapshot = evaluateFreshness(registry.load()); }
  catch (error) { writeError('Could not read the model registry: ' + safeText(error.message, 180) + '\n'); return 1; }

  if (parsed.command === 'list') {
    const rows = listRecords(snapshot, parsed);
    write(recordsText(rows, { json: parsed.format === 'json' }));
    return 0;
  }
  if (parsed.command === 'report') {
    if (!snapshot) { write('No cached model registry. Run chaitucodes models sync first.\n'); return 0; }
    write(parsed.format === 'markdown' || !parsed.format ? markdownReport(snapshot) : JSON.stringify(snapshot, null, 2) + '\n');
    return 0;
  }
  if (parsed.command === 'health') {
    write(healthText(snapshot, { json: parsed.format === 'json' }));
    return 0;
  }
  if (parsed.command === 'probe') {
    if (options.remoteWorkers !== true) {
      writeError('Remote probes require explicit --remote-workers in addition to --confirm and exact --model IDs.\n');
      return 2;
    }
    if (!snapshot) { writeError('No cached model registry. Run chaitucodes models sync first.\n'); return 2; }
    try {
      const probeOptions = {
        tier: parsed.tier || 'free',
        maxRequests: parsed.maxRequests || 1,
        confirm: parsed.confirm === true,
        acceptRemotePrivacy: parsed.acceptRemotePrivacy === true,
        confidential
      };
      const plan = planModelProbes(snapshot, parsed.modelIds, { ...probeOptions, env });
      write('PROBE PRE-FLIGHT · exact models: ' + plan.requested_count + ' · requests: ' + plan.selected.length + ' · max output tokens per call: 8 · sequential · no fallback.\n');
      write('Privacy: remote synthetic text is sent only to the selected provider. Review that provider\'s current data handling and quota before using --confirm. Reported zero cost is recorded as unverified when the provider omits cost data.\n');
      for (const item of plan.selected) write('  eligible: ' + item.record.endpoint_id + ' · ' + item.record.privacy_class + '\n');
      for (const item of plan.skipped) write('  skipped: ' + item.endpoint_id + ' · ' + item.reason + '\n');
      if (!plan.selected.length) return 2;
      const result = await runModelProbes({ snapshot, modelIds: parsed.modelIds, registry, env, fetchImpl, now, options: probeOptions });
      write(JSON.stringify({ summary: result.summary, evidence: result.evidence, skipped: result.skipped }, null, 2) + '\n');
      return result.evidence.length ? 0 : 2;
    } catch (error) {
      writeError(safeText(error.message, 240) + '\n');
      return 2;
    }
  }
  writeError('Unsupported models command.\n');
  return 2;
}

module.exports = { USAGE, healthText, markdownReport, parseModelArgs, recordsText, runModelCommand };
