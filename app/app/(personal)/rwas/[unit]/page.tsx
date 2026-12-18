import { notFound } from 'next/navigation'
import { RwaAsset } from '@/components/rwa/RwaAsset'
import { ASSET_TABS, getUnit, type AssetTab } from '@/lib/rwa/units'

// /app/rwas/[unit] — one asset's page (`wcp7` on Base Sepolia), with Overview · Trading · Record tabs (?tab=).
export default async function RwaUnitPage({ params, searchParams }: { params: Promise<{ unit: string }>; searchParams?: Promise<{ tab?: string }> }) {
  const { unit } = await params
  const u = getUnit(unit)
  if (!u) notFound()
  const asked = (await searchParams)?.tab
  const tab: AssetTab = ASSET_TABS.some(([k]) => k === asked) ? asked as AssetTab : 'overview'
  return <RwaAsset slug={u.slug} tab={tab} />
}
