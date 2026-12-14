import { OnboardingClient } from './OnboardingClient'
export default async function Page({params}: {params: Promise<{assetId: string}>}) {
  const {assetId} = await params
  return <OnboardingClient assetId={assetId}/>
}
