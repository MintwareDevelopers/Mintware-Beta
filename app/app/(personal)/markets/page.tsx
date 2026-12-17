import { AppContainer } from '@/components/web2/AppShell'
import { MarketList } from '@/components/earn/MarketList'

// The app's home: the markets people can put money into today. Every "Launch app" lands here.
export const metadata = { title: 'Market · Mintware' }
export const dynamic = 'force-dynamic'

export default function MarketsPage() {
  return <AppContainer><MarketList /></AppContainer>
}
