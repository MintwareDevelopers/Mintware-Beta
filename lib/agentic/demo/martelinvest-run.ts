import { writeEvidence } from '../evidence'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { erc20Abi, type Hex } from 'viem'
import { ForkUnavailable, json, startFork } from './runtime'
import { replayMartelinvest, martelDisclosures, changedMartelDocument } from './martelinvest'
import { deployMartelinvest } from './martelinvest-evm'
import { validateLaunch } from '../launch/validate'
import { chainIds } from '../chains'
import { AssetVersionSchema } from '../domain'
import { check, impacts, type StoredFinding } from '../monitor/checks'
import { prepare, type JourneyPlan } from '../journey/prepare'
import { eligibility, type JourneyInput } from '../journey/eligibility'
import { confirm } from '../journey/confirm'
import type { JourneyProvider } from '../journey/explain'

export async function runMartelinvest(
  rpc: string,
  out = `tmp/agentic-demo/martelinvest-${Date.now()}`
) {
  assert(rpc, 'BASE_SEPOLIA_RPC_URL is required; read-only anvil fork source')
  await mkdir(out, { recursive: true })
  const report: Record<string, unknown> = {
    status: 'running',
    localOnly: true,
    costMicrousd: 0,
    label: 'T13 answer-key-backed fixture decisions; no live reviewer approval',
    limitations:
      'Synthetic stand-in, not MIFT1. Preliminary circular, no claim of SEC qualification. No partner or issuer involvement. Local Base Sepolia testnet fork, seeded balances and development keys. No royalty or property economics implemented. In-memory monitor findings exercise routing and transaction gates, not durable Postgres task delivery.',
  }
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  const controller = new AbortController()
  const interrupt = () => {
    controller.abort()
    void fork?.close()
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    const dossier = await replayMartelinvest()
    report.identity = dossier.identity
    report.sentences = dossier.shown
    report.disclosures = martelDisclosures
    report.fixtureDecisions = dossier.decisions
    const refusal = validateLaunch(
      {},
      { identity: dossier.identity, token: null, dossier: dossier.dossier },
      {} as never
    )
    assert(!refusal.ok && refusal.reasons.includes(dossier.identity.reason))
    report.realLaunchRefusal = refusal
    const change = await changedMartelDocument(
      dossier,
      chainIds.localFork,
      '0',
      Date.parse(dossier.source.fetchedAt) / 1000
    )
    report.documentChange = change
    console.log(
      'MartelInvest: source checks and fixture decisions replayed; real launch refused; changed source needs re-review.'
    )
    fork = await startFork(rpc, 70089821, controller.signal)
    report.fork = {
      sourceChainId: chainIds.baseSepolia,
      executionChainId: chainIds.localFork,
      block: 70089821,
      url: fork.url,
      pid: fork.pid,
    }
    const evm = await deployMartelinvest(fork, dossier)
    const { client } = evm
    report.launch = evm.launch
    report.validation = evm.validation
    report.deployment = evm.verification
    const asset = AssetVersionSchema.parse({
      ...evm.launch.asset,
      token: { ...evm.launch.asset.token, chainId: chainIds.localFork },
    })
    let findings: StoredFinding[] = []
    const impact = async (scope: Parameters<typeof impacts>[1], since?: number) =>
      impacts(findings, scope, since)
    const provider: JourneyProvider = {
      explain: async ({ composition }) => ({
        sections: [{ heading: 'Overview', items: composition!.facts.map((f) => f.factId) }],
      }),
    }
    const input: JourneyInput = {
      asset,
      chainId: chainIds.localFork,
      engine: evm.engine.address,
      wallet: evm.investor.account.address,
      intent: {
        kind: 'deposit',
        amount0: evm.propertyFirst ? '0' : '100000000',
        amount1: evm.propertyFirst ? '100000000' : '0',
        slippageBps: 100,
      },
    }
    const options = async (operation: 'deposit' | 'withdraw') => ({
      client,
      admissions: [evm.admission],
      monitor: impact,
      now: () => Date.now(),
      markets: async () => (await evm.markets(operation)).markets,
    })
    // Chain time, including the stale-appraisal scenario, is the execution clock.
    const ready = async (request: JourneyInput) => {
      const stamp = Number((await client.getBlock()).timestamp) * 1000
      return prepare(request, provider, {
        ...(await options(request.intent.kind)),
        now: () => stamp,
      })
    }
    const execute = async (request: JourneyInput, plan: JourneyPlan) => {
      let hash: Hex | undefined
      for (const tx of plan.transactions) {
        const stamp = Number((await client.getBlock()).timestamp) * 1000
        assert(
          (
            await eligibility(request, {
              ...(await options(request.intent.kind)),
              now: () => stamp,
            })
          ).ok
        )
        assert.equal(tx.chainId, chainIds.localFork)
        hash = await evm.investor.sendTransaction({
          chain: null,
          to: tx.to,
          data: tx.data,
          gas: tx.gas ? BigInt(tx.gas) : undefined,
          value: 0n,
        })
        await evm.receipt(hash)
      }
      assert(hash)
      const result = await confirm(plan, hash, client, impact)
      assert(result.ok, JSON.stringify(result))
      return result
    }
    await evm.fundQuote(input.wallet, 300_000000n)
    const deposit = await ready(input)
    assert(deposit.ok, JSON.stringify(deposit))
    const deposited = await execute(input, deposit.plan)
    const shares = await client.readContract({
      address: evm.engine.address,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [input.wallet],
    })
    assert.equal(shares, BigInt(deposited.shares!))
    const exit: JourneyInput = {
      ...input,
      intent: {
        kind: 'withdraw',
        shares: String(shares / 2n),
        recipient: input.wallet,
        slippageBps: 100,
      },
    }
    const withdrawal = await ready(exit)
    assert(withdrawal.ok, JSON.stringify(withdrawal))
    const withdrawn = await execute(exit, withdrawal.plan)
    const refused = await ready({ ...input, wallet: evm.outsider.account.address })
    assert(
      !refused.ok &&
        refused.eligibility.reason === 'not_allowlisted' &&
        refused.eligibility.fixer.startsWith('Issuer')
    )
    assert.equal(refused.transactions.length, 0)
    const p = evm.launch.package
    await client.request({
      method: 'evm_setNextBlockTimestamp' as never,
      params: [p.initialAppraisal.observedAt + p.hookConfig.maxAppraisalAge + 1] as never,
    })
    await client.request({ method: 'evm_mine' as never })
    const block = await client.getBlock()
    const observed = Number(await evm.read(evm.hook, 'observedAt'))
    const cfg = (await evm.read(evm.hook, 'config')) as readonly number[]
    const alerts = check({
      kind: 'appraisal',
      chainId: chainIds.localFork,
      blockNumber: String(block.number),
      observedAt: Number(block.timestamp),
      subject: {
        type: 'market',
        id: evm.engine.address,
        market: evm.engine.address,
        assets: [asset.assetId],
      },
      values: { appraisedAt: observed, maxAge: Number(cfg[4]), grace: Number(cfg[8]) },
    })
    assert(alerts[0].reason === 'appraisal_expired' && alerts[0].route.includes('issuer'))
    findings = alerts.map((a, i) => ({
      ...a,
      id: String(i),
      firstSeen: a.observedAt,
      lastSeen: a.observedAt,
      status: 'open',
    }))
    const blocked = await ready(input)
    assert(!blocked.ok && blocked.transactions.length === 0)
    const remaining = await client.readContract({
      address: evm.engine.address,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [input.wallet],
    })
    const graceExit: JourneyInput = {
      ...input,
      intent: {
        kind: 'withdraw',
        shares: String(remaining),
        recipient: input.wallet,
        slippageBps: 100,
      },
    }
    const exitPlan = await ready(graceExit)
    assert(exitPlan.ok, JSON.stringify(exitPlan))
    const exited = await execute(graceExit, exitPlan.plan)
    assert.equal(
      await client.readContract({
        address: evm.engine.address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [input.wallet],
      }),
      0n
    )
    report.journey = { deposited, withdrawn, refused, alerts, blocked, exited }
    report.explanations = [
      deposit.plan.explanation,
      withdrawal.plan.explanation,
      exitPlan.plan.explanation,
    ]
    assert.deepEqual(
      deposit.plan.explanation.statements.map((s) => s.text).sort(),
      dossier.shown.map((s) => s.text).sort()
    )
    report.transactions = evm.hashes
    const current = await client.getBlock()
    report.documentChange = await changedMartelDocument(
      dossier,
      chainIds.localFork,
      String(current.number),
      Number(current.timestamp)
    )
    report.status = 'passed'
  } catch (error) {
    report.status = error instanceof ForkUnavailable ? 'not run in sandbox' : 'failed'
    report.error = error instanceof Error ? error.message : String(error)
    if (!(error instanceof ForkUnavailable)) throw error
  } finally {
    try {
      await fork?.close()
      report.anvilStopped = true
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
      await writeFile(join(out, 'report.json'), json(report) + '\n')
      const status =
        report.status === 'passed'
          ? 'Local fork passed: allowlisted deposit and withdrawals confirmed; non-allowlisted deposit refused with issuer fixer; stale appraisal blocked new risk and permitted a simulated, confirmed exit within grace.'
          : `Execution: ${report.status}. ${
              report.error ?? ''
            } No successful fork journey is claimed.`
      const markdown = `# MartelInvest document / stand-in demo\n\n${status}\n\nReal MIFT1 launch refused: the documents do not name a token contract; identity cannot be verified. Source verification and answer-key-backed fixture decisions ran offline. All real reviewer decisions remain empty. Replacing the 2023 filing with the 2022 snapshot routes a reviewer finding and invalidates fixture decisions.\n\n## Investor disclosures\n\n${martelDisclosures
        .map((s) => `- ${s}`)
        .join(
          '\n'
        )}\n\nThe launch uses a synthetic 50 USDC mark, a 90-day quarterly approximation, 100-day maximum age and 7-day exit grace. Bands, caps and grace are experimental policy, not issuer promises. Full quoted sentences, decisions, hashes and stage evidence are in report.json and T13-handoff.md.\n\n## What this does not prove\n\n${
        report.limitations
      }\n`
      await writeFile(join(out, 'report.md'), markdown)
      await writeEvidence(
        `docs/agentic/demo-report-martelinvest-${new Date().toISOString().slice(0, 10)}.md`,
        markdown
      )
    }
  }
  console.log(`MartelInvest: ${report.status}; reports at ${out}; anvil stopped.`)
  return report
}
