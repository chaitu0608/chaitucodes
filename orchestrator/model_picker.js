'use strict';

const { evaluateFreshness } = require('./model_registry');

function modelPickerChoices(snapshot, { confidential = false, budgetMode = 'configured-account', remoteWorkers = false } = {}) {
  const fresh = evaluateFreshness(snapshot);
  const verified = (fresh?.records || []).filter(record => {
    if (!['listed', 'listed_partial'].includes(record.catalog_status)) return false;
    if (!record.advertised_capabilities?.includes('tool_calling') && !record.observed_capabilities?.includes('tool_calling')) return false;
    if (!['tool_verified', 'task_verified'].includes(record.inference_state)) return false;
    if (!['configured', 'not_required'].includes(record.credential_state)) return false;
    if (confidential && record.access_tier !== 'local') return false;
    if (budgetMode === 'no-new-api-billing' && record.access_tier !== 'local') return false;
    if (budgetMode === 'free-only' && !['local', 'free'].includes(record.access_tier)) return false;
    if (record.access_tier !== 'local' && !remoteWorkers) return false;
    if (!['chat', 'responses'].includes(record.supported_endpoint_type)) return false;
    return true;
  }).sort((a, b) => a.provider.localeCompare(b.provider) || (a.display_name || a.model_id).localeCompare(b.display_name || b.model_id));

  return [
    { id: null, label: 'Automatic (recommended)', detail: 'Let the orchestrator select eligible workers for each task.' },
    ...verified.map(record => ({
      id: `model:${record.provider}:${record.model_id}`,
      label: `${record.provider} · ${record.display_name || record.model_id}`,
      detail: `${record.model_id} · ${record.inference_state} · ${record.access_tier} · ${record.privacy_class}`
    }))
  ];
}

module.exports = { modelPickerChoices };
