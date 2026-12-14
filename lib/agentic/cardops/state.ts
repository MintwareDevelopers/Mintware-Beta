import { EarnFeeSchema, readEarnFee } from './fees'
import { z } from 'zod'
import { erc20Abi, parseAbi, zeroAddress, keccak256, toBytes, type Address } from 'viem'
import { amount } from '../ops/policy'
import { rpcClient } from '../ops/state'
import { assertLocalForkRpc } from '../chains'
import { address, integer, policy } from './policy'
import { bufferTargetAtomic } from '@/lib/cards/bufferSizing'
export const abi = parseAbi([
  'function vault() view returns (address)',
  'function gateway() view returns (address)',
  'function asset() view returns (address)',
  'function adapter() view returns (address)',
  'function paused() view returns (bool)',
  'function bufferOf(address) view returns (address)',
  'function destinationOf(address) view returns (address)',
  'function proposedBuffer(address) view returns (address)',
  'function bufferEta(address) view returns (uint256)',
  'function hasRole(bytes32,address) view returns (bool)',
  'function userCap(address) view returns (uint256)',
  'function globalCap() view returns (uint256)',
  'function DEFAULT_REFILL_CAP() view returns (uint256)',
  'function userRefilled(address,uint256) view returns (uint256)',
  'function globalRefilled(uint256) view returns (uint256)',
  'function totalAssets() view returns (uint256)',
  'function maxWithdrawable() view returns (uint256)',
  'function refillDone(bytes32) view returns (bool)',
  'function refill(bytes32,address,uint256) returns (uint256)',
  'function deposit(uint256,address) returns (uint256)',
  'event Refilled(bytes32 indexed refillId,address indexed member,address indexed destination,uint256 assets,uint256 sharesBurned)',
])
export const ContextSchema = z
  .object({
    member: address,
    relayer: address,
    dbBalance: amount,
    expectedDestination: address,
    sizing: z
      .object({
        mean: amount,
        stdev: amount,
        sigmaPeriodSecs: integer.positive().max(2592000),
        leadTimeSecs: integer.positive().max(86400),
      })
      .strict(),
    settled: z
      .array(z.object({ id: z.string().min(1), amount: amount, at: integer }).strict())
      .max(5000),
    tunedThrough: integer,
  })
  .strict()
  .refine((s) => new Set(s.settled.map((x) => x.id)).size === s.settled.length, 'duplicate_settles')
export type Context = z.infer<typeof ContextSchema>
export const SnapshotSchema = z
  .object({
    chainId: integer.positive(),
    gateway: address,
    vault: address,
    asset: address,
    adapter: address,
    block: amount,
    blockHash: z.string().regex(/^0x[0-9a-f]{64}$/i),
    timestamp: integer.positive(),
    context: ContextSchema,
    buffer: address,
    destination: address,
    proposed: address,
    eta: amount,
    currentTarget: amount,
    balance: amount,
    shares: amount,
    earnAssets: amount,
    earnFee: EarnFeeSchema.nullable().optional(),
    totalAssets: amount,
    totalSupply: amount,
    vaultCash: amount,
    adapterLiquid: amount,
    liquid: amount,
    userCap: amount,
    globalCap: amount,
    userUsed: amount,
    globalUsed: amount,
    userRemaining: amount,
    globalRemaining: amount,
    resetAt: integer,
    refillsToday: integer,
    gatewayPaused: z.boolean(),
    vaultPaused: z.boolean(),
    relayerAuthorized: z.boolean(),
  })
  .strict()
export type Snapshot = z.infer<typeof SnapshotSchema>
export const redeemAssets = (shares: bigint, s: Snapshot) =>
  (shares * (BigInt(s.totalAssets) + 1n)) / (BigInt(s.totalSupply) + BigInt(s.earnFee?.pendingShares ?? 0) + 1000n)
export const assetShares = (assets: bigint, s: Snapshot) =>
  (assets * (BigInt(s.totalSupply) + BigInt(s.earnFee?.pendingShares ?? 0) + 1000n)) / (BigInt(s.totalAssets) + 1n)
