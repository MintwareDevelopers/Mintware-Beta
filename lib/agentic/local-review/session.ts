import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'

export const localActor = '0x000000000000000000000000000000000000beef'
export const localScope = { tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'martelinvest', version: 1 }
export const localDirectory = resolve('tmp/agentic-local-review')
export const sessionPath = resolve(localDirectory, 'session.json')
export const SessionSchema = z.object({ databaseUrl: z.string(), nonce: z.string().uuid(), pid: z.number().int().positive() }).strict()
export type LocalSession = z.infer<typeof SessionSchema>

/** Exact authority syntax: no forwarded-host trust, credentials, paths, DNS aliases or suffixes. */
export function isLocalHost(host: string | null | undefined): boolean {
  return typeof host === 'string' && /^(localhost|127\.0\.0\.1)(?::[1-9][0-9]{0,4})?$/.test(host)
    && (!host.includes(':') || Number(host.split(':')[1]) <= 65535)
}
export function localGuards(host: string | null | undefined, session: LocalSession, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== 'development' || env.AGENTIC_LOCAL_REVIEW !== 'true' || !isLocalHost(host)
    || env.AGENTIC_LOCAL_REVIEW_DATABASE_URL !== session.databaseUrl) return false
  try {
    const url = new URL(session.databaseUrl)
    return url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && !!url.port
      && url.pathname === '/postgres' && url.username === 'postgres' && !!url.password && !url.search && !url.hash
  } catch { return false }
}
/** Only the live launcher in this worktree can enable the seam. Never expose this file to the browser. */
export async function localReviewSession(host?: string | null): Promise<LocalSession | null> {
  if (typeof window !== 'undefined' || process.env.NODE_ENV !== 'development' || process.env.AGENTIC_LOCAL_REVIEW !== 'true' || !isLocalHost(host)) return null
  try {
    const session = SessionSchema.parse(JSON.parse(await readFile(sessionPath, 'utf8')))
    if (!localGuards(host, session)) return null
    process.kill(session.pid, 0)
    return session
  } catch { return null }
}
