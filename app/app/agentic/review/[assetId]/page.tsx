import { headers } from 'next/headers'
import { localReviewSession, localScope } from '@/lib/agentic/local-review/session'
import ReviewClient from './ReviewClient'

export default async function ReviewPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params
  const session = await localReviewSession((await headers()).get('host'))
  return <ReviewClient assetId={assetId} local={session && assetId === localScope.assetId ? localScope : null}/>
}
