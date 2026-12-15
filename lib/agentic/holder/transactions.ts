import { type Abi, type Address } from 'viem'
import { RWA_WRAPPER_ABI } from '@/lib/web3/artifacts/mintwareRwaWrapper'
import type { HolderListing } from './listing'
export type HolderAction = 'approve' | 'mint' | 'unwrap' | 'request' | 'claim'
/** The connected holder is always payer, controller, owner and receiver. No server signer. */
export function holderTransaction(listing: HolderListing, holder: Address, action: HolderAction, amount: bigint): {account: Address; chainId: number; address: Address; abi: Abi; functionName: string; args: readonly unknown[]} {
  if (amount <= 0n) throw Error('Enter an amount greater than zero.')
  const common = { account: holder, chainId: listing.chainId }
  if (action === 'approve') return { ...common, address: listing.underlying, abi: RWA_WRAPPER_ABI, functionName: 'approve' as const, args: [listing.address, amount] as const }
  const contract = { ...common, address: listing.address, abi: RWA_WRAPPER_ABI }
  if (action === 'mint') return { ...contract, functionName: 'mint' as const, args: [amount, holder] as const }
  if (action === 'request') return { ...contract, functionName: 'requestRedeem' as const, args: [amount, holder, holder] as const }
  return { ...contract, functionName: 'redeem' as const, args: [amount, holder, holder] as const }
}
export function holderError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/reject|denied.*user/i.test(text)) return 'You declined the wallet request. No action was completed.'
  if (/Frozen/i.test(text)) return 'This account is frozen by the issuer. Contact the issuer.'
  if (/Paused|issuer control/i.test(text)) return 'The issuer has paused this operation. Try again when it resumes.'
  if (/InsufficientBalance|exceeds balance/i.test(text)) return 'Insufficient token balance.'
  if (/Unauthorized|Ineligible|custody list/i.test(text)) return 'Your wallet is not admitted for this operation. Contact the issuer.'
  if (/BackingDeficit/i.test(text)) return 'Backing is insufficient for this operation. Contact the issuer.'
  if (/InvalidAmount/i.test(text)) return 'The available amount has changed. Refresh and try again.'
  return 'The operation could not be completed. Refresh chain state and check your wallet network before retrying.'
}
