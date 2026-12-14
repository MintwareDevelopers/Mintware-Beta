import { erc20Abi, type Address } from 'viem'
import { journeyChainEnabled } from '../chains'
import { marketAdmissions, type MarketAdmission } from '../admissions'
import { readAdmittedMarkets } from '../markets'
import { createCapabilityRegistry, type AdmittedMarket } from '../capabilities'
import type { AssetVersion } from '../domain'
import { IntentSchema, address, type Intent } from './intent'
import { engineAbi, journeyClient, type JourneyClient } from './client'
import { readImpact } from '../monitor/repository'
import { notices } from '../monitor/checks'
export type JourneyInput = {
  asset: AssetVersion
  chainId: number
  engine: Address
  wallet: Address
  intent: Intent
}
export type Observation = {
  block: string
  expiresAt: string
  tokens: [Address, Address]
  balances: [string, string]
  allowances: [string, string]
  shares: string
  owned: boolean
}
export type Eligibility =
  | { ok: false; reason: string; fixer: string }
  | { ok: true; observation: Observation; checks: Record<string, string> }
export type ReadOptions = {
  client?: JourneyClient
  now?: () => number
  markets?: (id: number) => Promise<AdmittedMarket[]>
  admissions?: readonly MarketAdmission[]
  monitor?: typeof readImpact
}
export async function eligibility(
  input: JourneyInput,
  options: ReadOptions = {},
): Promise<Eligibility> {
  const now = options.now ?? Date.now
  const start = now()
  const no = (reason: string, fixer = 'Investor: refresh or correct the request'): Eligibility => ({
    ok: false,
    reason,
    fixer,
  })
  if (!journeyChainEnabled(input.chainId))
    return no('mainnet_not_enabled', 'Mintware: testnet preparation only')
  if (input.asset.status !== 'published' || input.asset.issues?.some((i) => i.blocking))
    return no('asset_not_published', 'Issuer and reviewer: publish a verified dossier')
  if (
    input.asset.evidence.some(
      (e) =>
        !e.review ||
        Date.parse(e.review.reviewedAt) > start ||
        Date.parse(e.observedAt) > start ||
        Date.parse(e.expiresAt) <= start,
    )
  )
    return no('evidence_not_current', 'Issuer and reviewer: refresh the dossier evidence')
  const intent = IntentSchema.parse(input.intent)
  address.parse(input.wallet)
  address.parse(input.engine)
  const client = options.client ?? journeyClient(input.chainId)
  try {
    const admission = (options.admissions ?? marketAdmissions[input.chainId] ?? []).find(
      (a) => a.chainId === input.chainId && a.engine.toLowerCase() === input.engine.toLowerCase(),
    )
    const findings = await (options.monitor ?? readImpact)({
      tenantId: input.asset.tenantId,
      assetId: input.asset.assetId,
      chainId: input.chainId,
      engine: input.engine,
      wallet: input.wallet,
    })
    const critical = findings.find(
      (f) =>
        f.severity === 'critical' &&
        !(
          intent.kind === 'withdraw' &&
          admission?.kind === 'owned_pool' &&
          f.kind === 'appraisal' &&
          f.reason === 'appraisal_expired'
        ),
    )
    if (critical)
      return no(
        notices[critical.kind],
        critical.route.filter((r) => r !== 'investor_notice').join(' / '),
      )
    if ((await client.getChainId()) !== input.chainId) return no('chain_mismatch')
    const blockNumber = await client.getBlockNumber()
    const block = await client.getBlock({ blockNumber })
    if (
      Number(block.timestamp) * 1000 > start + 15000 ||
      start - Number(block.timestamp) * 1000 > 60000
    )
      return no('observation_expired')
    if (!admission) return no('market_not_admitted', 'Mintware: review market admission')
    const markets = await (
      options.markets ??
      ((id) =>
        readAdmittedMarkets(id, {
          operation: intent.kind,
          client: { ...client, getBlockNumber: async () => blockNumber },
        }))
    )(input.chainId)
    const registry = createCapabilityRegistry({
      readAssets: async () => [input.asset],
      readMarkets: async () => markets,
      now,
    })
    const cap = await registry.assess({
      tenantId: input.asset.tenantId,
      assetId: input.asset.assetId,
      assetVersion: input.asset.version,
      chainId: input.chainId,
      marketAddress: input.engine,
      operation: intent.kind === 'deposit' ? 'market_deposit' : 'market_withdraw',
    })
    if (cap.state !== 'eligible_for_planning')
      return no(
        cap.reason,
        cap.reason === 'market_paused'
          ? 'Market owner: unpause when safe'
          : 'Issuer / Mintware: resolve dossier or market verification',
      )
    if (cap.observedBlockNumber !== blockNumber.toString()) return no('observation_expired')
    const market = markets.find((m) => m.address.toLowerCase() === input.engine.toLowerCase())!
    const tokens: [Address, Address] = [market.currency0 as Address, market.currency1 as Address]
    const balances = await Promise.all(
      tokens.map((token) =>
        client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [input.wallet],
          blockNumber,
        }),
      ),
    )
    const allowances = await Promise.all(
      tokens.map((token) =>
        client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [input.wallet, input.engine],
          blockNumber,
        }),
      ),
    )
    const shares = await client.readContract({
      address: input.engine,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [input.wallet],
      blockNumber,
    })
    if (admission.kind === 'owned_pool' && intent.kind === 'deposit') {
      const adapter = await client.readContract({
        address: input.engine,
        abi: engineAbi,
        functionName: 'permissionsAdapter',
        blockNumber,
      })
      if (
        !(await client.readContract({
          address: adapter,
          abi: engineAbi,
          functionName: 'isAllowed',
          args: [input.wallet, '0x0002'],
          blockNumber,
        }))
      )
        return no(
          'not_allowlisted',
          `Issuer (${
            input.asset.dossier?.issuer.value ?? 'named in dossier'
          }): controls the allowlist`,
        )
    }
    if (
      intent.kind === 'deposit' &&
      [intent.amount0, intent.amount1].some((v, i) => BigInt(v) > balances[i])
    )
      return no('insufficient_balance', 'Investor: fund the wallet')
    if (intent.kind === 'withdraw' && BigInt(intent.shares) > shares)
      return no('insufficient_shares', 'Investor: reduce requested shares')
    const expiresAt = new Date(
      Math.min(
        start + 60000,
        Date.parse(cap.expiresAt),
        ...input.asset.evidence.map((e) => Date.parse(e.expiresAt)),
      ),
    ).toISOString()
    if (now() >= Date.parse(expiresAt)) return no('observation_expired')
    return {
      ok: true,
      observation: {
        block: blockNumber.toString(),
        expiresAt,
        tokens,
        balances: balances.map(String) as [string, string],
        allowances: allowances.map(String) as [string, string],
        shares: String(shares),
        owned: admission.kind === 'owned_pool',
      },
      checks: {
        actor_eligibility: 'passed',
        execution_authority: 'wallet signature required; exact approvals prepared',
        quote_and_capacity: 'pending simulation',
        fresh_preflight: 'passed at pinned block',
      },
    }
  } catch {
    return no('verification_unavailable', 'RPC operator / Mintware: restore verified reads')
  }
}
