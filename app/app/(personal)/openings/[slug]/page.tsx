import { notFound } from 'next/navigation'
import { OpeningPage } from '@/components/openings/OpeningPage'
import { getOpening } from '@/lib/openings/openings'

// /app/openings/[slug] — one market opening.
export default async function OpeningRoute({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const o = getOpening(slug)
  if (!o) notFound()
  return <OpeningPage o={o} />
}
