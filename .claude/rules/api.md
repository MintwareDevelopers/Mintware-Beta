# API reference

Internal routes use the `createHandler` factory; see [`route-handler.md`](route-handler.md). Route inventory is
generated in [`../STATE.md`](../STATE.md) and must not be copied by hand.

## Current MarketEngine endpoints

The legacy `/api/gateway/*` route prefix remains for compatibility. These routes now serve Discover, curation,
registry, and MarketEngine activity; they are not the retired LP Gateway contracts or automation.

- `GET /api/gateway/discover` — GeckoTerminal candidate feed with risk ranking. Scores rank candidates; they do
  not certify them.
- `GET /api/gateway/instances`, `GET /api/gateway/meta` — curated instance and configuration reads.
- `GET /api/gateway/position`, `GET /api/gateway/positions` — on-chain MarketEngine share/position reads.
- `GET /api/gateway/activity?address=` — one wallet's recorded moves, newest first (receipt-verified events only).
- `POST /api/gateway/deposit`, `POST /api/gateway/withdraw` — receipt-verified transaction event recording for
  on-chain MarketEngine actions.
- `POST /api/gateway/curate` — curator actions and MarketEngine registration.
- `GET /api/gateway/sparklines` — pool chart data.
- `GET /api/gateway/chain-feed` — the market page's live "Trading on Robinhood Chain" table (`lib/earn/chainFeed.ts`):
  busiest main-network pools from GeckoTerminal sorted by trade count, one row per token, thin or staged-looking
  pools left out (depth, trade-count and volume-to-depth floors). Each row's small chart is rebuilt from
  GeckoTerminal's 5m–24h price changes, so the table costs three upstream calls a minute, shared across callers;
  the last good table is served (marked `stale`) if GeckoTerminal fails. Read-only: Mintware doesn't run these pools.
- `GET /api/gateway/price-history?token=&range=1D|1W|1M` — real main-network price history for the tokens our
  test markets use (ETH/WETH, BTC/WBTC, PONS only; fixed pool references in `lib/earn/priceHistory.ts`), cached
  five minutes. Shown on market and portfolio cards with its source named; a test market's own price can differ.
- `POST /api/gateway/position` returns `410 buffer_not_supported`.

There is no `/v1/portfolio` or `/v1/leaderboard` endpoint. The old stage/deploy/harvest/compound/restake routes,
cost-basis RPCs, fee ledger, and associated crons were retired. Discover refresh remains scheduled; see
[`deployments.md`](deployments.md).

## Other APIs

- Public Attribution scoring is served through `/api/attribution/score-v2`; AI-agent routes are listed in the
  generated route inventory.
- Referral, swap, rewards, organization, RWA-demo, and x402 routes are implemented under `app/api/`.
- `GET /api/openings/[slug]?account=` reads one live market opening from its contract (phase, cap, total, terms,
  backers and recent pairs from `Paired` events, and the account's paid/claimable/allowance). No auth, 8 s cache,
  rate-limited; reader in `lib/openings/read.ts`.
- Former campaign worker endpoints and legacy LP Gateway portfolio surfaces are not current APIs.

## Supabase and handlers

Use `ctx.supabase`, `ctx.log`, and `ctx.json()` inside route handlers. Declare auth and rate limits through
`createHandler` options; do not instantiate a service client or `NextResponse.json()` directly in a route.
Current retained MarketEngine tables are `gateway_instances`, `gateway_instance_history`,
`gateway_pool_requests`, and `market_engine_tx_events`; retired Gateway position, fee, alert, snapshot, and
cost-basis tables were dropped. See [`schema.md`](schema.md).

**2026-12-17 — live data on the market page.** The old Discover feed sorted Robinhood pools by volume and showed
three pools claiming ~$58M a day from ~40 trades. The new chain feed sorts by trades and filters staged-looking
pools. GeckoTerminal's free API rate-limits per-pool history calls, which is why row charts come from the pool
list's own price changes and only the three fixed references get full history.
