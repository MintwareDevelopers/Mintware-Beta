import { expect, it } from 'vitest'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { agenticChains, chainIds } from './chains'
import { marketAdmissions } from './admissions'
import { readAdmittedMarketsWithReport } from './markets'
import { createCapabilityRegistry } from './capabilities'

// Opt-in public reads only. No environment-file loading, credentials, signer, or transaction code.
for (const chainId of [chainIds.baseSepolia, chainIds.robinhoodTestnet]) {
  const config = agenticChains[chainId]
  it.skipIf(!process.env[config.rpcEnvVar])(`live ${config.name}: own admission plans, other chain's engine does not`, async () => {
    const report = await readAdmittedMarketsWithReport(chainId)
    expect(report.rejected).toEqual([])
    expect(report.markets).toHaveLength(1)
    const market = report.markets[0]
    expect(market).toMatchObject({chainId,address:marketAdmissions[chainId][0].engine.toLowerCase(),paused:false})
    const now = Date.now()
    const review = {reviewerId:'live-read-fixture',reviewedAt:new Date(now-1000).toISOString()}
    // Synthetic published asset exercises the registry, not a statement of reviewed economic backing.
    const asset = {...fixture,token:{...fixture.token,chainId,address:market.currency0},review,
      evidence:fixture.evidence.map(e=>({...e,review,observedAt:new Date(now-2000).toISOString(),expiresAt:new Date(now+3600000).toISOString()}))}
    const registry = createCapabilityRegistry({readAssets:async()=>[asset]})
    const query={tenantId:asset.tenantId,assetId:asset.assetId,assetVersion:asset.version,chainId,marketAddress:market.address,operation:'market_deposit'}
    expect(await registry.assess(query)).toMatchObject({state:'eligible_for_planning',executable:false})
    const other = Object.values(marketAdmissions).flat().find(entry=>entry.chainId!==chainId)!
    expect(await registry.assess({...query,marketAddress:other.engine})).toMatchObject({reason:'market_not_admitted'})
    console.info(`${config.name}: block ${market.observedBlockNumber}, engine ${market.address}, version ${market.engineVersion}, eligible_for_planning`)
  }, 60_000)
}
