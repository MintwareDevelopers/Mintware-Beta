import { createHash } from 'node:crypto'
import { dossier as base, now } from './fixtures'
import { OwnedLaunchPackageSchema } from '../../../lib/agentic/launch/types'
import { AssetVersionSchema } from '../../../lib/agentic/domain'
import type { LaunchFacts } from '../../../lib/agentic/launch/facts'
export { now }
export const reportText = 'SYNTHETIC appraisal report: land note valued at 100 USDC; quarterly valuation; 90-day redemption. Not a real asset.'
export const reportHash = `0x${createHash('sha256').update(reportText).digest('hex')}`
const field = (value:string) => ({status:'stated' as const,value,citations:[{sourceId:'appraisal-report',page:null,quote:reportText}],reason:'verified_quote' as const})
export const landPackage = OwnedLaunchPackageSchema.parse({
 version:'launch-v1',engineKind:'owned_pool',chainId:84532,
 asset:{chainId:84532,address:'0x1111111111111111111111111111111111111111',decimals:18},
 quote:{chainId:84532,address:'0x036cbd53842c5426634e7929541ec2318f3dcf7e',decimals:6},
 poolManager:'0x05e73354cfdd6745c338b50bcfdfa3aa6fa03408',
 permissions:{propertyToken:'0x1111111111111111111111111111111111111111',allowlistChecker:'0x2222222222222222222222222222222222222222',adapter:'create',factory:'create'},
 hookConfig:{coreBandTicks:500,specBandTicks:1500,maxStepTicks:500,minUpdateInterval:3600,maxAppraisalAge:8640000,coreFeePips:3000,specFeePips:10000,maxDriftTicksPerDay:1000,oracleGraceSecs:7776000},
 initialAppraisal:{priceQuoteAtomic:'100000000',observedAt:Date.parse(base.evidence[0].observedAt)/1000,reportHash,reportEvidenceId:'appraisal-report'},
 roles:{owner:'HUMAN_SUPPLIED',keeper:'HUMAN_SUPPLIED',guardian:'HUMAN_SUPPLIED'},
 caps:{principalCap:'100000000000',minimumInitialContribution:'1000000',maxPositionBps:8000,maxSpotMarkDeviationBps:2500},
 exitMode:'documented_redemption',lifecycleModule:'deploy:MintwareMarketLifecycleModule',executable:false,
})
export const policy = {kind:'appraisal',valuationCadenceSecs:90*86400,exitProcessingSecs:90*86400,volatilityClass:'medium',allowlistChecker:landPackage.permissions.allowlistChecker,reportEvidenceId:'appraisal-report',priceQuoteAtomic:landPackage.initialAppraisal.priceQuoteAtomic}
export const landDossier = AssetVersionSchema.parse({...structuredClone(base),assetId:'synthetic-land-note',token:landPackage.asset,instrument:'debt_claim',
 evidence:[...base.evidence,{...base.evidence[0],evidenceId:'appraisal-report',sourceId:'appraisal-report',contentHash:reportHash,locator:'fixture:synthetic-land-note-appraisal'}],
 dossier:{...base.dossier,claim:field('Synthetic secured land note claim'),backing:field('Synthetic land collateral'),eligibility:field('Issuer-run allowlist'),transferRestrictions:field('permissioned'),redemption:field('exit_processing_secs:7776000'),markOrNavSource:field(JSON.stringify(policy))},
})
export const landFacts:LaunchFacts={chainId:84532,block:'69975289',timestamp:now,tokens:[{...landPackage.asset,code:true},{...landPackage.quote,code:true}],poolManagerCode:true,feeds:[],permissions:{checker:landPackage.permissions.allowlistChecker,checkerCode:true}}
export const landRationale = 'SYNTHETIC medium-volatility land note: 500-tick core and 1500-tick speculative bands, with 0.3%/1% fees. A wider band permits more trading at worse prices. A 100-day maximum age fits the reviewed quarterly cadence plus less than 15%; a shorter age requires more frequent keeper work. A 90-day grace covers documented redemption processing, but a longer grace means a longer stale-price exit window. The keeper supplies appraisals, and a human supplies every role. A 100,000 USDC cap is experimental house policy, not measured market capacity.'
export const landGoldenCases = [
 {name:'synthetic permissioned land note',package:landPackage,dossier:landDossier,expected:[]},
 {name:'unknown legal claim',package:landPackage,dossier:{...landDossier,dossier:{...landDossier.dossier!,claim:{...landDossier.dossier!.claim,status:'unknown',value:null}}},expected:['claim_not_reviewed_stated']},
 {name:'annual appraisal with 30-day proposal',package:{...landPackage,hookConfig:{...landPackage.hookConfig,maxAppraisalAge:30*86400}},dossier:{...landDossier,dossier:{...landDossier.dossier!,markOrNavSource:field(JSON.stringify({...policy,valuationCadenceSecs:365*86400}))}},expected:['appraisal_age_cadence_mismatch']},
 {name:'freely transferable routes hookless',package:landPackage,dossier:{...landDossier,dossier:{...landDossier.dossier!,transferRestrictions:field('freely_transferable')}},expected:['requires_hookless_template']},
 {name:'lookalike property token',package:{...landPackage,asset:{...landPackage.asset,address:'0x3333333333333333333333333333333333333333'}},dossier:landDossier,expected:['dossier_token_identity_mismatch']},
]
