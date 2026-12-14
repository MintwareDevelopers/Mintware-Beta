import { recordCorrection } from '../console/corrections'
import { localReviewSession } from '../local-review/session'
import { localReviewClient } from '../local-review/client'
import { impacts } from '../monitor/checks'
import { authenticateAssetActor } from '../access'
import { AssetVersionSchema } from '../domain'
import { DecisionSchema, ReviewScopeSchema, buildQueue, validateDecision, contextForAsset, applyDecisions } from './review'
import { automaticReview } from './extract'
import { readImpact } from '../monitor/repository'
type Credentials = { accessToken: string; wallet: string; requestHost?: string }
/** Private service boundary. Actor, reason code, checked value and source revision are server derived. */
export function createFactRepository() {
  async function request(credentials: Credentials, scope: unknown, operation: 'queue' | 'decide', input?: unknown) {
    if (typeof window !== 'undefined') throw Error('server_only')
    const parsed = ReviewScopeSchema.parse(scope)
    const actor = await authenticateAssetActor(credentials.accessToken, credentials.wallet, ...(credentials.requestHost ? [credentials.requestHost] : []))
    const local = await localReviewSession(credentials.requestHost)
    if (credentials.requestHost && !local) throw Error('Local review session ended')
    const client = local ? await localReviewClient(credentials.requestHost!) : (await import('@/lib/web2/supabase')).getServiceClient()
    const rpc = async (op: string, payload: unknown = null, expected: unknown = null) => {
      const { data, error } = await client.rpc('agentic_fact_access', { p_operation: op, p_tenant: parsed.tenantId, p_asset: parsed.assetId, p_version: parsed.version, p_actor: actor, p_payload: payload, p_expected: expected })
      if (error || !data) throw Error('Review access denied')
      return data
    }
    let snapshot = await rpc('queue')
    const asset = AssetVersionSchema.parse(snapshot.asset)
    if (asset.tenantId !== parsed.tenantId || asset.assetId !== parsed.assetId || asset.version !== parsed.version || !asset.typedFacts) throw Error('Review scope mismatch')
    const context = { ...contextForAsset(asset), decisions: DecisionSchema.array().parse(snapshot.decisions) }
    const impactScope = { tenantId: asset.tenantId, assetId: asset.assetId, chainId: asset.token.chainId }
    let findings
    if (local) {
      const monitor = await client.rpc('agentic_monitor_worker', { p_tenant: asset.tenantId, p_chain: asset.token.chainId })
      if (monitor.error || !monitor.data) throw Error('Monitor operation unavailable')
      findings = impacts(monitor.data.findings, impactScope)
    } else findings = await readImpact(impactScope)
    const documentsStale = findings.some(f => f.kind === 'documents')
    if (documentsStale && operation === 'decide') throw Error('Documents changed; publish a new source version before deciding')
    if (operation === 'decide') {
      const decision = validateDecision(asset.typedFacts, context, input, buildQueue(asset.typedFacts, context))
      snapshot = await rpc('decide', decision, { bundle: asset.typedFacts, decisions: snapshot.decisions })
    }
    const decisions = DecisionSchema.array().parse(snapshot.decisions)
    // Reconcile committed local decisions on reads too: a crash after the database write
    // cannot permanently lose a candidate. IDs make this retry idempotent.
    const correctionItems = local && decisions.some(d => ['reject', 'edit'].includes(d.decision)) ? buildQueue(asset.typedFacts, context) : []
    if (local) for (const decision of decisions.filter(d => ['reject', 'edit'].includes(d.decision))) {
      const item = correctionItems.find(q => q.fingerprint === decision.fingerprint)
      if (item) await recordCorrection(decision.reviewer, {
        suite: 'facts', agent: 'intake', createdAt: decision.createdAt,
        input: { context: { ...context, decisions: decisions.slice(0, decisions.indexOf(decision)) }, scope: parsed, sources: asset.typedFacts.sources, bundle: asset.typedFacts },
        agentOutput: { runA: item.runA, runB: item.runB, reason: item.reason }, correction: decision,
      })
    }
    // Withhold stale approvals from display, but retain stored history for audit/export.
    const reviewed = applyDecisions(asset.typedFacts, { ...context, decisions: documentsStale ? [] : decisions }, automaticReview(asset.typedFacts))
    // Display capabilities use the same validator as mutations. They are hints only: decide rechecks
    // grants, current sources, history and fingerprints atomically through the existing RPC.
    const simpleActions: Record<string, ('approve' | 'reject')[]> = {}
    if (!documentsStale) for (const item of reviewed.queue) {
      if (item.decision || item.superseded || item.missing) continue
      simpleActions[item.fingerprint] = (['approve', 'reject'] as const).filter(decision => {
        try {
          validateDecision(asset.typedFacts!, { ...context, decisions }, {
            fingerprint: item.fingerprint, decision, reason: decision === 'reject' ? 'Reviewer reason required' : '',
          }, reviewed.queue)
          return true
        } catch { return false }
      })
    }
    return { ...reviewed, history: decisions, documentsStale, ...({ simpleActions } as { simpleActions?: Record<string, ('approve' | 'reject')[]> }) }
  }
  return { queue: (c: Credentials, s: unknown) => request(c, s, 'queue'), decide: (c: Credentials, s: unknown, i: unknown) => request(c, s, 'decide', i) }
}
