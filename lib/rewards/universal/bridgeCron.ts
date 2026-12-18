import { createSupabaseServiceClient } from '@/lib/web2/supabase'
import { publishUniversalEpochToDistributor, universalPublishTarget } from './distributionBridge'

export interface UniversalBridgeReportItem {
  epoch_id: string
  distribution_id?: string
  campaign_id?: string
  published?: boolean
  error?: string
}

export interface UniversalBridgeReport {
  attempted: number
  bridged: number
  results: UniversalBridgeReportItem[]
}

export async function bridgeUniversalEpochsToDistributor(limit = 25): Promise<UniversalBridgeReport> {
  const supabase = createSupabaseServiceClient()
  const { data, error } = await supabase
    .from('universal_reward_epochs')
    .select('id')
    .is('distribution_id', null)
    .not('merkle_root', 'is', null)
    .order('epoch_start', { ascending: true })
    .limit(limit)

  if (error) {
    throw new Error(`[universalBridgeCron] failed to load bridgeable epochs: ${error.message}`)
  }

  // Epochs linked to a distribution before signing (OFFCHAIN-MONEY-04 fix) whose signature or final write
  // failed: resume them under their reserved epoch number. Only when this deployment publishes roots.
  let resumable: Array<{ id: string }> = []
  if (universalPublishTarget()) {
    const { data: linked, error: linkedErr } = await supabase
      .from('universal_reward_epochs')
      .select('id')
      .not('distribution_id', 'is', null)
      .is('published_at', null)
      .order('epoch_start', { ascending: true })
      .limit(limit)
    if (linkedErr) {
      throw new Error(`[universalBridgeCron] failed to load unpublished linked epochs: ${linkedErr.message}`)
    }
    resumable = linked ?? []
  }

  const rows = [...(data ?? []), ...resumable]
  const results: UniversalBridgeReportItem[] = []
  for (const row of rows) {
    try {
      const result = await publishUniversalEpochToDistributor(row.id)
      results.push(result)
    } catch (err) {
      results.push({
        epoch_id: row.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    attempted: rows.length,
    bridged: results.filter((item) => item.distribution_id).length,
    results,
  }
}
