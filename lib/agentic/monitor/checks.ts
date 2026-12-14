import { checkFeedFreshness } from '../launch/freshness'

export type Kind = 'feed_freshness' | 'pool_band' | 'market_state' | 'permissions' | 'appraisal' | 'token_identity' | 'documents'
export type Role = 'operator' | 'issuer' | 'reviewer' | 'investor_notice'
export type Subject = { type: 'market' | 'asset' | 'feed' | 'wallet'; id: string; assetId?: string; assets?: string[]; market?: string; wallet?: string }
export type Snapshot = { kind: Kind; chainId: number; blockNumber: string; observedAt: number; subject: Subject; values: Record<string, unknown> }
export type Finding = Snapshot & { severity: 'info' | 'warn' | 'critical'; reason: string; route: Role[]; dedupeKey: string; evidence: { blockNumber: string; observedAt: number; values: Snapshot['values'] } }
export type StoredFinding = Finding & { id: string; firstSeen: number; lastSeen: number; status: 'open' | 'acknowledged' | 'resolved'; previousId?: string; lastCriticalAt?: number | null }
export const checkKey = (s: Pick<Snapshot, 'kind' | 'chainId' | 'subject'>) => JSON.stringify([s.chainId, s.kind, s.subject.type, s.subject.id.toLowerCase(), s.subject.assetId ?? '', s.subject.market?.toLowerCase() ?? ''])
export const notices: Record<Kind, string> = {
  feed_freshness: 'Price feed is stale — trading may be paused', pool_band: 'Pool price is outside the permitted band — deposits will revert',
  market_state: 'Market state or identity changed — preparation is blocked', permissions: 'Wallet permission was removed — re-check with the issuer before signing',
  appraisal: 'Appraisal is stale — new risk is blocked; exit availability depends on the grace window',
  token_identity: 'Token identity changed — issuer review is required', documents: 'Documents changed — some facts are being re-reviewed',
}
export function routes(kind: Kind, severity: Finding['severity']): Role[] {
  const primary = kind === 'documents' ? 'reviewer' : ['permissions', 'appraisal', 'token_identity'].includes(kind) ? 'issuer' : 'operator'
  return [primary, ...(primary === 'issuer' && severity === 'critical' ? ['operator' as const] : []), ...(severity === 'critical' || kind === 'documents' ? ['investor_notice' as const] : [])]
}
/** Invalid/missing inputs throw: they are never a successful check that can resolve a finding. */
export function check(s: Snapshot): Finding[] {
  if (!Number.isSafeInteger(s.chainId) || s.chainId <= 0 || !/^\d+$/.test(s.blockNumber) || !Number.isSafeInteger(s.observedAt) || s.observedAt <= 0) throw Error('invalid_snapshot')
  const v = s.values
  const n = (key: string) => { const value = v[key]; if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Error(`invalid_${key}`); return value }
  const amount = (key: string) => { if (typeof v[key] !== 'string' || !/^\d+$/.test(v[key] as string)) throw Error(`invalid_${key}`); return BigInt(v[key] as string) }
  const emit = (reason: string, severity: Finding['severity']): Finding[] => [{ ...s, reason, severity, route: v.wrapper ? ['issuer', 'operator', ...(severity === 'critical' ? ['investor_notice' as const] : [])] : routes(s.kind, severity), dedupeKey: checkKey(s), evidence: { blockNumber: s.blockNumber, observedAt: s.observedAt, values: s.values } }]
  switch (s.kind) {
    case 'feed_freshness': {
      const [feed] = checkFeedFreshness(s.chainId, [{ address: s.subject.id, updatedAt: n('updatedAt') }], s.observedAt)
      return feed.status === 'ok' ? [] : emit(feed.status, feed.status === 'expired' ? 'critical' : 'warn')
    }
    case 'pool_band': {
      const spot = amount('spot'), mark = amount('mark'), band = n('bandBps')
      if (!mark || !spot || !band || band > 10000) throw Error('invalid_band_price')
      const deviation = spot > mark ? spot - mark : mark - spot
      // Same integer-floor threshold as the engine; no rounded bps comparison at the edge.
      const limit = mark * BigInt(band) / 10000n
      return deviation > limit ? emit('out_of_band', 'critical') : deviation * 5n > limit * 4n ? emit('near_band_edge', 'warn') : []
    }
    case 'market_state':
      if ((v.paused !== null && typeof v.paused !== 'boolean') || (v.activated !== null && typeof v.activated !== 'boolean') || !Array.isArray(v.changes)) throw Error('invalid_market_state')
      if ((v.paused === null || v.activated === null) && !v.changes.length) throw Error('market_state_unavailable')
      return v.paused === true || v.activated === false || v.changes.length ? emit('market_changed', 'critical') : []
    case 'permissions':
      if (typeof v.allowed !== 'boolean' || (v.previous !== null && typeof v.previous !== 'boolean') || !Array.isArray(v.plans)) throw Error('invalid_permissions')
      return !v.allowed && (v.previous === true || v.plans.length > 0 || v.removalOpen === true) ? emit('allowlist_removed', v.plans.length ? 'critical' : 'warn') : []
    case 'appraisal': {
      const age = s.observedAt - n('appraisedAt'), max = n('maxAge'), grace = n('grace')
      if (age < 0 || !max) throw Error('invalid_appraisal')
      return age > max + grace ? emit('grace_expired', 'critical') : age > max ? emit('appraisal_expired', 'critical') : (v.warnWindowSecs === undefined ? age * 10 >= max * 9 : max - age <= n('warnWindowSecs')) ? emit('appraisal_near_expiry', 'warn') : []
    }
    case 'token_identity':
      if (!Array.isArray(v.changes) || typeof v.supplyChanged !== 'boolean' || typeof v.documentedSupply !== 'boolean') throw Error('invalid_identity')
      return v.changes.length ? emit('identity_changed', 'critical') : v.supplyChanged && !v.documentedSupply ? emit('supply_changed', 'info') : []
    case 'documents':
      if (!Array.isArray(v.changed)) throw Error('invalid_documents')
      return v.changed.length ? emit('documents_changed', 'warn') : []
  }
}
export function impacts(rows: StoredFinding[], scope: { chainId: number; assetId: string; engine?: string; wallet?: string }, since?: number) {
  return rows.filter(f => f.chainId === scope.chainId && (f.subject.assetId === scope.assetId || f.subject.assets?.includes(scope.assetId) || (scope.engine && f.subject.market?.toLowerCase() === scope.engine.toLowerCase()))
    && (!f.subject.wallet || f.subject.wallet.toLowerCase() === scope.wallet?.toLowerCase())
    && (f.status !== 'resolved' || (since !== undefined && (f.lastCriticalAt ?? 0) >= since)))
}
