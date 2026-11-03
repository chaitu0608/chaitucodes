'use strict';

const { evaluateFreshness, listRecords, summarizeSnapshot } = require('../orchestrator/model_registry');
const { safeText } = require('../orchestrator/telemetry_tui');

const FILTERS = Object.freeze([
  null, 'free', 'account', 'trial', 'metered', 'local', 'coding', 'reasoning',
  'vision', 'configured', 'tool_verified', 'task_verified', 'unknown', 'inactive'
]);

function clip(value, width) {
  const text = safeText(String(value ?? ''), 2048);
  return text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text;
}

function renderModelHub(snapshot, {
  search = '', provider = null, filter = null, offset = 0, limit = 8, selection = 0,
  width = 100
} = {}) {
  const available = evaluateFreshness(snapshot);
  const summary = summarizeSnapshot(available);
  const rows = listRecords(available, { search, provider, filter, offset, limit });
  const lines = [
    'MODEL HUB · CACHED CATALOG · NO INFERENCE',
    available
      ? 'Snapshot ' + (summary.observed_at || 'unknown') + ' · ' + summary.total_records + ' endpoints · ' + (snapshot.inferenceCallsMade || 0) + ' inference calls recorded'
      : 'No cached model inventory. Run `chaitucodes models sync` to fetch catalog metadata.',
    'Catalogs: ' + (summary.providers.length
      ? summary.providers.map(item => item.id + ':' + item.status + '(' + item.model_count + ')').join(' · ')
      : 'no provider snapshot'),
    'Filter: ' + (filter || 'all') + ' · provider: ' + (provider || 'all') + ' · search: ' + (search || 'none'),
    'Showing ' + (rows.total ? (rows.offset + 1) + '–' + Math.min(rows.offset + rows.records.length, rows.total) : '0') + ' of ' + rows.total + ' · page size ' + rows.limit,
    ''
  ].map(line => clip(line, Math.max(48, width - 4)));

  if (!rows.records.length) {
    lines.push('No records match the current filters. Press / to search or F to change filter.');
  } else {
    for (const [index, record] of rows.records.entries()) {
      const marker = index === selection ? '> ' : '  ';
      const number = String(rows.offset + index + 1).padStart(3);
      const access = record.access_tier || 'unknown';
      const endpoint = record.supported_endpoint_type || 'unknown';
      const state = record.inference_state || 'untested';
      lines.push(clip(marker + number + '  ' + record.provider + '  ' + record.model_id + '  ' + access + '  ' + endpoint + '  ' + state, Math.max(48, width - 4)));
    }
  }

  const selected = rows.records[selection] || null;
  lines.push('');
  if (selected) {
    const advertised = selected.advertised_capabilities?.length ? selected.advertised_capabilities.join(', ') : 'none confirmed';
    const preference = selected.preference?.name
      ? selected.preference.name + ' · ' + (selected.preference.priority || 'unranked') + ' · ' + (selected.preference.match_confidence || 'unknown match')
      : 'no shortlist match';
    const profileRoles = Object.entries(selected.task_profiles || {}).map(([role, profile]) =>
      role + '=' + (Number.isFinite(profile.score) ? profile.score.toFixed(2) : 'untested') + '/' + (profile.sample_count || 0)
    );
    const detail = [
      'SELECTED · ' + selected.endpoint_id,
      'Access: ' + selected.access_tier + ' · billing evidence: ' + selected.billing_eligibility,
      'Catalog: ' + selected.catalog_status + ' · endpoint: ' + selected.supported_endpoint_type + ' · inference: ' + selected.inference_state,
      'Modalities: ' + (selected.modalities || []).join(', ') + ' · advertised: ' + advertised,
      'Credentials: ' + selected.credential_state + ' · privacy: ' + selected.privacy_class,
      'Context: ' + (selected.context_tokens ?? 'unknown') + ' · price per million: input ' + (selected.catalog_price?.input_per_million ?? 'unknown') + ' / output ' + (selected.catalog_price?.output_per_million ?? 'unknown'),
      'Preference: ' + preference,
      'Task profiles: ' + (profileRoles.length ? profileRoles.join(', ') : 'untested; no scored profile'),
      'Last probe: ' + (selected.last_checked_at || 'never') + ' · aliases: ' + ((selected.aliases || []).join(', ') || 'none')
    ];
    lines.push(...detail.map(line => clip(line, Math.max(48, width - 4))));
  }
  lines.push('', 'Keys: M agents | ↑/↓ select | ←/→ page | F filter | P provider | / search | run `chaitucodes models sync` to refresh');
  return { lines, records: rows.records, total: rows.total, limit: rows.limit, offset: rows.offset, pageCount: Math.max(1, Math.ceil(rows.total / rows.limit)), selected };
}

module.exports = { FILTERS, renderModelHub };
