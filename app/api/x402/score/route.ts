// GET /api/x402/score?address=0x… — the P1 DOGFOOD SELLER: a Mintware Attribution score lookup sold over
// x402. Unpaid → 402 PAYMENT-REQUIRED. Paid + verified → the transfer is settled on-chain FIRST, and only a
// successful settlement serves the real per-wallet score (6-chain compute); a failed settle is a 402
// (self-audit OFFCHAIN-MONEY-01). This is Mintware being an
// x402 SELLER of its own compute, on its own rail. Spec: docs/developers/agentkit-compute-402-spec.md §3C.

import { createHandler } from '@/lib/web2/routeHandler'
import { require402, readPaymentSignature } from '@/lib/x402/require402'
import { getFacilitator, defaultPayTo, supportedNetworks, USDC_BY_NETWORK } from '@/lib/x402/config'
import { getServerLegacyScore } from '@/lib/attribution/serverScore'
import { settleBeforeServe } from '@/lib/x402/settleBeforeServe'

export const dynamic = 'force-dynamic'

const EVM_RE = /^0x[0-9a-fA-F]{40}$/

export const GET = createHandler(async (req, ctx) => {
  const url = new URL(req.url)
  const address = url.searchParams.get('address')
  if (!address || !EVM_RE.test(address)) return ctx.json({ error: 'valid ?address= required' }, 400)

  const facilitator = getFacilitator()
  const payTo = defaultPayTo()
  const networks = supportedNetworks()
  if (!facilitator || !payTo || networks.length === 0) {
    return ctx.json({ error: 'x402_seller_unconfigured', detail: 'set EDGE_AUTH_URL/SECRET + X402_PAY_TO' }, 503)
  }
  const network = networks[0]

  const decision = await require402(
    readPaymentSignature(req),
    {
      priceAtomic: process.env.X402_SCORE_PRICE_ATOMIC ?? '10000', // $0.01 (6dp)
      asset: USDC_BY_NETWORK[network],
      payTo,
      resource: `${url.origin}/api/x402/score?address=${address.toLowerCase()}`,
      network,
      scheme: 'exact',
      nonce: crypto.randomUUID(),
      now: Math.floor(Date.now() / 1000),
      description: 'Mintware Attribution score lookup',
    },
    facilitator,
  )

  if (!decision.paid) {
    const res = ctx.json(decision.body, decision.status)
    for (const [k, v] of Object.entries(decision.headers)) res.headers.set(k, v)
    return res
  }

  // Verified is not paid: settle (and confirm the transfer mined) BEFORE serving. Unfunded / replayed /
  // reverted payments get a 402 and nothing is served.
  const settled = await settleBeforeServe(decision, facilitator, (reason) =>
    ctx.log.warn('x402', 'settle failed; not serving', { reason, payer: decision.payer }),
  )
  if (!('settled' in settled)) {
    const res = ctx.json(settled.body, settled.status)
    for (const [k, v] of Object.entries(settled.headers)) res.headers.set(k, v)
    return res
  }

  let score: Awaited<ReturnType<typeof getServerLegacyScore>>
  try {
    score = await getServerLegacyScore(address)
  } catch (e) {
    // Payment already settled — return the receipt so the payer can reconcile rather than a bare 500.
    ctx.log.error('x402', 'score compute failed after settlement', { err: String(e), txHash: settled.txHash })
    return ctx.json({ paid: true, payer: decision.payer, txHash: settled.txHash, address, error: 'score_unavailable' }, 502)
  }

  return ctx.json({ paid: true, payer: decision.payer, holdId: decision.holdId, txHash: settled.txHash, address, score })
})
