import rawPackage from '../../../contracts-v4/test/fork/AgenticPaxgBaseLaunch.json'
import { HooklessLaunchPackageSchema } from '../../../lib/agentic/launch/types'
import { fieldNames } from '../../../lib/agentic/dossier/schema'
import { AssetVersionSchema } from '../../../lib/agentic/domain'
import type { LaunchFacts } from '../../../lib/agentic/launch/facts'
export const now=1796913600
export const launchPackage=HooklessLaunchPackageSchema.parse(rawPackage)
const field=(value:string)=>({status:'stated' as const,value,citations:[{sourceId:'fixture',page:null,quote:value}],reason:'verified_quote' as const})
const fact={summary:'Synthetic reviewed golden case; not a production publication.',evidenceIds:['fixture']}
export const dossier=AssetVersionSchema.parse({tenantId:'00000000-0000-4000-8000-000000000001',assetId:'paxg-base-fixture',version:1,status:'published',token:launchPackage.asset,instrument:'allocated_asset',facts:{claim:fact,backing:fact,eligibility:fact,redemption:fact},review:{reviewerId:'fixture-reviewer',reviewedAt:'2026-12-10T11:00:00Z'},evidence:[{evidenceId:'fixture',sourceId:'fixture',contentHash:`0x${'1'.repeat(64)}`,locator:'https://evidence.invalid/launch-fixture',observedAt:'2026-12-10T10:00:00Z',expiresAt:'2026-12-11T10:00:00Z',visibility:'public',review:{reviewerId:'fixture-reviewer',reviewedAt:'2026-12-10T11:00:00Z'}}],dossier:Object.fromEntries(fieldNames.map(name=>[name,field(name==='transferRestrictions'?'freely_transferable':name==='markOrNavSource'?'PAXG_USD_24_7':name==='marketHours'?'24/7':'Fixture evidence')]))})
export const facts:LaunchFacts={chainId:8453,block:'68622085',timestamp:now,tokens:[{...launchPackage.asset,code:true},{...launchPackage.quote,code:true}],poolManagerCode:true,feeds:[
  {address:launchPackage.mark.assetFeed,description:'PAXG / USD',answer:'374467120000',decimals:8,startedAt:now-30,updatedAt:now-24},
  {address:launchPackage.mark.quoteFeed,description:'USDC / USD',answer:'99984343',decimals:8,startedAt:now-5541,updatedAt:now-5528},
  {address:launchPackage.mark.sequencerFeed,description:'L2 Sequencer Uptime Status Feed',answer:'0',decimals:0,startedAt:now-10000,updatedAt:now-100},
  {address:'0x5213ebb69743b85644dbb6e25cdf994afbb8cf31',description:'XAU / USD',answer:'376689000000',decimals:8,startedAt:now-20,updatedAt:now-5},
].map(f=>({...f,code:true,roundId:'1',answeredInRound:'1'}))}
export const rationale='PAXG/USD prices the traded token continuously; XAU/USD would close pricing on stale weekends and can differ from PAXG. The 10,000 USDC cap is an experimental house limit, not inferred executable depth. A 0.30% fee is a candidate pending measured Aerodrome/Pancake quotes; the ticket’s ~$1.8M depth is unverified and cannot justify capacity. Idle adapters avoid an unverified yield venue. Issuer freeze powers remain; freely transferable here means no ordinary participant allowlist, not absence of issuer controls.'
export const goldenCases=[
  {name:'PAXG Base',package:launchPackage,dossier,expected:[]},
  {name:'PAXG Robinhood unavailable',package:{...launchPackage,chainId:4663,asset:{...launchPackage.asset,chainId:4663},quote:{...launchPackage.quote,chainId:4663}},dossier:{...dossier,token:{...dossier.token,chainId:4663}},expected:['launch_chain_unsupported']},
  {name:'Robinhood lookalike PAXG',package:{...launchPackage,chainId:4663,asset:{...launchPackage.asset,chainId:4663,address:'0x1111111111111111111111111111111111111111'}},dossier,expected:['dossier_token_identity_mismatch','launch_chain_unsupported']},
  {name:'permissioned requires owned pool',package:launchPackage,dossier:{...dossier,dossier:{...dossier.dossier!,transferRestrictions:field('permissioned')}},expected:['requires_owned_pool_template']},
]
