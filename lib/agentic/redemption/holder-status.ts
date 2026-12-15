/** Holder-facing redemption agent vocabulary, derived only from observed chain state. */
export function holderRedemptionStatus(pending: bigint, claimable: bigint, since: number | null, now: number, noticeSeconds: number, claimed: boolean) {
  const noticeEnd = since === null ? null : since + noticeSeconds
  const message = pending > 0n
    ? noticeEnd === null ? 'Request pending. Notice end is unavailable.'
      : now < noticeEnd ? 'Request received. The issuer policy notice period is underway.'
        : 'Notice period has ended. Waiting for the issuer to fulfil the request.'
    : claimed && claimable === 0n ? 'Claim completed. Underlying tokens were sent to your wallet.' : 'No pending redemption request.'
  return { noticeEnd, message: claimable > 0n ? `The issuer has fulfilled ${pending > 0n ? 'part of' : ''} your request. You can claim the available amount. ${pending > 0n ? message : ''}`.trim() : message }
}
