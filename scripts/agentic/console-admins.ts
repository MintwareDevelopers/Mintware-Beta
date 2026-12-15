import { pathToFileURL } from 'node:url'
import { activeRole, type MintwareOrgMeta } from '../../lib/auth/rbac'

export const HELP = `Usage: pnpm exec tsx scripts/agentic/console-admins.ts [--help]
Reads PRIVY_APP_ID and PRIVY_APP_SECRET from the operator environment; never loads .env files.
Read-only: pages through Privy's users API and prints counts and wallet suffixes only.
The hosted console requires a verified Privy session with activeRole === 'admin'.
Owner: update the user's Privy custom metadata through the trusted server-side Privy
setCustomMetadata API, preserving other metadata and existing org memberships:
{"activeOrgId":"org_id","memberships":[{"orgId":"org_id","role":"admin"}]}
This is the MintwareOrgMeta shape in lib/auth/rbac.ts consumed by lib/auth/session.ts.
Set the chosen membership's role to admin and select that org with activeOrgId.
A sole membership also works without activeOrgId; multiple memberships require a selection.
A top-level role or admin membership in an inactive org does not grant access.
Admins without a linked wallet are shown as (no linked wallet).`

type User = {
  custom_metadata?: MintwareOrgMeta
  linked_accounts?: Array<{ type?: string; address?: string }>
}

export async function consoleAdmins(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  write: (line: string) => void,
): Promise<number> {
  const appId = env.PRIVY_APP_ID?.trim()
  const secret = env.PRIVY_APP_SECRET?.trim()
  if (!appId || !secret) return 1
  try {
    let scanned = 0
    const suffixes: string[] = []
    const cursors = new Set<string>()
    let cursor: string | null = null
    do {
      const url = new URL('https://auth.privy.io/api/v1/users')
      url.searchParams.set('limit', '100')
      if (cursor) url.searchParams.set('cursor', cursor)
      const response = await fetcher(url, {
        headers: { 'privy-app-id': appId, Authorization: `Basic ${Buffer.from(`${appId}:${secret}`).toString('base64')}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) return 1
      const page = await response.json() as { data: User[]; next_cursor: string | null }
      if (!Array.isArray(page.data) || !(page.next_cursor === null || typeof page.next_cursor === 'string')) return 1
      for (const user of page.data) {
        scanned++
        if (activeRole(user.custom_metadata) !== 'admin') continue
        const wallet = user.linked_accounts?.find((account) => account.type === 'wallet' || account.type === 'smart_wallet')
        // Restrict output characters and require >4 characters so a full address is never printed.
        const address = wallet?.address
        suffixes.push(typeof address === 'string' && address.length > 4 && /^[a-zA-Z0-9]+$/.test(address)
          ? `…${address.slice(-4)}` : '(no linked wallet)')
      }
      cursor = page.next_cursor
      if (cursor !== null) {
        if (!cursor || cursors.has(cursor)) return 1
        cursors.add(cursor)
      }
    } while (cursor !== null)
    write(`Total users scanned: ${scanned}`)
    write(`Admin users: ${suffixes.length}`)
    suffixes.forEach((suffix) => write(suffix))
    return 0
  } catch {
    // No raw errors, response bodies, partial reports, credentials, or user details.
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--help')) console.log(HELP)
  else process.exitCode = await consoleAdmins(process.env, fetch, console.log)
}
