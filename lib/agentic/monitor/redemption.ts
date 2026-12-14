import type { QueueSummary } from '../redemption/read'
import type { Entry } from '../supervisor/registry'
import type { Condition } from '../supervisor/inbox'
/** Separate conditions preserve audience and allow independent clearing in the local inbox. */
export function redemptionConditions(entry: Entry, summaries: QueueSummary[]): Condition[] {
  return summaries.flatMap(s => {
    const v = s.value
    if (v.mode !== 1) return []
    const evidence = s.citations.map(c=>JSON.stringify(c))
    const rows: Condition[] = []
    if (v.oldestPendingAgeSeconds !== null && v.oldestPendingAgeSeconds > v.terms.noticeSeconds)
      rows.push({key:`redemption-overdue:${v.wrapper}`,audience:'issuer',recipient:entry.owners.issuer,type:'escalation',title:`Pending redemption exceeds stated notice (${v.oldestPendingAgeSeconds} > ${v.terms.noticeSeconds} seconds). ${v.ageConvention}.`,evidence})
    if (BigInt(v.claimableAssets) > BigInt(v.backing))
      rows.push({key:`redemption-reserve:${v.wrapper}`,audience:'operations',recipient:entry.owners.operations,type:'escalation',title:'URGENT: claimable reserve exceeds wrapper backing; claims require replenishment.',evidence})
    return rows
  })
}
