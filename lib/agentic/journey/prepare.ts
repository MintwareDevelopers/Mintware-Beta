export { prepareWrapperExit } from './redemption'
import { engineWithdrawGas } from '@/lib/marketEngine/gas'
import { encodeFunctionData, erc20Abi } from 'viem'
import { digest } from '../launch/artifact'
import { IntentSchema, address } from './intent'
import { eligibility, type JourneyInput, type ReadOptions } from './eligibility'
import { engineAbi, journeyClient } from './client'
import { quote } from './quote'
import { explain, type JourneyProvider } from './explain'
export type UnsignedTransaction = {
  chainId: number
  to: `0x${string}`
  data: `0x${string}`
  value: '0'
  gas?: string
  decode: { function: string; args: string[] }
}
export async function prepare(
  input: JourneyInput,
  provider: JourneyProvider,
  options: ReadOptions = {},
) {
  input = {
    ...input,
    wallet: address.parse(input.wallet),
    engine: address.parse(input.engine),
    intent: IntentSchema.parse(input.intent),
  }
  const eligible = await eligibility(input, options)
  if (!eligible.ok) return { ok: false as const, eligibility: eligible, transactions: [] }
  const explanation = await explain(
    input.asset,
    eligible.observation.owned,
    provider,
    input.intent.kind,
    options.monitor,
  )
  const client = options.client ?? journeyClient(input.chainId)
  let quoted
  try {
    quoted = await quote(input, eligible.observation, client)
  } catch {
    return {
      ok: false as const,
      eligibility: {
        ok: false as const,
        reason: 'quote_unavailable',
        fixer: 'Market operator: inspect simulation, capacity or RPC support',
      },
      transactions: [],
    }
  }
  if (quoted.method === 'nav_estimate')
    return {
      ok: false as const,
      eligibility: {
        ok: false as const,
        reason: 'quote_unavailable',
        fixer: 'RPC operator: enable simulation; NAV estimate does not prove capacity',
      },
      estimate: quoted,
      transactions: [],
    }
  const now = (options.now ?? Date.now)()
  if (now >= Date.parse(eligible.observation.expiresAt))
    return {
      ok: false as const,
      eligibility: {
        ok: false as const,
        reason: 'observation_expired',
        fixer: 'Investor: refresh preparation',
      },
      transactions: [],
    }
  const transactions: UnsignedTransaction[] = []
  if (input.intent.kind === 'deposit') {
    for (const [i, amount] of [input.intent.amount0, input.intent.amount1].entries())
      if (BigInt(amount) > BigInt(eligible.observation.allowances[i]))
        transactions.push({
          chainId: input.chainId,
          to: eligible.observation.tokens[i],
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'approve',
            args: [input.engine, BigInt(amount)],
          }),
          value: '0',
          decode: { function: 'approve', args: [input.engine, amount] },
        })
    const args = [input.intent.amount0, input.intent.amount1, quoted.minShares]
    transactions.push({
      chainId: input.chainId,
      to: input.engine,
      data: encodeFunctionData({
        abi: engineAbi,
        functionName: 'deposit',
        args: [BigInt(args[0]), BigInt(args[1]), BigInt(args[2])],
      }),
      value: '0',
      decode: { function: 'deposit', args },
    })
  } else {
    const args = [input.intent.shares, input.intent.recipient, quoted.minAmount0, quoted.minAmount1]
    let gas: bigint
    try {
      gas = engineWithdrawGas(await client.estimateContractGas({
        address: input.engine, abi: engineAbi, account: input.wallet,
        functionName: 'withdraw',
        args: [BigInt(args[0]), input.intent.recipient, BigInt(args[2]), BigInt(args[3])],
        blockNumber: BigInt(eligible.observation.block),
      }))
    } catch {
      return {
        ok: false as const,
        eligibility: {
          ok: false as const,
          reason: 'quote_unavailable',
          fixer: 'Market operator: inspect simulation, capacity or RPC support',
        },
        transactions: [],
      }
    }
    transactions.push({
      chainId: input.chainId,
      to: input.engine,
      data: encodeFunctionData({
        abi: engineAbi,
        functionName: 'withdraw',
        args: [BigInt(args[0]), input.intent.recipient, BigInt(args[2]), BigInt(args[3])],
      }),
      value: '0',
      gas: String(gas),
      decode: { function: 'withdraw', args },
    })
  }
  const plan = {
    tenantId: input.asset.tenantId,
    assetId: input.asset.assetId,
    assetVersion: input.asset.version,
    dossierDigest: digest(input.asset),
    chainId: input.chainId,
    wallet: input.wallet,
    engine: input.engine,
    intent: input.intent,
    block: eligible.observation.block,
    createdAt: new Date(now).toISOString(),
    expiresAt: eligible.observation.expiresAt,
    transactions,
    quote: quoted,
    explanation,
    eligibility: {
      ...eligible,
      checks: { ...eligible.checks, quote_and_capacity: 'passed: pinned eth_call' },
    },
  }
  return { ok: true as const, plan, digest: digest(plan) }
}
export type JourneyPlan = Extract<Awaited<ReturnType<typeof prepare>>, { ok: true }>['plan']
