// The keeper's signer: a dedicated Privy server wallet that holds no role on any contract, only test gas.
// Never a raw key, and never one of the owner or gateway seats.
import type { KeeperSigner } from './keeper'

/** Sending is on only when explicitly switched on and the dedicated keeper wallet is configured. */
export const keeperSendEnabled = (env: NodeJS.ProcessEnv = process.env) => env.AGENTIC_KEEPER_SEND?.trim() === 'true'

export async function privyKeeperSigner(env: NodeJS.ProcessEnv = process.env): Promise<KeeperSigner> {
  const get = (name: string) => env[name]?.trim() ?? ''
  const appId = get('PRIVY_APP_ID'), secret = get('PRIVY_APP_SECRET'), authKey = get('KEEPER_PRIVY_AUTH_KEY')
  const walletId = get('KEEPER_PRIVY_WALLET_ID'), address = get('KEEPER_PRIVY_ADDRESS')
  if (!appId || !secret || !walletId || !/^0x[0-9a-fA-F]{40}$/.test(address)) throw Error('keeper_signer_unavailable')
  // The keeper must not be a privileged seat: refuse the known owner and gateway wallets.
  const seats = [get('GATEWAY_ORACLE_PRIVY_ADDRESS'), get('ROOT_ORACLE_PRIVY_ADDRESS'), get('RWA_ORACLE_PRIVY_ADDRESS')].map((a) => a.toLowerCase()).filter(Boolean)
  if (seats.includes(address.toLowerCase())) throw Error('keeper_signer_is_privileged_seat')
  const { PrivyClient } = await import('@privy-io/server-auth')
  const { createViemAccount } = await import('@privy-io/server-auth/viem')
  const privy = new PrivyClient(appId, secret, authKey ? { walletApi: { authorizationPrivateKey: authKey } } : undefined)
  const account = await createViemAccount({ walletId, address: address as `0x${string}`, privy: privy as unknown as Parameters<typeof createViemAccount>[0]['privy'] })
  return { address: account.address, signTransaction: (tx) => account.signTransaction(tx as never) }
}
