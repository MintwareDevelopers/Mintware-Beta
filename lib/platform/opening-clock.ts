// Server-side read of an opening's dates, pinned to one block, for the deadlines check. Refuses to read a contract
// whose code differs from the reviewed deploy record, so a wrong address can never produce a reminder.
import { keccak256, parseAbi, type Address, type PublicClient } from 'viem'
import deployments from '@/config/deployments.json'
import type { OpeningClock } from './deadlines'

const ABI = parseAbi([
  'function phase() view returns (uint8)',
  'function closesAt() view returns (uint64)',
  'function unlocksAt() view returns (uint64)',
  'function cap() view returns (uint256)',
  'function total() view returns (uint256)',
  'function teamSettled() view returns (bool)',
])
const PHASES = ['created', 'committed', 'pairing', 'opened', 'missed'] as const

/** Reviewed openings: address → runtime code hash, from config/deployments.json only. */
const REVIEWED = new Map(
  Object.entries(deployments.testnet['base-sepolia'])
    .filter(([k]) => /^MarketOpening_.*_Opening$/.test(k))
    .map(([, v]) => [(v as { address: string }).address.toLowerCase(), (v as { runtimeCodeHash: string }).runtimeCodeHash.toLowerCase()]),
)

export async function openingClock(client: Pick<PublicClient, 'getChainId' | 'getBlock' | 'getCode' | 'readContract'>, opening: Address, fork = false) {
  const expected = REVIEWED.get(opening.toLowerCase())
  if (!expected) throw Error('opening_not_reviewed')
  if ((await client.getChainId()) !== (fork ? 31337 : 84532)) throw Error('opening_chain_mismatch')
  const head = await client.getBlock()
  const code = await client.getCode({ address: opening, blockNumber: head.number })
  if (!code || keccak256(code).toLowerCase() !== expected) throw Error('opening_code_mismatch')
  const read = <T>(functionName: 'phase' | 'closesAt' | 'unlocksAt' | 'cap' | 'total' | 'teamSettled') =>
    client.readContract({ address: opening, abi: ABI, functionName, blockNumber: head.number }) as Promise<T>
  const [phase, closesAt, unlocksAt, cap, total, teamSettled] = await Promise.all([
    read<number>('phase'), read<bigint>('closesAt'), read<bigint>('unlocksAt'), read<bigint>('cap'), read<bigint>('total'), read<boolean>('teamSettled'),
  ])
  const clock: OpeningClock & { block: string; now: number } = {
    phase: PHASES[phase] ?? 'created', closesAt: Number(closesAt), unlocksAt: Number(unlocksAt),
    full: cap > 0n && total >= cap, teamSettled, block: String(head.number), now: Number(head.timestamp),
  }
  return clock
}
