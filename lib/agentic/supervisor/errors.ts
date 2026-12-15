/** Only committed labels may cross the hosted journal boundary. Never serialize an error. */
const labels = new Set([
  'rpc_all_endpoints_failed', 'rpc_request_failed',
  'scan_block_changed', 'scan_history_changed', 'incomplete_log', 'log_outside_period',
  'servicing_timeout', 'skill_timeout', 'appraisal_read_timeout', 'weekly_measures_timeout',
  'rpc_chain_mismatch', 'engine_expectations_missing', 'hook_binding_changed',
  'snapshot_reorg', 'report_block_changed', 'servicing_event_history_unavailable',
  'agentic_event_size_limit', 'agentic_event_invalid', 'agentic_journal_response_invalid',
  'supervisor_requires_local_file_mode_unset_monitor_tenant',
])
const files = new Set(['appraisal-policy.json', 'ops-policy.json', 'operations.json', 'cycles.jsonl'])
export function errorClass(error: unknown): string {
  const seen = new Set<unknown>()
  let fallback = 'unexpected_error'
  for (let value = error; value && typeof value === 'object' && !seen.has(value);) {
    seen.add(value)
    const e = value as {code?: unknown; name?: unknown; message?: unknown; path?: unknown; cause?: unknown}
    if (e.code === 'ENOENT') {
      const name = typeof e.path === 'string' ? e.path.replaceAll('\\', '/').split('/').at(-1)! : ''
      return `file_missing:${files.has(name) ? name : 'unknown'}`
    }
    if (e.code === 'EROFS') return 'fs_readonly'
    if (e.code === 'EACCES' || e.code === 'EPERM') return 'fs_permission'
    if (e.code === 'ENOSPC') return 'fs_full'
    if (['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(String(e.code)) || ['TimeoutError', 'TimeoutErrorImpl'].includes(String(e.name))) return 'rpc_timeout'
    if (['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(e.code))) return 'rpc_unavailable'
    if (typeof e.message === 'string' && labels.has(e.message)) return e.message
    if (e.name === 'ZodError') fallback = 'validation_error'
    else if (e.name === 'SyntaxError') fallback = 'invalid_json'
    else if (e.name === 'TypeError') fallback = 'type_error'
    else if (e.name === 'HttpRequestError') fallback = 'rpc_http_error'
    else if (['ContractFunctionRevertedError', 'ExecutionRevertedError'].includes(String(e.name))) fallback = 'rpc_reverted'
    else if (e.name === 'AbortError') fallback = 'rpc_aborted'
    value = e.cause
  }
  return fallback
}
