import type { LocalAccount } from 'viem'
import { agenticChains } from '../chains'
import { decodedAction, type ReviewAction } from './action-model'

/** Testnet engines owned by a Privy server wallet: an operator's click in the console is the approval and the
 * server signs. A target is added here only by code review; nothing in a preparation or request can widen it. */
const PRIVY_TARGETS: Record<string, string> = {
  '46630:0xc5d44829a719fc4a87bd29a32839c4d92610d8d8': '0x18ae027cf105393bf9fe6a9f0d06a761d2a0663c',
}
const FUNCTIONS = ['deployLiquidity', 'allocateIdle']

/** The Privy wallet allowed to sign this action, or null when an external wallet must sign. */
export function privyWalletFor(action: ReviewAction): string | null {
  const p = action.transaction
  if (!p || action.manual || agenticChains[p.chainId]?.kind !== 'testnet') return null
  const wallet = PRIVY_TARGETS[`${p.chainId}:${p.to.toLowerCase()}`]
  if (!wallet || p.from.toLowerCase() !== wallet) return null
  try { return FUNCTIONS.includes(decodedAction(p).functionName) ? wallet : null } catch { return null }
}

/** Privy only: never falls back to a raw key, and refuses a configured wallet other than the reviewed one. */
export async function privyConsoleSigner(expected: string): Promise<LocalAccount> {
  const env = (name: string) => process.env[name]?.trim() ?? ''
  const appId = env('PRIVY_APP_ID'), secret = env('PRIVY_APP_SECRET'), authKey = env('GATEWAY_ORACLE_PRIVY_AUTH_KEY')
  const walletId = env('GATEWAY_ORACLE_PRIVY_WALLET_ID'), address = env('GATEWAY_ORACLE_PRIVY_ADDRESS')
  if (!appId || !secret || !authKey || !walletId || address.toLowerCase() !== expected.toLowerCase()) throw Error('privy_signer_unavailable')
  const { PrivyClient } = await import('@privy-io/server-auth')
  const { createViemAccount } = await import('@privy-io/server-auth/viem')
  const privy = new PrivyClient(appId, secret, { walletApi: { authorizationPrivateKey: authKey } })
  return createViemAccount({ walletId, address: address as `0x${string}`, privy: privy as unknown as Parameters<typeof createViemAccount>[0]['privy'] })
}
