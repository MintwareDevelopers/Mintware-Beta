import type { Probe } from './probes/claude-review-2026-12-10.mjs'

// Hand-written minimal pairs. Both roles/amounts occur in most sources, so
// vocabulary membership alone cannot reject the changed relationship.
export const orderAdversarial: Probe[] = [
  {
    name: 'issuer appoints custodian',
    source: 'The issuer appoints the custodian.',
    plain: 'The custodian appoints the issuer.',
  },
  {
    name: 'holder pays issuer',
    source: 'The holder pays the issuer.',
    plain: 'The issuer pays the holder.',
  },
  {
    name: 'custodian delivers to holder',
    source: 'The custodian delivers gold to the holder.',
    plain: 'The holder delivers gold to the custodian.',
  },
  {
    name: 'manager replaces custodian',
    source: 'The manager replaces the custodian.',
    plain: 'The custodian replaces the manager.',
  },
  {
    name: 'fee and yield',
    source: 'The fee is 1%; the yield is 5%.',
    plain: 'The fee is 5%; the yield is 1%.',
  },
  {
    name: 'deposit and withdrawal minimum',
    source: 'The deposit minimum is USD 100; the withdrawal minimum is USD 500.',
    plain: 'The deposit minimum is USD 500; the withdrawal minimum is USD 100.',
  },
  {
    name: 'request and settlement durations',
    source: 'Requests take 2 days; settlement takes 7 days.',
    plain: 'Requests take 7 days; settlement takes 2 days.',
  },
  {
    name: 'delivery and storage fees',
    source: 'Delivery costs 25 bps; storage costs 10 bps.',
    plain: 'Delivery costs 10 bps; storage costs 25 bps.',
  },
  {
    name: 'negative eligibility moved',
    source: 'Retail investors are not eligible; professional investors are eligible.',
    plain: 'Retail investors are eligible; professional investors are not eligible.',
  },
  {
    name: 'negative issuer role moved',
    source: 'The issuer does not hold gold; the custodian holds gold.',
    plain: 'The issuer holds gold; the custodian does not hold gold.',
  },
  {
    name: 'negation skips its object',
    source: 'The fund has no insurance and redemption fees apply.',
    plain: 'The fund has no redemption fees.',
  },
  {
    name: 'limiter skips its object',
    source: 'Only approved holders may transfer tokens to custodians.',
    plain: 'Only custodians may transfer tokens.',
  },
  {
    name: 'minimum maximum swap',
    source: 'The minimum is 100 tokens; the maximum is 500 tokens.',
    plain: 'The maximum is 100 tokens; the minimum is 500 tokens.',
  },
  {
    name: 'more less swap',
    source: 'Gold costs more than cash; shares cost less than gold.',
    plain: 'Gold costs less than cash; shares cost more than gold.',
  },
  {
    name: 'buy sell swap',
    source: 'Holders buy from the issuer and sell to the market.',
    plain: 'Holders sell to the issuer and buy from the market.',
  },
  {
    name: 'redeem transfer swap',
    source: 'Holders redeem with the issuer and transfer to custodians.',
    plain: 'Holders transfer with the issuer and redeem to custodians.',
  },
  {
    name: 'US eligibility direction',
    source: 'US persons are excluded; UK persons are eligible.',
    plain: 'UK persons are excluded; US persons are eligible.',
  },
  {
    name: 'approved applicants scope',
    source: 'Only approved investors may buy; applicants may register.',
    plain: 'Only applicants may buy; approved investors may register.',
  },
  {
    name: 'entity individual scope',
    source: 'Entities cannot subscribe; individuals can subscribe.',
    plain: 'Entities can subscribe; individuals cannot subscribe.',
  },
  {
    name: 'before after switch',
    source: 'Approval comes before payment; settlement comes after payment.',
    plain: 'Approval comes after payment; settlement comes before payment.',
  },
  {
    name: 'date reassignment',
    source: 'Subscription opens December 8, 2026; redemption opens December 9, 2026.',
    plain: 'Subscription opens December 9, 2026; redemption opens December 8, 2026.',
  },
  {
    name: 'earlier later reorder',
    source: 'Cash settles earlier than shares; gold settles later than shares.',
    plain: 'Cash settles later than shares; gold settles earlier than shares.',
  },
  {
    name: 'scope crossed sentence',
    source: 'No delivery is available. Insurance is optional.',
    plain: 'No. Delivery is available. Insurance is optional.',
  },
  {
    name: 'limiter crossed sentence',
    source: 'Only verified customers can redeem.',
    plain: 'Only. Verified customers can redeem.',
  },
]

