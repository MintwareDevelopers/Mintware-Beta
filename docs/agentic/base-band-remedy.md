# Base Sepolia pool-band recovery

The Chainlink mark can move while an inactive testnet pool stays at its last traded
price. Deposits remain blocked outside the permitted band. Recentring the LP range
does not change spot and is not a remedy for this divergence.

The ops inbox prepares an **operator step**, not a transaction: engine, pinned
block, input/output direction, mark target, numeric permitted price interval and
current keeper limits. It expires after 15 minutes. No agent broadcasts.

1. Refresh ops and independently check the engine, pool key/manager, Chainlink
   freshness and keeper bounds at the same recent block. Do not widen the band or
   replace the live mark to make a deposit pass.
2. On Base Sepolia only, quote the specified input/output direction against the
   actual pool, traversing initialized ticks. Size the smallest swap that brings
   spot inside the printed interval (prefer the mark). Do not infer size from
   active liquidity alone or assume that liquidity persists across ticks.
3. Prepare an unsigned router transaction with that maximum input, explicit
   minimum output, sqrt-price limit and deadline. Apply the stricter policy and
   on-chain slippage/action/remaining-period caps, cooldown and reserve floor.
   If no size satisfies all bounds, stop and ask the operator to supply liquidity
   or wait for eligible staged actions; do not bypass a keeper rejection.
4. Simulate from the actual testnet signer, including approvals, on a local fork
   of that block. Verify final spot is in band, mark is fresh, reserve is intact,
   and a deposit eth_call succeeds. Review exact token amounts and gas before
   the human signs in their wallet. The prepared inbox step is not approval.
5. After the human's transaction confirms, refresh monitor/ops. Only a new read
   proving the band clear resolves the finding. If LP range maintenance is then
   needed, use the ordinary bounded recenter preparation and simulation.

## Recorded run — 2026-12-15

`contracts-v4/script/agentic/BaseBandRebalance.s.sol` (Base Sepolia only; one capped WETH→USDC swap
through the Uniswap v4 `PoolSwapTest` router, sqrt-price limit at the engine's live mark). Fork rehearsal
first, then an owner-approved broadcast with the deployer key: spot 1447.12 → 1386.17 USDC per WETH
against mark 1386.17 (0 bps). Swap tx `0x9de1e06fccf07a47b29c69ca5ba1ff583e0514cf0c64181f1b4683248e2f4db7`
(block 72119617; wrap, approve and approval-reset txs alongside, all status 1). The next production
supervisor run cleared both Base pool-band escalations.
