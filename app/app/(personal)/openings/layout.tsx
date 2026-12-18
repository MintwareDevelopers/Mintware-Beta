import { AppContainer } from '@/components/web2/AppShell'

// /app/openings/* — market openings (team + community pair a new token). Not linked from the nav until an
// opening contract is on testnet; the only opening today is a labelled example.
export const metadata = { title: 'Mintware — Market opening', robots: { index: false, follow: false } }

export default function OpeningsLayout({ children }: { children: React.ReactNode }) {
  return <AppContainer>{children}</AppContainer>
}
