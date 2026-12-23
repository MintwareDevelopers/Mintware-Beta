// What is left before an approved issuer can have a market opening, in plain words. Pure and browser-safe:
// the operator's issuer page shows it, and the prepare route returns it after reading the real records.
// Approval alone launches nothing: the documents must be published by a separate reviewer, a person enters
// the issuer's wallet and terms, and an operator then approves the launch package the checks produce.
import type { IssuerRecord } from './model'

export type OpeningStep = { key: 'approved' | 'published' | 'terms' | 'approval'; title: string; detail: string; done: boolean }
export type AssetStatus = 'draft' | 'reviewed' | 'published' | null

/** Null until the issuer's intake is approved. `assetStatus` is the documents' status in the reviewed store, if read. */
export function openingChecklist(r: Pick<IssuerRecord, 'status' | 'dossier'> | null, assetStatus: AssetStatus, taskId?: string | null): OpeningStep[] | null {
  if (!r || r.status !== 'approved') return null
  const published = assetStatus === 'published'
  return [
    { key: 'approved', title: 'Intake approved', done: true,
      detail: 'The documents are in and every question is answered.' },
    { key: 'published', title: 'Publish the documents', done: published,
      detail: published ? `Version ${r.dossier?.version ?? ''} is published.`.replace(' .', '.')
        : assetStatus === 'reviewed' ? 'Reviewed. The same reviewer now publishes them.'
        : assetStatus === 'draft' ? 'Still a draft. A reviewer who didn’t upload them reviews, then publishes them, in Publish the documents.'
        : 'Not readable with your access. This needs a reviewer grant for this organization.' },
    { key: 'terms', title: 'Enter the issuer’s wallet and terms', done: !!taskId,
      detail: taskId ? 'Checked and saved as a launch package.'
        : 'The wallet that puts up the tokens, and the amount, price, minimum, per-wallet limit, days to pair and lock. Only a wallet a person enters here is trusted.' },
    { key: 'approval', title: 'Approve the launch package', done: false,
      detail: taskId ? 'Open the package, check the summary and approve it. Approving starts nothing on chain: the launcher still runs separately.'
        : 'Comes after the terms pass the checks.' },
  ]
}

/** Plain words for the opening checks' refusal codes. Unknown codes are shown as they are. */
export const OPENING_REASONS: Record<string, string> = {
  dossier_not_published: 'The documents aren’t published yet.',
  dossier_evidence_expired_or_future: 'Some evidence in the documents has expired. Upload fresh documents.',
  requires_owned_pool_template: 'This token is permissioned, so it needs the RWA pool, not an opening.',
  transfer_policy_unresolved: 'The documents don’t say the token is freely transferable.',
  dossier_token_identity_mismatch: 'The token doesn’t match the one in the documents.',
  launch_chain_unsupported: 'Openings only run on Base Sepolia.',
  quote_not_allowlisted: 'Pairing must be in Base Sepolia USDC.',
  facts_chain_or_freshness_invalid: 'The chain readings were stale. Try again.',
  token_onchain_mismatch: 'The token on chain doesn’t match its address or decimals.',
  issuer_wallet_unrecorded: 'Enter the issuer’s wallet.',
  team_not_issuer_wallet: 'The team must be the issuer’s wallet.',
  window_outside_limits: 'Days to pair must be 1 to 60.',
  lock_below_minimum: 'The team lock must be at least 90 days.',
  amounts_invalid: 'Tokens, price and limits must be positive numbers.',
  minimum_unreachable: 'The minimum must be at least $1 and no more than tokens × price.',
  wallet_limit_invalid: 'The per-wallet limit must be above zero and no more than tokens × price.',
  caps_outside_house_limits: 'Tokens × price can’t be more than $100,000.',
  team_balance_short: 'The issuer’s wallet doesn’t hold enough of the token.',
  package_schema_invalid: 'Some terms are in the wrong format.',
  dossier_unavailable: 'The published documents couldn’t be read with your access.',
  package_not_saved: 'The package wasn’t saved, so nothing was created. Check the terms and try again.',
  not_approved: 'The intake isn’t approved yet.',
}
export const openingReason = (code: string) => OPENING_REASONS[code] ?? code
