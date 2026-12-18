// POST /api/x402/settle — x402 DIRECT facilitator settlement endpoint.
//
// Public by design (any x402 client may ask us to settle a payment TO US), so the caller-supplied
// requirements are never trusted (self-audit OFFCHAIN-MONEY-03 / API-AUTH-01): the recipient must be our
// configured payee, the network one we advertise, and the asset that network's canonical USDC. Anything else
// is rejected here, before any chain call — and DirectFacilitator.settle enforces the same pins again, so the
// root gas payer can never be pointed at another contract, recipient or chain.
import { createHandler } from '@/lib/web2/routeHandler'
import { getFacilitator, defaultPayTo, supportedNetworks } from '@/lib/x402/config'
import { isPinnedAsset } from '@/lib/x402/networks'
import type { PaymentRequirements, PaymentPayload } from '@/lib/x402/types'

export const dynamic = 'force-dynamic'

export const POST = createHandler(async (req, ctx) => {
  const facilitator = getFacilitator()
  const payTo = defaultPayTo()
  if (!facilitator || !payTo) return ctx.json({ success: false, errorReason: 'direct_facilitator_unconfigured' }, 503)
  let body: { paymentRequirements?: PaymentRequirements; paymentPayload?: PaymentPayload }
  try { body = await req.json() }
  catch { return ctx.json({ success: false, errorReason: 'invalid_json' }, 400) }
  const reqs = body?.paymentRequirements
  if (!reqs || !body.paymentPayload) {
    return ctx.json({ success: false, errorReason: 'missing_fields' }, 400)
  }
  if (typeof reqs.network !== 'string' || !supportedNetworks().includes(reqs.network)) {
    return ctx.json({ success: false, errorReason: 'unsupported_network' }, 400)
  }
  if (!isPinnedAsset(reqs.network, reqs.asset)) {
    return ctx.json({ success: false, errorReason: 'unsupported_asset' }, 400)
  }
  if (typeof reqs.payTo !== 'string' || reqs.payTo.toLowerCase() !== payTo.toLowerCase()) {
    return ctx.json({ success: false, errorReason: 'payee_not_allowed' }, 400)
  }
  try {
    return ctx.json(await facilitator.settle(reqs, body.paymentPayload))
  } catch (e) {
    // Fixed reason only — a thrown RPC/viem error can embed the RPC URL (API-AUTH-03). Detail stays in the log.
    ctx.log.error('x402', 'settle threw', { err: String(e instanceof Error ? e.message : e) })
    return ctx.json({ success: false, network: reqs.network, errorReason: 'transfer_failed' }, 502)
  }
}, { auth: 'none', rateLimit: { scope: 'x402-settle', max: 20, windowMs: 60_000 } })