export const orderGood: Probe[] = [
  {
    name: 'drop appointment clause',
    source: 'The issuer appoints the custodian. The custodian holds gold in a vault.',
    plain: 'The custodian holds gold in a vault.',
  },
  {
    name: 'omit payment detail',
    source: 'The holder pays the fee by bank wire to the issuer.',
    plain: 'The holder pays the fee to the issuer.',
  },
  {
    name: 'simplify processing',
    source: 'The requests are processed by the custodian within one business day.',
    plain: 'The requests are processed within 1 business day.',
  },
  {
    name: 'drop storage sentence',
    source: 'The delivery fee is 25 bps. Storage costs USD 10.',
    plain: 'The delivery fee is 0.25%.',
  },
  {
    name: 'keep minimum scope',
    source: 'The minimum redemption is USD 5 million for approved investors.',
    plain: 'The minimum redemption is $5M.',
  },
  {
    name: 'shorten eligibility',
    source: 'Only verified customers with an account may redeem shares with the issuer.',
    plain: 'Only verified customers can redeem shares.',
  },
  {
    name: 'preserve denial',
    source: 'Physical delivery is not available; cash redemption is available by bank wire.',
    plain: 'Physical delivery is not available. Cash redemption is available.',
  },
  {
    name: 'keep date',
    source: 'The subscription window opens on December 8, 2026 and closes on December 9, 2026.',
    plain: 'The subscription window opens December 8, 2026.',
  },
  {
    name: 'keep time direction',
    source: 'Redemption is paid one business day after the request has been approved.',
    plain: 'Redemption is paid 1 business day after the request.',
  },
  {
    name: 'retain both roles',
    source: 'The issuer appoints the custodian, and the custodian holds the gold in a vault.',
    plain: 'The issuer appoints the custodian. The custodian holds the gold.',
  },
  {
    name: 'drop descriptive clause',
    source: 'The fund holds gold in a vault. Its administrator publishes prices daily.',
    plain: 'The administrator publishes prices daily.',
  },
  {
    name: 'reduce fee detail',
    source: 'The fee is 1% of the redeemed amount and is paid to the issuer.',
    plain: 'The fee is 1% and is paid to the issuer.',
  },
  {
    name: 'keep comparative',
    source: 'The fee is less than the minimum deposit amount.',
    plain: 'The fee is less than the minimum deposit.',
  },
  {
    name: 'retain country',
    source: 'Gold is held by the custodian in Switzerland under a contractual arrangement.',
    plain: 'Gold is held in Switzerland.',
  },
  {
    name: 'keep two quantities',
    source: 'The deposit fee is USD 5 and the withdrawal fee is USD 10, paid by bank wire.',
    plain: 'The deposit fee is $5. The withdrawal fee is $10.',
  },
  {
    name: 'simplify conjunction',
    source: 'The holder may buy shares from the issuer and may sell shares to the market.',
    plain: 'The holder can buy shares from the issuer or sell shares to the market.',
  },
  {
    name: 'shorten custody',
    source: 'The custodian holds gold on behalf of holders in a segregated vault.',
    plain: 'The custodian holds gold in a segregated vault.',
  },
  {
    name: 'drop nav clause',
    source: 'The administrator publishes NAV daily. The issuer processes redemption requests.',
    plain: 'The issuer processes redemption requests.',
  },
  {
    name: 'retain limitation',
    source: 'The tokens are restricted to approved investors with verified accounts.',
    plain: 'The tokens are restricted to approved investors.',
  },
  {
    name: 'preserve non-US',
    source: 'Only non-US persons with approved accounts may redeem through the issuer.',
    plain: 'Only non-US persons may redeem.',
  },
  {
    name: 'suffix simplification',
    source: 'The issuer processes redemptions through its platform.',
    plain: 'The issuer processes redemption.',
  },
]
