# MarketEngine V1 (formerly LP Gateway)

> **Gateway retired.** The former PositionManager/Staging product, staged-deploy-harvest loop, fee/cost-basis
> ledger, and portfolio / leaderboard surfaces are retired. The `gateway_*` names remain in routes and registry
> tables for compatibility. Do not describe the old Gateway mechanics as current.

## Product and status

`MintwareMarketEngine` (`contracts-v4/src/vaults/MintwareMarketEngine*.sol`) is the current V1 liquidity product.
There is one engine for each curated Uniswap v4 pool. It issues one share token (`MWMS`) valued in the pool's
configured quote asset. Capital is held in a resting v4 liquidity band and in per-token ERC-4626 adapters;
Robinhood testnet's adapters are idle-custody adapters, so assets there are held ready and do not earn yield.

Deposits can contain either or both pool tokens and require a fresh external mark, spot within the configured
mark-deviation limit, and a nonzero minimum-shares floor. Withdrawals are pro-rata and in-kind, with caller-supplied minimum underlying outputs.
A complete exit needs no price. Readable adapters retain the existing partial-exit accounting; an
unreadable adapter selects the quantity recovery path below, which can also deliver source share tokens. Owner/keeper lifecycle actions deploy or
remove liquidity, collect fees, swap idle balances with explicit limits, and guardedly recenter the band.
Automated zapping, JIT liquidity, and a staged-buffer flow are not implemented.

Share issuance after bootstrap uses the smaller of marked and spot-valued contribution over the larger
of marked and spot-valued existing NAV. Spot contributions retain the floored WAD price and
are capped at the independently floored value of incoming tokens: subtracting two rounded NAVs can
otherwise credit old rounding dust. Measured NAV still limits credit when adapters charge entry costs.
For existing holdings only, the floored non-quote price is increased by `floor(r) + 2` WAD atomic units,
where `r` is the sqrt-price conversion factor (Q96/sqrt for quote currency0, sqrt/Q96 otherwise). The spot
helper floors twice, so its price error is strictly less than `r + 1`; a fixed one-unit increment was
insufficient (T9c). Dust that has no conservative contribution/shares is refused. `_spotPrices` itself
remains floored. Owned-pool deposits and opening `add()` share this Core path; `add()` also rounds the
required non-quote token amount up to preserve the current holdings mix. Lifecycle allocation/deployment
moves existing backing and does not issue shares or price a new holder; its module and pins are unchanged.
Complete delivery remains price-independent, in kind and unpausable; the unreadable-NAV leg-isolation limits are below.

## Unreadable-adapter quantity exits (T11, 2026-12-20)

Only the exit-time decision in the recovery module caps adapter `totalAssets()`: **1,000,000 gas**,
copying at most 32 bytes and requiring exactly 32 returned bytes. This permits a 500k cold multi-market
valuation plus adapter/nested-call overhead with substantial margin. Revert, exhausted gas or malformed
return data selects quantity recovery; one unavailable adapter suffices, so the second probe is skipped.
Each probe requires at least 1,025,000 gas after preparing calldata: the 25k margin exceeds the
EIP-150 reserve (`1,000,000 / 63`), cold account access (2,600) and local call setup. Insufficient
transaction gas reverts with `InsufficientExitGas`; it cannot select recovery by starving a healthy read.
This budget is a supported valuation envelope, not a promise for arbitrarily expensive sources.

Adapter `totalAssets()`/`maxWithdrawable()`, engine NAV/deposits and lifecycle accounting have no fixed
valuation gas cap; they use the real fee-net value and fail closed on unavailable NAV. Exact return-length
validation remains on source `previewRedeem` in `totalAssets()` and engine/module adapter reads.
The existing bounded harvest self-call rolls back independently per adapter; failed yield crystallisation
skips that adapter's protocol yield fee for that operation even when its valuation works.

If either adapter is unreadable, the engine uses `f = floor(sharesRequested * 1e18 / totalSupplyBeforeBurn)`
for **every** portfolio bucket. It removes `floor(LP liquidity * f / 1e18)`, pays the resulting pool tokens
plus `floor(idle token balance net of reserved fees * f / 1e18)`, and asks both adapters for that fraction.
All requested engine shares burn on complete quantity delivery. No mark, NAV estimate, claim ledger or
IOU is used. Per-bucket flooring favours remaining holders; a fraction below one WAD atom can round
all outputs to zero. Minimum underlying outputs still apply and atomically revert the whole exit if unmet.

`withdrawFraction(fWad, to)` is vault-only and returns underlying delivered, source shares delivered,
and a completion flag. The ERC-4626 adapter snapshots its underlying cash and source-share quantities,
attempts to redeem the entitled source shares within the source/per-block limit, then transfers only
unredeemed entitled source shares directly to the recipient. The redemption self-call is gas capped;
a short receipt, unexpected source-share debit or cap violation rolls it back before the in-kind transfer.
A cap never restricts the in-kind transfer. Idle adapters deliver their fraction of underlying cash.
Users can receive the two pool tokens **and** either ERC-4626 source's share tokens; underlying-only
minimums and the existing `Withdrawn` amounts exclude source shares. `QuantityExit` reports those
source-share quantities. Exiting unvalued gains does not charge a speculative value fee; the remaining
high-water mark/loss history scales down proportionally, rounded up.

### Accepted limits

Leg isolation covers valuation, redemption and harvest failures. Quantity delivery requires readable
ERC-20 balances and transferable holdings; it cannot make a blocked token or unavailable LP position deliverable. With unreadable NAV, **incomplete quantity delivery
reverts atomically**, preserving all shares and quantities: burning a full claim would forfeit the unpaid
leg, and retaining shared claims after paying other legs would dilute remaining holders. The readable
path retains its existing isolated partial payouts and value-based burn. No pause or price is introduced
on the complete quantity path. MultiVenue is outside audit scope: its new function returns incomplete
without moving funds, so it is not approved for quantity-recovery markets. Earn's withdrawal flow is unchanged.

