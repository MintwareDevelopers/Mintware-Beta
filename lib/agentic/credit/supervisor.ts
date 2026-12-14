import { condition, type Result } from '../supervisor/adapters'
import type { Entry } from '../supervisor/registry'
import type { cycle } from './cycle'
export function creditResult(entry:Entry, raw:Awaited<ReturnType<typeof cycle>>):Result {
  const key = `credit:${raw.snapshot.watch.market}:${raw.snapshot.watch.wallet}`
  const evidence = ['docs/agentic/credit-morpho.md',`block:${raw.snapshot.block}`,`market:${raw.snapshot.watch.market}`]
  return {conditions:[...raw.decision.reasons.filter(() => raw.decision.routing !== 'auto').flatMap(reason =>
    (['owner_signer','org_admin'] as const).map(a => ({...condition(entry,`${key}:${reason}`,a,'escalation',`Credit: ${reason.replaceAll('_',' ')} for ${raw.snapshot.watch.wallet}`,evidence), recipient:a==='owner_signer'?raw.snapshot.watch.wallet:entry.owners.org_admin}))),
    ...raw.prepared.map(tx => ({...condition(entry,`${key}:${tx.kind}:${raw.snapshotHash}`,'owner_signer','prepared',`Review unsigned ${tx.kind.replaceAll('_',' ')}; choose one recovery alternative.`,evidence),recipient:raw.snapshot.watch.wallet,transaction:tx,expiresAt:Date.parse(tx.expiresAt)}))],
    decisions:1,automatic:raw.decision.routing==='auto'?1:0,complete:raw.decision.routing!=='escalate',evidence:raw,actionsTaken:0}
}
