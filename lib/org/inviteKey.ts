import { createHmac, timingSafeEqual } from 'node:crypto'

// Server-only. An invite link carries `<member row id>.<key>`; only someone who was given the link can claim it.
// Knowing the org and the invited email is not enough. Rotating the service key voids unclaimed links.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function sign(inviteId: string): Buffer {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error('invite signing key unavailable')
  return createHmac('sha256', secret).update(`mintware-org-invite:v1:${inviteId.toLowerCase()}`).digest()
}

export const inviteKey = (inviteId: string) => `${inviteId}.${sign(inviteId).toString('hex')}`

/** The invite row id when the key is genuine, else null. */
export function inviteIdFromKey(key: unknown): string | null {
  if (typeof key !== 'string' || key.length > 200) return null
  const [id, mac, extra] = key.split('.')
  if (extra !== undefined || !UUID.test(id ?? '') || !/^[0-9a-f]{64}$/.test(mac ?? '')) return null
  return timingSafeEqual(Buffer.from(mac, 'hex'), sign(id)) ? id.toLowerCase() : null
}
