import { AppContainer } from '@/components/web2/AppShell'
import { ActivityList } from '@/components/earn/ActivityList'

export const metadata = { title: 'Activity · Mintware' }

export default function ActivityPage() {
  return <AppContainer><ActivityList /></AppContainer>
}
