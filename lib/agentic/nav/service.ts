import { policy as appraisalPolicy } from '../appraisal/policy'
import { signedAppraisalData } from '../appraisal/signature'
import { priceWad } from '../appraisal/report'
import type { SupervisorStore } from '../ops/journal'
import { randomUUID } from 'node:crypto'
import { erc20Abi, parseAbi, type Address, type PublicClient } from 'viem'
import { OpsStore, digest } from '../ops/store'
import type { Prepared } from '../ops/execute'
import { abi, type AppraisalSnapshot } from '../appraisal/state'
import { reconcile } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { checkNav, type Backing } from './check'
import { intakeNav, type Approval, type ApprovedNav, type navSource } from './report'
import { NavPolicySchema, type NavPolicy } from './policy'

export type Submission = { signedAppraisal?: unknown; input: unknown; bytes: Uint8Array; kind: 'pdf' | 'csv'; meta: Parameters<typeof navSource>[2]; approval?: Approval }
export type StoredNav = { kind: 'nav_approved'; engine: string; chainId: number; at: number; approved: ApprovedNav; document: string; format: 'pdf' | 'csv'; policy: NavPolicy }
export async function readBacking(client: PublicClient, s: Pick<AppraisalSnapshot, 'hook' | 'block' | 'blockHash'>, policy: NavPolicy): Promise<Backing> {
  const blockNumber = BigInt(s.block), wrapper = policy.wrapper as Address
  const asset = await client.readContract({ address: s.hook, abi, functionName: 'asset', blockNumber })
  if (asset.toLowerCase() !== wrapper.toLowerCase()) throw Error('nav_wrapper_not_hook_asset')
  const underlying = await client.readContract({ address: wrapper, abi: parseAbi(['function underlying() view returns (address)']), functionName: 'underlying', blockNumber })
  const [supply, backing, decimals] = await Promise.all([
    client.readContract({ address: wrapper, abi: erc20Abi, functionName: 'totalSupply', blockNumber }),
    client.readContract({ address: underlying, abi: erc20Abi, functionName: 'balanceOf', args: [wrapper], blockNumber }),
    client.readContract({ address: wrapper, abi: erc20Abi, functionName: 'decimals', blockNumber }),
  ])
  return { wrapper, asset, block: s.block, blockHash: s.blockHash, supply: String(supply), backing: String(backing), decimals }
}
/** Revalidate saved evidence on every read; no trusted boolean is persisted. */
export async function approvedHistory(store: Pick<SupervisorStore, 'entries'>, engine: string, chainId: number, through: number): Promise<StoredNav[]> {
  const rows = (await store.entries({ since: '1970-01-01T00:00:00.000Z' })).filter(row => row.kind === 'nav_approved' && row.engine === engine.toLowerCase() && row.chainId === chainId && Number(row.at) <= through)
  const result: StoredNav[] = []
  for (const row of rows) {
    const saved = row as unknown as StoredNav
    const policy = NavPolicySchema.parse(saved.policy)
    const approved = await intakeNav(saved.approved.report, Buffer.from(saved.document, 'base64'), saved.format, saved.approved.source, policy.publicKey, saved.approved.approval)
    if (digest(approved) !== digest(saved.approved)) throw Error('nav_saved_evidence_changed')
    result.push({ ...saved, approved, policy })
  }
  return result.sort((a, b) => a.approved.report.asOf - b.approved.report.asOf)
}
/** Local operator workflow. Only eth_call, local review/tasks and inbox records; no signer. */
export async function prepareNav(submission: Submission, s: AppraisalSnapshot, p: NavPolicy, client: PublicClient, store: OpsStore, fixtureBacking?: Backing) {
  const entry = registry.find(e => e.chainId === s.chainId && e.address.toLowerCase() === s.engine.toLowerCase())
  if (!entry) throw Error('registered_nav_engine_required')
  const release = await store.lock(`nav:${entry.id}`)
  try {
    const scope = digest({ s, input: submission.input, approval: submission.approval, policy: p, attempt: randomUUID() })
    await store.invalidate(s.chainId, s.hook, scope, Date.now())
    try {
      const policy = NavPolicySchema.parse(p)
      const approved = await intakeNav(submission.input, submission.bytes, submission.kind, submission.meta, policy.publicKey, submission.approval)
      const history = await approvedHistory(store, s.engine, s.chainId, s.timestamp)
      const previous = history.at(-1)?.approved
      if (previous?.report.sourceHash === approved.report.sourceHash) throw Error('nav_duplicate_report')
      // Fixture injection is confined to the explicitly labelled fictional asset policy.
      if (fixtureBacking && (policy.assetId !== 'wcp7-fixture' || process.env.NODE_ENV !== 'test')) throw Error('nav_fixture_only')
      if (!fixtureBacking && Number((await client.getBlock()).timestamp) - s.timestamp > 900) throw Error('nav_snapshot_expired')
      const backing = fixtureBacking ?? await readBacking(client, s, policy)
      const decision = checkNav(approved, s, backing, policy, previous)
      if (decision.status !== 'accepted') throw Error(decision.reason)
      if ((await client.getBlock({ blockNumber: BigInt(s.block) })).hash !== s.blockHash) throw Error('nav_snapshot_reorg')
      const data = signedAppraisalData(submission.signedAppraisal, { hook: s.hook, chainId: s.chainId,
        tick: decision.tick, observation: approved.report.asOf, reportHash: approved.report.sourceHash, now: s.timestamp,
        priceWad: priceWad(decision.tick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0) })
      await client.call({ account: appraisalPolicy.expectedKeeper as Address, to: s.hook, data, value: 0n, blockNumber: BigInt(s.block) })
      const prepared: Prepared = { chainId: s.chainId, to: s.hook, from: appraisalPolicy.expectedKeeper as Address, data, value: 0, simulation: { ok: true, block: s.block }, snapshotBlock: s.block, expiresAt: new Date(Date.now() + 900000).toISOString(), reason: `TEST FIXTURE administrator NAV ${approved.report.sourceHash}; human keeper signature required; no automatic posting` }
      await store.append({ kind: 'nav_approved', engine: s.engine.toLowerCase(), chainId: s.chainId, at: s.timestamp, approved, document: Buffer.from(submission.bytes).toString('base64'), format: submission.kind, policy } satisfies StoredNav)
      const taskId = await store.prepare(prepared, scope)
      await store.append({ kind: 'nav_prepared', at: s.timestamp, taskId, decision, backing, snapshot: s })
      await reconcile(store, `${entry.id}:nav`, [], s.timestamp * 1000)
      return { ...decision, prepared, taskId }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'nav_invalid'
      await store.append({ kind: 'nav_escalation', engine: s.engine.toLowerCase(), chainId: s.chainId, at: s.timestamp, reason })
      await reconcile(store, `${entry.id}:nav`, [{ key: 'nav', type: 'escalation', audience: 'issuer', recipient: entry.owners.issuer, title: `NAV report refused: ${reason}`, evidence: [scope] }], s.timestamp * 1000)
      return { status: 'escalate' as const, reason }
    }
  } finally { await release() }
}