Issuer-frozen tokens remain subject to their issuer's transfer restrictions. Likewise, if an ERC-4626
source pauses both balance reads and source-share transfers, the entire withdrawal (including otherwise
deliverable LP/idle legs) reverts until the source resumes. This is an accepted limit: without a claims
ledger the engine cannot value or preserve a separately unpaid leg while completing the other payouts.
The failed transaction preserves all engine shares and portfolio quantities; no new claims ledger is added.

The lifecycle module delegates this work to a constructor-created, runtime-codehash-checked
`MintwareMarketRecoveryModule`; neither helper is reachable through the public engine fallback.
The same existing namespaced high-water-mark layout is shared through `MWAdapterYieldStorage`.
No manual helper deployment or configurable helper address is added. Current source requires a new
lifecycle installation; historical deployments retain their original exit behaviour.

Live deployments are testnet-only and unaudited; external audit gates real value. The Robinhood Chain testnet
instance is `0xC5d44829a719FC4A87bd29A32839c4d92610D8d8`, registered for pool
`0x07340da7…0dfa2` (tUSDG/tPONS); its mark is fixed with a one-year maximum age. Base Sepolia engine (USDC/WETH, relaunched
2026-10-30 because the first one's immutable fixed mark went stale — `StaleMark()`): `0xC8D6D490Da6Fa4451311464d154A32D876a3679B`,
same one-year-max-age fixed-mark shape; registering it needs `MARKET_ENGINE_{CODEHASHES,OWNER,QUOTE_ASSET}_84532`. Robinhood lifecycle module:
`0x11Ef2c7D84b755f02f3652ca8b16e6E81A96C421`. Both engines were redeployed 2026-10-31 with the PR #551 audit fixes (MW-01/MW-02) via
`scripts/ops/redeploy-engines.sh`; the deployer's position moved over and the previous engines are empty and inactive in
the registry. Vercel keeps the old and new code hashes in `MARKET_ENGINE_CODEHASHES_<chain>`. Full addresses belong in [`config/deployments.json`](../../config/deployments.json).

**Lending market (open on chain since 2026-12-16, engine `0x2EF19A1e20348921a3A20cfE981E63b6F255C519`, listed on the site the same day):**
`scripts/ops/launch-lending-market.mjs` opened a Base
Sepolia WBTC/USDC market whose spare dollars go to Aave v3 through `AaveV3YieldAdapter` (Bitcoin rests in an idle
adapter: Aave's test WBTC reserve is at its cap). It uses **Aave's** freely mintable test USDC
(`0xba50…4D5f`), not Circle's (`0x036C…CF7e`): both are called USDC, so go by address. Adapters are fixed once a
market opens, so existing markets can't start lending. The mark is fixed at launch because a live mark closes an
untraded pool to deposits once it drifts 5%. No argument = simulate only; `--broadcast` signs
each step with a Privy server wallet (`LAUNCH_SEAT`, default RWA), never a typed key. `lib/gateway/lending.ts` reads lending from chain for `/api/gateway/markets` (`null` = doesn't
lend, `'unknown'` = couldn't read). That historical engine blocks deposits and exits if its lender cannot be read; T11's quantity recovery applies only to new source deployments. T2 retired that direct adapter and its exclusive fork proof; the deployment remains historical. New launches use an ERC-4626 static-aToken wrapper configured as described in `deployments.md`.

## Discovery, curation, registry

Discover consumes GeckoTerminal pool data and assigns a risk score that ranks candidates; it never certifies a
pool. Curated instances live in `gateway_instances`; actions/history in `gateway_instance_history`, requests in
`gateway_pool_requests`, and receipt-verified user actions in `market_engine_tx_events`. Position balances are
read from the engine on-chain. "Put in" (`costBasisAtomic` on `GET /api/gateway/position`) is replayed from those
events by `lib/gateway/costBasis.ts` (average cost in the quote asset); it is reported unavailable when a deposit
included the non-quote token or the replayed shares differ from on-chain shares. The legacy routes under `/api/gateway/*` now resolve or act on MarketEngine
instances; `POST /api/gateway/position` returns 410 because buffers are unsupported. `/v1/portfolio` and
`/v1/leaderboard` are retired.

Current configuration is `MARKET_ENGINE_INSTANCES`, `MARKET_ENGINE_CHAIN_ID`, `MARKET_ENGINE_RPC_URL`,
`MARKET_ENGINE_OWNER`, `MARKET_ENGINE_QUOTE_ASSET`, and `MARKET_ENGINE_CODEHASHES`. Legacy `LP_GATEWAY_*`
settings are not MarketEngine deployment configuration. A small subset remains read for Discover and curator
authorization; see [`deployments.md`](deployments.md) and `rg -n 'LP_GATEWAY_' app lib scripts`.

## Code pointers

- Contracts: `contracts-v4/src/vaults/MintwareMarketEngineCore.sol`, `MintwareMarketEngine.sol`,
  `MintwareMarketLifecycleModule.sol`, `MintwareIdleYieldAdapter.sol`.
- App integration and registry: `lib/gateway/marketEngine.ts`, `lib/gateway/registry.ts`,
  `app/api/gateway/*`, and the screens in `components/earn/*` (money path: `components/earn/useMarket.ts`).
- Discover: `lib/gateway/discovery.ts`, `lib/gateway/riskScore.ts`, and the scheduled Discover route.
- Deployment truth: [`config/deployments.json`](../../config/deployments.json).
