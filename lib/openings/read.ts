// Server-side read of one live market opening. Everything the page shows comes from the opening contract and its
// Paired events; nothing is estimated. Amounts are raw strings (USDC 6 dp, token 18 dp) so they survive JSON.
import { parseAbi, parseAbiItem, type Address, type PublicClient } from 'viem'

export const OPENING_ABI = parseAbi([
  'function phase() view returns (uint8)',
  'function cap() view returns (uint256)',
  'function total() view returns (uint256)',
  'function minFill() view returns (uint256)',
  'function walletCap() view returns (uint256)',
  'function teamTokens() view returns (uint256)',
  'function sqrtPriceX96() view returns (uint160)',
  'function closesAt() view returns (uint64)',
  'function unlocksAt() view returns (uint64)',
  'function lockSeconds() view returns (uint64)',
  'function engine() view returns (address)',
  'function token() view returns (address)',
  'function quote() view returns (address)',
  'function paid(address) view returns (uint256)',
  'function settled(address) view returns (bool)',
  'function communityShares() view returns (uint256)',
  'function team() view returns (address)',
  'function teamShares() view returns (uint256)',
  'function teamCommitted() view returns (bool)',
  'function teamSettled() view returns (bool)',
  'function claimTeam()',
  'function commit()',
  'function pair(uint256 amount) returns (uint256)',
  'function close()',
  'function claim()',
  'error WalletCapExceeded()', 'error CapReached()', 'error Closed()', 'error WrongPhase()', 'error NotClosable()',
  'error NothingToClaim()', 'error ZeroAmount()', 'error ExactTransferRequired()', 'error StillLocked()', 'error NotTeam()',
])
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)'])
const PAIRED = parseAbiItem('event Paired(address indexed backer, uint256 amount)')

/** On-chain phase order: Created, Committed, Pairing, Opened, Missed. */
export const PHASES = ['created', 'committed', 'pairing', 'opened', 'missed'] as const
export type OpeningPhaseLive = (typeof PHASES)[number]

export type OpeningLive = {
  ok: true
  block: number
  phase: OpeningPhaseLive
  opening: Address
  engine: Address
  token: Address
  quote: Address
  cap: string
  total: string
  minFill: string
  walletCap: string
  teamTokens: string
  /** The issuer's team: who put up the tokens, and where its settlement stands. */
  team: { address: Address; committed: boolean; settled: boolean; shares: string }
  sqrtPriceX96: string
  closesAt: number
  unlocksAt: number
  lockSeconds: number
  backers: number
  recent: { who: Address; amount: string }[]
  account: null | { paid: string; settled: boolean; usdc: string; allowance: string; shares: string; claimable: string }
}

/** Paired events from the deploy block, in chunks a public node accepts. */
async function pairedLogs(client: PublicClient, opening: Address, fromBlock: bigint, toBlock: bigint) {
  const out: { who: Address; amount: bigint; block: bigint; index: number }[] = []
  const STEP = 9_000n
  for (let from = fromBlock; from <= toBlock; from += STEP + 1n) {
    const to = from + STEP > toBlock ? toBlock : from + STEP
    const logs = await client.getLogs({ address: opening, event: PAIRED, fromBlock: from, toBlock: to })
    for (const l of logs) out.push({ who: l.args.backer!, amount: l.args.amount!, block: l.blockNumber!, index: l.logIndex! })
  }
  return out
}

export async function readOpening(client: PublicClient, opening: Address, deployBlock: bigint, account?: Address): Promise<OpeningLive> {
  const r = <T>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: opening, abi: OPENING_ABI, functionName: functionName as never, args: args as never }) as Promise<T>
  const block = await client.getBlockNumber()
  const [phase, cap, total, minFill, walletCap, teamTokens, sqrt, closesAt, unlocksAt, lockSeconds, engine, token, quote] = await Promise.all([
    r<number>('phase'), r<bigint>('cap'), r<bigint>('total'), r<bigint>('minFill'), r<bigint>('walletCap'), r<bigint>('teamTokens'),
    r<bigint>('sqrtPriceX96'), r<bigint>('closesAt'), r<bigint>('unlocksAt'), r<bigint>('lockSeconds'),
    r<Address>('engine'), r<Address>('token'), r<Address>('quote'),
  ])
  const [teamAddress, teamShares, teamCommitted, teamSettled] = await Promise.all([
    r<Address>('team'), r<bigint>('teamShares'), r<boolean>('teamCommitted'), r<boolean>('teamSettled'),
  ])
  const logs = await pairedLogs(client, opening, deployBlock, block)
  const backers = new Set(logs.map((l) => l.who.toLowerCase())).size
  const recent = logs.slice(-5).reverse().map((l) => ({ who: l.who, amount: l.amount.toString() }))

  let acct: OpeningLive['account'] = null
  if (account) {
    const [paid, settled, usdc, allowance, communityShares] = await Promise.all([
      r<bigint>('paid', [account]), r<boolean>('settled', [account]),
      client.readContract({ address: quote, abi: ERC20, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: quote, abi: ERC20, functionName: 'allowance', args: [account, opening] }),
      r<bigint>('communityShares'),
    ])
    const shares = engine === '0x0000000000000000000000000000000000000000' ? 0n
      : await client.readContract({ address: engine, abi: ERC20, functionName: 'balanceOf', args: [account] })
    const claimable = PHASES[phase] === 'opened' && !settled && total > 0n ? (communityShares * paid) / total : 0n
    acct = { paid: paid.toString(), settled, usdc: usdc.toString(), allowance: allowance.toString(), shares: shares.toString(), claimable: claimable.toString() }
  }

  return {
    ok: true, block: Number(block), phase: PHASES[phase] ?? 'created', opening, engine, token, quote,
    cap: cap.toString(), total: total.toString(), minFill: minFill.toString(), walletCap: walletCap.toString(),
    teamTokens: teamTokens.toString(),
    team: { address: teamAddress, committed: teamCommitted, settled: teamSettled, shares: teamShares.toString() },
    sqrtPriceX96: sqrt.toString(), closesAt: Number(closesAt), unlocksAt: Number(unlocksAt),
    lockSeconds: Number(lockSeconds), backers, recent, account: acct,
  }
}

/** USDC per whole token at the opening price (USDC 6 dp, token 18 dp). */
export function openingPrice(sqrtPriceX96: string, quote: string, token: string): number {
  const ratio = (Number(BigInt(sqrtPriceX96)) / 2 ** 96) ** 2 // raw token1 per raw token0
  const quoteIs0 = quote.toLowerCase() < token.toLowerCase()
  return quoteIs0 ? 1e12 / ratio : ratio * 1e12
}
