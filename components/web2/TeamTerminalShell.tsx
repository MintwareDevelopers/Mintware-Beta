'use client'

// TeamTerminalShell — the Team workspace of the shared AppShell: the org hub and the real `/app/org/[slug]/*`
// treasury render here. NAV hrefs resolve to the real org page once a wallet has an
// active org (Overview/Cards/Policy/Team & Roles). Allocation, Team Swap and Developers were illustrative-only
// with no real page behind them and were removed (2026-10-31); swapping lives in Personal → Swap.

import { AppShell, type ShellNavGroup, type ShellNavItem } from '@/components/web2/AppShell'
import { TeamGuard } from '@/components/web2/TeamGuard'
import { TeamOrgBar } from '@/components/web2/TeamOrgBar'
import { useTeamSession } from '@/components/web2/useTeamSession'
import { useActiveOrg } from '@/components/web2/useActiveOrg'
import { can, type Permission } from '@/lib/auth/rbac'

type NavItem = ShellNavItem & { perm?: Permission }

function buildNav(activeOrgSlug: string | null): { groups: { title?: string; items: NavItem[] }[] } {
  // Without an org there is nothing real to show yet: just the org hub and the way to create one. (The
  // illustrative /app/team/* screens were removed 2026-12-17.)
  if (!activeOrgSlug) return { groups: [{ items: [{ href: '/app/org', label: 'Your organizations', exact: true }, { href: '/app/org/new', label: 'Create an organization' }] }] }
  const org = (path: string) => `/app/org/${activeOrgSlug}${path ? `/${path}` : ''}`
  return {
    groups: [
      { items: [{ href: org(''), label: 'Overview', exact: true }] },
      { title: 'Treasury', items: [{ href: org('fund'), label: 'Treasury yield' }] },
      {
        title: 'Spend',
        items: [{ href: org('cards'), label: 'Cards & Spend' }, { href: org('pay'), label: 'Pay a vendor' }, { href: org('payroll'), label: 'Payroll' }, { href: org('activity'), label: 'Activity' }],
      },
      {
        title: 'Admin',
        items: [
          // The real page is "Treasury control" (multisig + role caps) — there is no approvals queue yet.
          { href: org('control'), label: 'Treasury controls', perm: 'spend:approve' },
          { href: org('roles'), label: 'Team & Roles', perm: 'roles:manage' },
        ],
      },
    ],
  }
}

export function TeamTerminalShell({ children }: { children: React.ReactNode }) {
  const { session } = useTeamSession()
  const { active } = useActiveOrg()

  // Only hide sections when enforcement is actually ON; otherwise keep the full showcase.
  const enforced = session?.enforced ?? false
  const role = session?.role ?? null
  const groups: ShellNavGroup[] = buildNav(active?.slug ?? null).groups
    .map((g) => ({ ...g, items: g.items.filter((n) => !n.perm || !enforced || can(role, n.perm)) }))
    .filter((g) => g.items.length > 0)

  return (
    <AppShell
      groups={groups}
      padded
      footer={
        <div className={`rounded-[14px] px-3.5 py-3 text-[12px] text-ink-mid leading-[1.45] ${active ? 'mw-raise-sm' : ''}`} style={active ? undefined : { background: '#E6ECFF' }}>
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--mw-peri-deep)' }}>
            <span className="w-[7px] h-[7px] rounded-full inline-block" style={{ background: active ? '#22A45D' : 'var(--mw-btn)' }} />{active ? 'Treasury' : 'Preview'}
          </span>
          <span className="block mt-1">{active ? `${active.name}: real treasury actions run here.` : 'Create an organization to get started.'}</span>
        </div>
      }
    >
      <TeamOrgBar />
      <TeamGuard>{children}</TeamGuard>
    </AppShell>
  )
}
