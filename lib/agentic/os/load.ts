// Who may open Mintware OS, and its data. Operators sign in with Privy exactly as for the console. On a developer's
// own computer, MINTWARE_OS_PREVIEW=true opens a read-only preview of the same journal with every action switched off.
import { cache } from 'react'
import { headers } from 'next/headers'
import { hostedConsoleAccess, type ConsoleDenial } from '../console/access'
import { isLocalHost } from '../local-review/session'
import { SupabaseOpsStore } from '../ops/supabase-store'
import { buildOs, type OsData } from './model'

export type OsAccess = { mode: 'live' } | { mode: 'preview' } | { mode: 'denied'; denied: ConsoleDenial }

export function previewAllowed(host: string | null, env: NodeJS.ProcessEnv = process.env) {
  return env.NODE_ENV === 'development' && env.MINTWARE_OS_PREVIEW === 'true' && isLocalHost(host)
}

export const osAccess = cache(async (): Promise<OsAccess> => {
  if (previewAllowed((await headers()).get('host'))) return { mode: 'preview' }
  const a = await hostedConsoleAccess()
  return a.session ? { mode: 'live' } : { mode: 'denied', denied: a.denied }
})

/** One bounded journal read per request, shared by the layout and the page. */
export const loadOs = cache(async (): Promise<OsData | null> => {
  try { return buildOs(await new SupabaseOpsStore().entries({ latestRuns: 100 })) } catch { return null }
})
