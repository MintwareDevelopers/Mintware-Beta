import { blankPosition } from '@/lib/agentic/capital/read'
import { cardPositions } from '@/lib/agentic/capital/earn'
import { fixture as cardFixture } from '../cardops/fixtures'
import type { Position, Snapshot } from '@/lib/agentic/capital/types'
export const wallet = '0x9c646C48a302f4725450669f1218d3FDb3e933AD'
export const token = '0x036cbd53842c5426634e7929541ec2318f3dcf7e'
export function fixture(overrides: Partial<Position> = {}): Snapshot {
  return { label: 'Testnet only', wallet, blocks: { '84532': { number: '123', hash: `0x${'a'.repeat(64)}`, timestamp: 1800000000 } }, unavailable: [], excluded: [], positions: [{ ...blankPosition('lp', 84532, `0x${'1'.repeat(40)}`, '123'), kind: 'market', shares: '100', value: { token, decimals: 6, amount: '1000000' }, activity: 'deployed', source: 'trading_fees', range: { lower: -10, upper: 10, tick: 0 }, balances: [{ token, decimals: 6, cash: '20', idle: '30', deployed: '950000' }], monitoring: 'available', exit: { status: 'simulated', burned: '100', amounts: [{ token, decimals: 6, amount: '999000' }], partial: false, reason: null }, ...overrides }] }
}
export const scenarios: { name: string; snapshot: Snapshot; contains: string }[] = [
  { name: 'deployed LP', snapshot: fixture(), contains: 'In the pool earning trading fees' },
  { name: 'out of range', snapshot: fixture({ activity: 'out_of_range', source: 'none' }), contains: 'outside the active range' },
  { name: 'RWA trading disabled', snapshot: fixture({ kind: 'rwa', activity: 'trading_disabled', source: 'none', transferable: false }), contains: 'trading disabled' },
  { name: 'price deviation', snapshot: fixture({ activity: 'price_stopped' }), contains: 'Stopped: price off mark' },
  { name: 'idle only', snapshot: fixture({ activity: 'idle', source: 'none' }), contains: 'Held idle, earning nothing' },
  { name: 'RWA grace', snapshot: fixture({ kind: 'rwa', transferable: false, appraisal: { fresh: false, ready: true, observedAt: 1799990000, exitDeadline: 1800001000 } }), contains: 'open until Unix time 1800001000' },
  { name: 'RWA expired', snapshot: fixture({ kind: 'rwa', transferable: false, value: null, appraisal: { fresh: false, ready: false, observedAt: 1700000000, exitDeadline: 1700001000 }, exit: { status: 'unavailable', burned: null, amounts: [], partial: false, reason: 'withdraw_call_failed' } }), contains: 'contact the issuer' },
  { name: 'Earn no source', snapshot: { ...fixture(), positions: cardPositions(cardFixture()).slice(0, 1) }, contains: 'no verified live yield source' },
  { name: 'card near target', snapshot: { ...fixture(), positions: cardPositions(cardFixture()).slice(1) }, contains: 'Card target:' },
  { name: 'empty wallet', snapshot: { ...fixture(), positions: [] }, contains: 'No positions found' },
  { name: 'paused engine', snapshot: fixture({ activity: 'paused' }), contains: 'engine pause alone does not block' },
  { name: 'partial payout', snapshot: fixture({ exit: { status: 'simulated', burned: '50', amounts: [{ token, decimals: 6, amount: '499000' }], partial: true, reason: null } }), contains: 'some shares remain' },
  { name: 'missing inbox', snapshot: fixture({ monitoring: 'unavailable' }), contains: 'blockers may be missing' },
  { name: 'unknown NAV', snapshot: fixture({ value: null }), contains: 'marked value unavailable' },
  { name: 'unknown fees', snapshot: fixture(), contains: 'no zero total is inferred' },
  { name: 'wallet cash', snapshot: fixture({ kind: 'wallet', activity: 'wallet', source: 'none' }), contains: 'wallet, earning nothing' },
  { name: 'chain failure', snapshot: { ...fixture(), positions: [], unavailable: [{ id: '84532', reason: 'chain_snapshot_unavailable' }] }, contains: 'some reads are unavailable' },
  { name: 'adapter dependent', snapshot: fixture({ kind: 'earn', source: 'unverified_adapter', activity: 'no_source', liquidity: { cash: '10', adapterAvailable: '20', adapterDependent: '999990' } }), contains: 'your value depending on the adapter: 999990' },
]
