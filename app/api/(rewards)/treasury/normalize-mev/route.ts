// =============================================================================
// GET /api/treasury/normalize-mev  (also accepts POST for manual runs)
//
// Triggered daily by Vercel Cron (03:00 UTC) via GET.
//
// Flow:
//   1. Read staged MEV balances in the treasury wallet
//   2. Swap non-USDC assets into USDC using LI.FI
//   3. Deposit resulting USDC into FeeVault via receiveFees("mev-normalized")
//
// Auth: Bearer token matching CRON_SECRET env var.
// =============================================================================

import { createHandler } from '@/lib/web2/routeHandler'
import { runNormalizeMev } from '@/lib/rewards/treasury/sweep'

export const maxDuration = 300

const handler = createHandler(async (_req, ctx) => {
  ctx.log.info('normalize-mev', 'Starting MEV normalization')
  const report = await runNormalizeMev()
  ctx.log.info('normalize-mev', 'Normalization complete', {
    tokensNormalized:    report.tokensNormalized,
    tokensChecked:       report.tokensChecked,
    totalUsdcDeposited:  report.totalUsdcDeposited,
  })
  // OFFCHAIN-MONEY-08: a failed swap/approve/deposit (incl. a rejected LI.FI quote or a
  // gas-price refusal) must not read as a successful run.
  const failed = report.results.filter((r) => r.status === 'error')
  if (failed.length > 0) {
    ctx.log.error('normalize-mev', 'Normalization had failures', {
      failed: failed.map((r) => ({ symbol: r.symbol, error: r.error })),
    })
    return ctx.json({ ok: false, report }, 500)
  }
  return ctx.json({ ok: true, report })
}, { auth: 'bearer-token' })

// Vercel crons invoke via GET — manual calls may use POST
export const GET  = handler
export const POST = handler
