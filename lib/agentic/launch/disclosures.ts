/** Display copy shared with the browser; no server validation imports. */
export const ownedDisclosures = [
  'Engine shares are non-transferable.',
  'There is no forced unwind of the direct position.',
  'The issuer controls the allowlist and can pause swapping.',
  'Exits stay open during the grace window after an appraisal goes stale. Native token custody restrictions can still limit delivery.',
  'The appraisal comes from the keeper, not from the market.',
] as const
