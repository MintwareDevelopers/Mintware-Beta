import { z } from 'zod'
import { LiquidFeeConfigSchema } from './liquid'
import { TokenIdentitySchema } from '../domain'
import { OpeningLaunchPackageSchema, openingTerms } from './opening'
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(s => !/^0x0{40}$/i.test(s), 'Zero address').transform(s => s.toLowerCase())
const uint = z.number().int().positive().safe()
const amount = z.string().regex(/^[1-9][0-9]{0,77}$/).refine(s => BigInt(s) < 2n ** 256n)
export const HooklessLaunchPackageSchema = z.object({
  version: z.literal('launch-v1'), chainId: uint, engineKind: z.literal('hookless'),
  // Legacy engineKind identifies MarketEngine; poolMode selects its pool execution mode.
  poolMode: z.enum(['existing_third_party', 'liquid']).optional(),
  liquidConfig: LiquidFeeConfigSchema.optional(),
  asset: TokenIdentitySchema, quote: TokenIdentitySchema,
  currency0: address, currency1: address, poolManager: address,
  mark: z.object({ kind: z.literal('chainlink_usd_ratio'), choice: z.enum(['PAXG_USD_24_7','XAU_USD_MARKET_HOURS']),
    assetFeed: address, quoteFeed: address, maxAge: uint, sequencerFeed: address, gracePeriod: uint }).strict(),
  pool: z.object({ fee: uint.max(0x800000), tickSpacing: uint.max(32767),
    tickLower: z.number().int().min(-887272).max(887272), tickUpper: z.number().int().min(-887272).max(887272) }).strict(),
  principalCap: amount, minimumInitialContribution: amount,
  maxSpotMarkDeviationBps: uint.max(10000), maxPositionBps: uint.max(10000),
  recenterEdgeTicks: uint.max(8388607), maxRecenterTickMove: uint.max(8388607), recenterCooldown: uint,
  lifecycleModule: z.literal('deploy:MintwareMarketLifecycleModule'),
  owner: z.literal('HUMAN_SUPPLIED'), guardian: z.literal('HUMAN_SUPPLIED'),
  executable: z.literal(false),
}).strict()
export const OwnedLaunchPackageSchema = z.object({
  version: z.literal('launch-v1'), engineKind: z.literal('owned_pool'), chainId: uint,
  asset: TokenIdentitySchema, quote: TokenIdentitySchema, poolManager: address,
  permissions: z.object({ propertyToken: address, allowlistChecker: address,
    adapter: z.union([address, z.literal('create')]), factory: z.union([address, z.literal('create')]) }).strict(),
  hookConfig: z.object({ coreBandTicks: uint, specBandTicks: uint, maxStepTicks: uint,
    minUpdateInterval: z.number().int().min(0).max(4294967295), maxAppraisalAge: uint,
    coreFeePips: z.number().int().nonnegative(), specFeePips: z.number().int().nonnegative(),
    maxDriftTicksPerDay: uint, oracleGraceSecs: uint }).strict(),
  initialAppraisal: z.object({ priceQuoteAtomic: amount, observedAt: uint,
    reportHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/), reportEvidenceId: z.string().min(1) }).strict(),
  roles: z.object({ owner: z.literal('HUMAN_SUPPLIED'), keeper: z.literal('HUMAN_SUPPLIED'), guardian: z.literal('HUMAN_SUPPLIED') }).strict(),
  caps: z.object({ principalCap: amount, minimumInitialContribution: amount,
    maxPositionBps: uint.max(8000), maxSpotMarkDeviationBps: uint.max(2500) }).strict(),
  exitMode: z.enum(['documented_redemption','secondary_only']),
  lifecycleModule: z.literal('deploy:MintwareMarketLifecycleModule'), executable: z.literal(false),
}).strict()
export const LaunchPackageSchema = z.discriminatedUnion('engineKind', [HooklessLaunchPackageSchema, OwnedLaunchPackageSchema, OpeningLaunchPackageSchema])
export type OwnedLaunchPackage = z.infer<typeof OwnedLaunchPackageSchema>
export type LaunchPackage = z.infer<typeof LaunchPackageSchema>
export const LaunchProposalSchema = z.object({ package: LaunchPackageSchema, rationale: z.string().min(1).max(6000) }).strict()
export type LaunchProposal = z.infer<typeof LaunchProposalSchema>
/** Derived only after validation; unresolved deployment addresses cannot be supplied by a model. */
export function installerEnv(p: LaunchPackage) {
  if (p.engineKind === 'opening') return openingTerms(p)
  if (p.engineKind === 'owned_pool') return {
    RWA_OWNER: '<HUMAN_SUPPLIED>', RWA_GUARDIAN: '<HUMAN_SUPPLIED>',
    RWA_PROPERTY: p.permissions.propertyToken, RWA_CHECKER: p.permissions.allowlistChecker,
    RWA_FACTORY: p.permissions.factory === 'create' ? '0x0000000000000000000000000000000000000000' : p.permissions.factory,
    RWA_ADAPTER: p.permissions.adapter === 'create' ? '0x0000000000000000000000000000000000000000' : p.permissions.adapter,
    MARKET_LIFECYCLE_MODULE: '<DEPLOY_LIFECYCLE_MODULE>', RWA_APPRAISAL_TICK: '<DERIVE_FROM_PRICE_AND_DEPLOYED_ADAPTER_ORDER>',
    RWA_OBSERVED_AT: String(p.initialAppraisal.observedAt), RWA_REPORT_HASH: p.initialAppraisal.reportHash,
  }
  return {
    ...(p.poolMode === 'liquid' ? { MARKET_HOOK: '<MINE_LIQUID_HOOK>', MARKET_LIQUID_CONFIG: JSON.stringify(p.liquidConfig), MARKET_INSTALLER: 'T27 local rehearsal only; legacy installer cannot deploy this package' } : {}),
    DEPLOYER_PRIVATE_KEY: '<HUMAN_SUPPLIED_SIGNER>',
    MARKET_TEST_ONLY: 'true', MARKET_POOL_MANAGER: p.poolManager,
    MARKET_OWNER: '<HUMAN_SUPPLIED>', MARKET_GUARDIAN: '<HUMAN_SUPPLIED>',
    MARKET_CURRENCY0: p.currency0, MARKET_CURRENCY1: p.currency1, MARKET_QUOTE_ASSET: p.quote.address,
    MARKET_NONQUOTE_MARK: '<DEPLOY_CHAINLINK_RATIO_MARK>', MARKET_LIFECYCLE_MODULE: '<DEPLOY_LIFECYCLE_MODULE>',
    MARKET_CURRENCY0_ERC4626: '0x0000000000000000000000000000000000000000', MARKET_CURRENCY1_ERC4626: '0x0000000000000000000000000000000000000000',
    MARKET_POOL_FEE: String(p.pool.fee), MARKET_TICK_SPACING: String(p.pool.tickSpacing),
    MARKET_TICK_LOWER: String(p.pool.tickLower), MARKET_TICK_UPPER: String(p.pool.tickUpper),
    MARKET_PRINCIPAL_CAP: p.principalCap, MARKET_MIN_INITIAL_CONTRIBUTION: p.minimumInitialContribution,
    MARKET_MAX_MARK_AGE: String(p.mark.maxAge), MARKET_MAX_SPOT_MARK_DEVIATION_BPS: String(p.maxSpotMarkDeviationBps),
    MARKET_MAX_POSITION_BPS: String(p.maxPositionBps), MARKET_RECENTER_EDGE_TICKS: String(p.recenterEdgeTicks),
    MARKET_MAX_RECENTER_TICK_MOVE: String(p.maxRecenterTickMove), MARKET_RECENTER_COOLDOWN: String(p.recenterCooldown),
  }
}
