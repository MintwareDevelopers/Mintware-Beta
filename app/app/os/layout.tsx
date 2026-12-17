import { notFound } from 'next/navigation'
import { ConsoleSignIn } from '@/app/app/agentic/console/sign-in'
import { OsShell } from '@/components/os/OsShell'
import { loadOs, osAccess } from '@/lib/agentic/os/load'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Mintware OS', robots: { index: false } }

export default async function OsLayout({ children }: { children: React.ReactNode }) {
  const access = await osAccess()
  if (access.mode === 'denied') {
    if (access.denied === 'off') notFound()
    return <ConsoleSignIn denied={access.denied} />
  }
  const data = await loadOs()
  return <OsShell preview={access.mode === 'preview'} needs={data?.needsYou.length ?? null}>{children}</OsShell>
}
