/** The complete browser-visible projection. No journal objects cross this boundary. */
export type PublicAgentStatus = {
  engine: string
  chain_id: number
  checked_at: string | null
  status: 'ok' | 'price_within_limits' | 'issue' | 'paused'
  issue_code: 'price_check_paused' | 'appraisal_refresh' | 'review_pending' | 'depth_limited' | null
  open_escalations: number
  appraisal_age_secs: number | null
}
export type PublicAgentStatuses = { rows: PublicAgentStatus[]; fetchedAt: number } | null
// Agents run once a day (Vercel Hobby cron); 26 hours = one daily run plus slack.
export const PUBLIC_STATUS_MAX_AGE_MS = 26 * 60 * 60_000
export const PUBLIC_ISSUE_COPY = {
  price_check_paused: 'Price check paused',
  appraisal_refresh: 'Appraisal is being refreshed',
  review_pending: 'Agent review pending',
  depth_limited: 'pool too small to deploy more',
} as const

export function publicStatusCopy(row: PublicAgentStatus | undefined, now: number): string {
  const checked = row?.checked_at ? Date.parse(row.checked_at) : NaN
  const age = now - checked
  if (!row || !Number.isFinite(age) || age < 0 || age > PUBLIC_STATUS_MAX_AGE_MS || row.status === 'paused')
    return 'Agent checks paused'
  const elapsed = Math.floor(age / 60_000)
  const hours = Math.floor(elapsed / 60)
  const parts = [elapsed < 1 ? 'Checked just now' : elapsed < 60 ? `Checked ${elapsed} min ago` : `Checked ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`]
  // Being too small to deploy into is a limit of the pool, not a failed check: say both.
  if (row.issue_code === 'depth_limited' && row.status !== 'issue' && row.open_escalations === 0) {
    parts.push(row.status === 'price_within_limits' ? 'price within limits' : 'checks completed', PUBLIC_ISSUE_COPY.depth_limited)
  } else if (row.issue_code || row.status === 'issue' || row.open_escalations > 0) {
    parts.push(PUBLIC_ISSUE_COPY[row.issue_code ?? 'review_pending'] ?? PUBLIC_ISSUE_COPY.review_pending)
  } else {
    parts.push(row.status === 'price_within_limits' ? 'price within limits' : 'checks completed')
  }
  if (row.appraisal_age_secs !== null) {
    const days = Math.floor((row.appraisal_age_secs + age / 1000) / 86400)
    parts.push(days < 1 ? 'appraisal less than a day old (RWA)' : `appraisal ${days} ${days === 1 ? 'day' : 'days'} old (RWA)`)
  }
  if (!row.issue_code && row.status !== 'issue' && row.open_escalations === 0) parts.push('no open issues')
  return parts.join(' · ')
}
