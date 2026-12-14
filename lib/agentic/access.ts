import { localActor, localReviewSession } from './local-review/session'
import { verifyPrivySession } from '@/lib/auth/session'

/** Authentication only. Tenant membership and reviewer grants are checked in the database on every operation. */
export async function authenticateAssetActor(accessToken: string, wallet: string, requestHost?: string): Promise<string> {
  if (requestHost && await localReviewSession(requestHost)) return localActor
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet) || /^0x0{40}$/i.test(wallet)) throw new Error('Asset access denied')
  const session = await verifyPrivySession(accessToken)
  const actor = wallet.toLowerCase()
  if (!session?.walletAddresses?.includes(actor)) throw new Error('Asset access denied')
  return actor
}
