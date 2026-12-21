import assert from 'node:assert/strict'
import { erc20Abi, type Address, type Hex } from 'viem'
import { chainIds } from '../chains'
import { readMonitor } from '../monitor/read'
import { check, checkKey, notices, type Snapshot } from '../monitor/checks'
import { prepare, type JourneyPlan } from '../journey/prepare'
import { confirm } from '../journey/confirm'
import { eligibility, type JourneyInput } from '../journey/eligibility'
import { explain, type JourneyProvider } from '../journey/explain'
import type { deploy } from './evm'
import type { database } from './runtime'
import type { replayDossier } from './dossier'

type Evm = Awaited<ReturnType<typeof deploy>>
type Database = Awaited<ReturnType<typeof database>>
export function demoMonitor(
  evm: Evm,
  db: Database,
  asset: Awaited<ReturnType<typeof replayDossier>>['localAsset'],
  bandBps: number,
) {
  const { client } = evm
  return async () => {
    // Existing reader runs the configured feeds; this demo's market is deliberately absent from shared admissions.
    const run = await readMonitor(
      chainIds.localFork,
      { assets: [], findings: [], plans: [], previous: {} },
      {},
      client,
    )
    assert.equal(run.errors.length, 0, JSON.stringify(run.errors))
    const blockNumber = BigInt(run.blockNumber)
    const [pool, markets, markedQuote] = await Promise.all([
      evm.observe(blockNumber),
      evm.markets(blockNumber),
      evm.markedQuote(blockNumber),
    ])
    const subject = {
      type: 'market' as const,
      id: evm.engine,
      market: evm.engine,
      assets: [asset.assetId],
    }
    const snapshots: Snapshot[] = [
      {
        kind: 'pool_band',
        subject,
        chainId: run.chainId,
        blockNumber: run.blockNumber,
        observedAt: run.observedAt,
        values: {
          spot: String(pool[3]),
          mark: String(markedQuote),
          bandBps,
          sqrtPriceX96: String(pool[0]),
        },
      },
      {
        kind: 'market_state',
        subject,
        chainId: run.chainId,
        blockNumber: run.blockNumber,
        observedAt: run.observedAt,
        values: {
          paused: markets.markets[0]?.paused ?? null,
          activated: markets.markets.length ? true : null,
          changes: markets.rejected.map((r) => r.reason),
        },
      },
    ]
    run.snapshots.push(...snapshots)
    run.checked.push(...snapshots.map(checkKey))
    run.findings.push(...snapshots.flatMap(check))
    return { run, persisted: await db.record(run) }
  }
}
export async function story(
  evm: Evm,
  db: Database,
  asset: Awaited<ReturnType<typeof replayDossier>>['localAsset'],
  bandBps: number,
) {
  const { client } = evm
  const monitor = demoMonitor(evm, db, asset, bandBps)
  const provider: JourneyProvider = {
    explain: async ({ composition }) => ({
      sections: [{ heading: 'Overview', items: composition!.facts.map((f) => f.factId) }],
    }),
  }
  const wallet = evm.investor.account.address
  const quoteToken =
    evm.key.currency0 === asset.token.address ? evm.key.currency1 : evm.key.currency0
  await evm.fund(quoteToken, wallet, 100_000000n)
  const input: JourneyInput = {
    asset,
    wallet,
    chainId: chainIds.localFork,
    engine: evm.engine,
    intent: {
      kind: 'deposit',
      amount0: quoteToken === evm.key.currency0 ? '100000000' : '0',
      amount1: quoteToken === evm.key.currency1 ? '100000000' : '0',
      slippageBps: 100,
    },
  }
  // Replay clock follows real fork blocks; no relaxed TTL, modified feed round, or fake receipt.
  const readOptions = async () => {
    const stamp = Number((await client.getBlock()).timestamp) * 1000
    return {
      client,
      admissions: evm.admissions[chainIds.localFork],
      monitor: db.impact,
      now: () => stamp,
      markets: async () => (await evm.markets()).markets,
    }
  }
  const ready = async (request: JourneyInput) => prepare(request, provider, await readOptions())
  const execute = async (plan: JourneyPlan) => {
    let hash: Hex | undefined
    for (const tx of plan.transactions) {
      assert(
        (await eligibility({ ...input, intent: plan.intent }, await readOptions())).ok,
        'pre-signature recheck failed',
      )
      assert.equal(tx.chainId, chainIds.localFork)
      if (tx.decode.function === 'approve')
        assert.equal(
          tx.decode.args[1],
          quoteToken === evm.key.currency0
            ? input.intent.kind === 'deposit' && input.intent.amount0
            : input.intent.kind === 'deposit' && input.intent.amount1,
        )
      hash = await evm.investor.sendTransaction({
        chain: null,
        to: tx.to,
        data: tx.data,
        gas: tx.gas ? BigInt(tx.gas) : undefined,
        value: 0n,
      })
      await evm.receipt(hash)
    }
    const result = await confirm(plan, hash!, client, db.impact)
    assert(result.ok, JSON.stringify(result))
    return result
  }
  const explanation = await explain(asset, false, provider, 'deposit', db.impact)
  assert(
    explanation.statements.length > 0 && explanation.statements.every((s) => s.sources.length > 0),
  )
  const deposit = await ready(input)
  assert(deposit.ok, JSON.stringify(deposit))
  assert.equal(deposit.plan.transactions.filter((t) => t.decode.function === 'approve').length, 1)
  const deposited = await execute(deposit.plan)
  assert(BigInt(deposited.shares!) >= BigInt(deposit.plan.quote.minShares))
  const shares = await client.readContract({
    address: evm.engine,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [wallet],
  })
  assert.equal(shares, BigInt(deposited.shares!))
  const withdrawal = await ready({
    ...input,
    intent: { kind: 'withdraw', shares: String(shares), recipient: wallet, slippageBps: 100 },
  })
  assert(withdrawal.ok, JSON.stringify(withdrawal))
  const withdrawn = await execute(withdrawal.plan)
  assert(BigInt(withdrawn.amount0!) >= BigInt(withdrawal.plan.quote.minAmount0))
  assert(BigInt(withdrawn.amount1!) >= BigInt(withdrawal.plan.quote.minAmount1))
  assert.equal(
    await client.readContract({
      address: evm.engine,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [wallet],
    }),
    0n,
  )
  console.log('Investor journey: exact approval, deposit and full withdrawal reconciled')
  const healthy = await monitor()
  assert.equal(healthy.run.findings.filter((f) => f.severity === 'critical').length, 0)
  const displaced = await evm.move((evm.quoteRaw * 106n) / 100n)
  const incident = await monitor()
  const finding = incident.persisted.find((f) => f.kind === 'pool_band' && f.status === 'open')
  assert(
    finding?.severity === 'critical' &&
      finding.reason === 'out_of_band' &&
      finding.route.includes('operator'),
  )
  const blocked = await ready(input)
  assert(!blocked.ok)
  assert.equal(blocked.eligibility.reason, notices.pool_band)
  assert.equal(blocked.eligibility.fixer, 'operator')
  assert.equal(blocked.transactions.length, 0)
  const restored = await evm.move(evm.quoteRaw)
  const recovered = await monitor()
  assert(recovered.persisted.some((f) => f.id === finding.id && f.status === 'resolved'))
  // Restore a finite investor balance after withdrawal fees before proving preparation is available again.
  await evm.fund(quoteToken as Address, wallet, 100_000000n)
  const resumed = await ready(input)
  assert(resumed.ok, JSON.stringify(resumed))
  console.log(
    'Monitoring: healthy → operator incident → preparation blocked → auto-resolved → preparation resumed',
  )
  return {
    explanation,
    deposit: { plan: deposit.plan, settlement: deposited },
    withdrawal: { plan: withdrawal.plan, settlement: withdrawn },
    timeline: {
      healthy,
      displaced,
      incident,
      blocked,
      restored,
      recovered,
      resumed: { digest: resumed.digest, transactions: resumed.plan.transactions },
    },
  }
}