/** All contract reads and event queries are pinned; DB/spend inputs are explicit fixtures. */
export async function readSnapshot(
  chainId: number,
  gateway: Address,
  vault: Address,
  context: Context,
  fork?: string,
): Promise<Snapshot> {
  if (chainId !== 84532) throw Error('base_sepolia_required')
  const client = rpcClient(
    fork
      ? assertLocalForkRpc(fork)
      : process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com',
  )
  if ((await client.getChainId()) !== (fork ? 31337 : chainId)) throw Error('rpc_chain_mismatch')
  const c = ContextSchema.parse(context)
  const block = await client.getBlock()
  const blockNumber = block.number
  const read = (at: Address, name: string, args: readonly unknown[] = []) =>
    client.readContract({
      address: at,
      abi: [...abi, ...erc20Abi],
      functionName: name as never,
      args: args as never,
      blockNumber,
    }) as Promise<unknown>
  const g = (name: string, args: readonly unknown[] = []) => read(gateway, name, args)
  const v = (name: string, args: readonly unknown[] = []) => read(vault, name, args)
  const earnFee = await readEarnFee(client, vault, blockNumber).catch(() => null)
  const day = block.timestamp / 86400n
  const [
    boundVault,
    boundGateway,
    asset,
    adapter,
    buffer,
    destination,
    proposed,
    eta,
    gatewayPaused,
    vaultPaused,
    relayerAuthorized,
    rawUser,
    rawGlobal,
    defaultCap,
    userUsed,
    globalUsed,
    shares,
    totalAssets,
    totalSupply,
  ] = await Promise.all([
    g('vault'),
    v('gateway'),
    v('asset'),
    v('adapter'),
    g('bufferOf', [c.member]),
    v('destinationOf', [c.member]),
    g('proposedBuffer', [c.member]),
    g('bufferEta', [c.member]),
    g('paused'),
    v('paused'),
    g('hasRole', [keccak256(toBytes('RELAYER_ROLE')), c.relayer]),
    g('userCap', [c.member]),
    g('globalCap'),
    g('DEFAULT_REFILL_CAP'),
    g('userRefilled', [c.member, day]),
    g('globalRefilled', [day]),
    v('balanceOf', [c.member]),
    v('totalAssets'),
    v('totalSupply'),
  ])
  if (
    String(boundVault).toLowerCase() !== vault.toLowerCase() ||
    String(boundGateway).toLowerCase() !== gateway.toLowerCase()
  )
    throw Error('gateway_vault_binding_mismatch')
  const [balance, vaultCash, adapterLiquid] = (await Promise.all([
    buffer === zeroAddress ? 0n : read(asset as Address, 'balanceOf', [buffer]),
    read(asset as Address, 'balanceOf', [vault]),
    read(adapter as Address, 'maxWithdrawable'),
  ])) as bigint[]
  // Find the first block in today's UTC bucket, then scan only that day for this member.
  let span = 50000n
  let lo = blockNumber > span ? blockNumber - span : 0n
  let hi = blockNumber
  while (lo > 0n && (await client.getBlock({ blockNumber: lo })).timestamp >= day * 86400n) {
    span *= 2n
    lo = blockNumber > span ? blockNumber - span : 0n
  }
  while (lo < hi) {
    const mid = (lo + hi) / 2n
    if ((await client.getBlock({ blockNumber: mid })).timestamp < day * 86400n) lo = mid + 1n
    else hi = mid
  }
  let refillsToday = 0
  for (let from = lo; from <= blockNumber; from += 10000n) {
    const logs = await client.getContractEvents({
      address: gateway,
      abi,
      eventName: 'Refilled',
      args: { member: c.member },
      fromBlock: from,
      toBlock: from + 9999n < blockNumber ? from + 9999n : blockNumber,
      strict: true,
    })
    refillsToday += logs.length
  }
  if ((await client.getBlock({ blockNumber })).hash !== block.hash) throw Error('snapshot_reorg')
  const userCap = BigInt(String(rawUser)) || BigInt(String(defaultCap))
  const globalCap = BigInt(String(rawGlobal)) || BigInt(String(defaultCap))
  const remaining = (cap: bigint, used: unknown) =>
    String(cap > BigInt(String(used)) ? cap - BigInt(String(used)) : 0n)
  const currentTarget = String(
    bufferTargetAtomic({
      meanDemandLeadTimeAtomic: BigInt(c.sizing.mean),
      demandStdevAtomic: BigInt(c.sizing.stdev),
      sigmaPeriodSecs: c.sizing.sigmaPeriodSecs,
      leadTimeSecs: c.sizing.leadTimeSecs,
      serviceLevelBps: policy.serviceLevelBps,
    }),
  )
  return SnapshotSchema.parse({
    currentTarget,
    chainId,
    gateway,
    vault,
    asset,
    adapter,
    block: String(blockNumber),
    blockHash: block.hash,
    timestamp: Number(block.timestamp),
    context: c,
    buffer,
    destination,
    proposed,
    eta: String(eta),
    balance: String(balance),
    shares: String(shares),
    earnFee,
    earnAssets: String(
      (BigInt(String(shares)) * (BigInt(String(totalAssets)) + 1n)) /
        (BigInt(String(totalSupply)) + BigInt(earnFee?.pendingShares ?? 0) + 1000n),
    ),
    totalAssets: String(totalAssets),
    totalSupply: String(totalSupply),
    vaultCash: String(vaultCash),
    adapterLiquid: String(adapterLiquid),
    liquid: String(vaultCash + adapterLiquid),
    userCap: String(userCap),
    globalCap: String(globalCap),
    userUsed: String(userUsed),
    globalUsed: String(globalUsed),
    userRemaining: remaining(userCap, userUsed),
    globalRemaining: remaining(globalCap, globalUsed),
    resetAt: Number((day + 1n) * 86400n),
    refillsToday,
    gatewayPaused,
    vaultPaused,
    relayerAuthorized,
  })
}
