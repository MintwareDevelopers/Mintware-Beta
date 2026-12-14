import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launchPackage } from '../../../evals/agentic/launch/fixtures'
import { replayDossier, launch } from './dossier'
import { deploy, launchFacts } from './evm'
import { database, json, startFork } from './runtime'
import { story, demoMonitor } from './story'
import { writeBundle } from '../mcp/bundle'

type DemoSession = {
  evm: Awaited<ReturnType<typeof deploy>>
  bundleDir: string
  monitor: ReturnType<typeof demoMonitor>
}
export async function runDemo(
  rpc: string,
  out = join('tmp/agentic-demo', new Date().toISOString().replaceAll(':', '-')),
  inspect?: (session: DemoSession) => Promise<void>,
) {
  assert(rpc, 'BASE_RPC_URL is required; used only as anvil’s read-only fork source')
  await mkdir(out, { recursive: true })
  const report: Record<string, unknown> = {
    status: 'running',
    localOnly: true,
    modelCostMicrousd: 0,
    forkBlock: 68622085,
    limitations:
      'Local fork with seeded balances and public development keys; recorded model outputs; fixture reviewer decisions and publication, not a live issuer or reviewer; unaudited contracts and testnet-era code; no real users. Recorded Ethereum dossier is rebound to independently checked Base identity. This does not prove mainnet safety, current document accuracy, semantic completeness, economic depth or authenticated UI behavior.',
  }
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  let db: Awaited<ReturnType<typeof database>> | undefined
  const priorMonitor = process.env.AGENTIC_MONITOR_ENABLED
  // Explicit database injection is used for eligibility/confirmation/explanation; never contact an ambient Supabase.
  process.env.AGENTIC_MONITOR_ENABLED = 'false'
  let interrupted = false
  const controller = new AbortController()
  const interrupt = () => {
    interrupted = true
    controller.abort()
    void fork?.close()
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    fork = await startFork(rpc, 68622085, controller.signal)
    if (interrupted) throw Error('Demo interrupted')
    report.fork = { url: fork.url, pid: fork.pid, chainId: await fork.client.getChainId() }
    console.log('Fork: local anvil ready at pinned block')
    const now = Number((await fork.client.getBlock()).timestamp)
    const dossier = await replayDossier(now)
    report.dossier = dossier.evidence
    console.log(
      `Dossier: ${dossier.evidence.shown.length} facts shown; ${dossier.evidence.coverage.shown}/${dossier.evidence.coverage.total} required categories shown`,
    )
    const facts = await launchFacts(fork, launchPackage)
    report.launch = await launch(dossier.asset, facts, now)
    report.verifiedAddresses = facts
    console.log(
      'Launch: fixture proposal validated; 25-hour and weekend-gold rules checked; fixture review recorded',
    )
    db = await database(dossier.asset.tenantId)
    if (interrupted) throw Error('Demo interrupted')
    const evm = await deploy(fork, launchPackage)
    report.deployment = evm.verification
    console.log('Deploy: package parameters verified; liquidity seeded; local admission isolated')
    const result = await story(evm, db, dossier.localAsset, launchPackage.maxSpotMarkDeviationBps)
    await writeBundle(join(out, 'mcp'), {
      label: 'T10 local fork fixture; RPC and monitoring available only while demo is running.',
      assets: [{ name: 'Pax Gold', symbol: 'PAXG', asset: dossier.localAsset }],
      chains: [
        {
          chainId: evm.chain.chainId,
          rpcUrl: evm.chain.rpcUrl,
          marketTrust: evm.chain.marketTrust,
        },
      ],
      admissions: Object.values(evm.admissions).flat(),
      monitorDatabaseUrl: db.databaseUrl,
    })
    await inspect?.({
      evm,
      bundleDir: join(out, 'mcp'),
      monitor: demoMonitor(evm, db, dossier.localAsset, launchPackage.maxSpotMarkDeviationBps),
    })
    report.journey = result
    report.transactions = evm.hashes
    report.status = 'passed'
    const sentences = result.explanation.statements
      .map(
        (s) =>
          `- ${s.text}\n  Source: ${s.sources
            .map((c) => `“${c.value?.replace(/\s+/g, ' ')}”`)
            .join(' ')}`,
      )
      .join('\n')
    const markdown =
      `# PAXG local demo\n\nAll seven stages passed using a local Base fork at block 68622085. No paid model calls.\n\n` +
      `The recorded dossier and two extractions were reverified; recorded test decisions were reapplied. ${dossier.evidence.shown.length} facts shown; ${dossier.evidence.coverage.shown}/${dossier.evidence.coverage.total} required categories shown (${dossier.evidence.coverage.confirmedAbsent} confirmed absent). Withheld items and reasons are in report.json.\n\n` +
      `The fixture launch package passed the 25-hour age policy and weekend-gold rejection checks. Deployed engine ${evm.engine} and mark ${evm.mark} were checked against that exact package; a separate local wallet seeded liquidity.\n\n` +
      `The investor signed an exact USDC approval, deposited and withdrew. Confirmed shares and amounts met the plan minimums.\n\n## Investor-facing facts\n\n${sentences}\n\n` +
      `## Incident timeline\n\nHealthy → a separate arbitrageur moved the pool outside its ${
        launchPackage.maxSpotMarkDeviationBps / 100
      }% band → critical out_of_band routed to operator → deposit preparation refused with no transactions → arbitrageur restored the price → the same Postgres finding auto-resolved → preparation succeeded.\n\n` +
      `Local deposit: ${result.deposit.settlement.hash}. Local withdrawal: ${result.withdrawal.settlement.hash}. All local transaction hashes and pinned observations are in report.json.\n\n## What this does not prove\n\n${report.limitations}\n`
    await writeFile(join(out, 'report.md'), markdown)
  } catch (error) {
    report.status = 'failed'
    report.error = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    const cleanup = await Promise.allSettled([db?.close(), fork?.close()])
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    if (priorMonitor === undefined) delete process.env.AGENTIC_MONITOR_ENABLED
    else process.env.AGENTIC_MONITOR_ENABLED = priorMonitor
    report.anvilStopped = cleanup[1].status === 'fulfilled'
    report.postgresStopped = cleanup[0].status === 'fulfilled'
    const failed = cleanup.find((r) => r.status === 'rejected')
    if (failed?.status === 'rejected') {
      report.status = 'failed'
      report.cleanupError = String(failed.reason)
    }
    await writeFile(join(out, 'report.json'), json(report) + '\n')
    if (report.status === 'failed')
      await writeFile(
        join(out, 'report.md'),
        `# PAXG demo did not complete\n\n${
          report.cleanupError ?? report.error
        }\n\nNo successful end-to-end result is claimed. Stage evidence is in report.json.\n`,
      )
    if (failed?.status === 'rejected') throw Error(`Demo cleanup failed: ${failed.reason}`)
  }
  console.log(`Report: ${out}/report.md and report.json; anvil and Postgres stopped`)
  return report
}
