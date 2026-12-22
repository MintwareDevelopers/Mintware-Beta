# Contracts pre-audit plan (2026-12-19)

Goal: a smaller, consistent contract suite that is ready for an external audit. The research that drove this
plan is [`audits/2026-12-contract-suite-assessment.md`](audits/2026-12-contract-suite-assessment.md) (read §3,
§4 and §7 before any ticket). Baseline: `origin/main` `93624f611`.

## Owner decisions (2026-12-19)

1. **Credit stays off-chain for v1.** No lending, collateral or liquidation contracts. Do not add a collateral
   surface. The app keeps watching outside lenders.
2. **RWA prices: signed appraisals, plus an optional third-party oracle per asset.** Each RWA market picks its
   price source at setup: an EIP-712 signature from a registered appraiser (the keeper only submits it), or an
   outside oracle feed, depending on where the issuer sets the price. Both paths keep the existing per-step,
   per-day and rolling drift limits, and changing the source or appraiser is timelocked (48 h).
3. **Opened tokens can move to an outside price.** After an opening, the market uses pool spot until the admin
   switches it to an outside feed (Chainlink or a long TWAP) behind a 48 h timelock.
4. **Openings match the approved model.** Pro-rata fills instead of a first-come hard cap; the community earns
   all trading fees while the team is locked (90 days); team shares earn nothing during the lock. The risk of team
   tokens held outside the pool is documented in the spec as an accepted limit (a contract cannot lock them).
5. **Archive `MintwareWeightedDistributor`**, `MWTimelockedOracleSigner` (if nothing else needs it), the
   `vault-weighted-epoch-close` cron and the app code that only serves them. Git history is the archive.
6. **Split liquid mode out of `MintwareRwaAppraisalHook`** into its own `MintwareLiquidHook` (oracle-anchored
   dynamic fees for freely traded assets such as tokenized stocks). The appraisal hook becomes appraisal-only.
7. **Replace `AaveV3YieldAdapter`** with the existing `MintwareERC4626YieldAdapter` over Aave's static-aToken
   (ERC-4626) wrapper. Morpho vaults are ERC-4626 already. Pendle is out of scope.
8. **Team fees stay in escrow (2026-12-21).** If every original backer leaves during the lock, the team's
   foregone fee portion stays unclaimable in the opening. There is no release to NAV or anyone else after unlock.

9. **Stock lane is always tradeable (2026-12-21).** Robinhood stock tokens go directly into an open
   v4 pool with `MintwareLiquidHook` and a generic `MintwareMarketEngine` (transferable shares, USDG
   quote), modelled on their 24/7 Uniswap trading. No stock wrapper or permissioned pool. The wrapper,
   permissioned pool and appraisal hook remain for land notes/ERC-3643 and other permissioned assets.
   Reference sessions affect fees and mark freshness, never complete in-kind exits or exit-path
   liquidity adds/fee collection. A pending corporate action makes the mark unavailable for new deposits.
   **2026-12-22 simplification (T17e):** remove the stock mark's checkpoint, accepted-price state,
   movement bounds/ranges/anchors and owner re-anchor path. Three repair rounds left ordinary reopen
   gaps blocking deposits. Read feeds directly with validity, staleness, session, sequencer and
   corporate-action checks; retain only action-observation/acknowledgment state. Deposit safety relies
   on the engine's existing independent pool-spot cross-check (`maxSpotMarkDeviationBps`), engine caps
   and guardian pause. A simultaneous wrong feed AND pool price would admit deposits at that price;
   caps bound exposure and guardian pause can stop new deposits. Full in-kind exits never use price.
   Detailed operating semantics: [Stock lane](rwa-on-engine.md#stock-lane).

Not decided, leave as is: `MintwareMultiVenueYieldAdapter`, folding `MintwareV4PoolVault` into Core, optional
engine adapters, one shared timelock primitive.

## Rules for every ticket

- Change only what the ticket names. No UI copy changes. No deploys, broadcasts or key handling.
- Keep withdrawals unpausable, in-kind and per-leg isolated. Never add a price dependency to a full exit.
- Watch EIP-170: check `forge build --sizes` for every contract you touch (owned engine has ~742 B headroom,
  appraisal hook ~1.1 KB). The engine↔lifecycle-module codehash is pinned; if you change the module, update the
  pinned hash and the checked-in creation hex the same way the repo already does.
- Tests: `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` must pass. Update or remove tests
  only when the behaviour change is intended by the ticket; say which and why.
- Update the one home for each fact you change (`.claude/rules/*.md`, `.claude/STATE.md` via
  `pnpm context:sync`, `config/deployments.json`) in the same ticket.
- Do not commit. Leave changes in the working tree.

## Tickets

| # | Ticket | Codex model |
|---|---|---|
| T1 | Dead code, distributor archive, `deployments.json` tidy, stale NatSpec | gpt-6-astra, medium |
| T2 | Replace `AaveV3YieldAdapter` with the 4626 adapter path | gpt-6-astra, high |
| T3 | One ownership model (Ownable2Step, renounce disabled) + 48 h loosen rule for throttles and role grants | gpt-6-astra, high |
| T4 | Opening: bounded `setEngine`, post-open unpause path, pro-rata fills, community-only fees during the lock | gpt-6-astra, high |
| T5 | Split `MintwareLiquidHook` out of the appraisal hook | gpt-6-astra, high |
| T6 | RWA price source per market: signed appraisal or outside oracle | gpt-6-astra, high |
| T7 | Opened-token timelocked switch to an outside mark | gpt-6-astra, high |
| T8 | Gateway caps aware of token decimals | gpt-6-astra, high |
| T9 | Missing invariant suites (ENGINE-01 round trip at spot, owned pool + hook, opening escrow, adapters) | gpt-6-astra, high |

After T9: research re-check of the whole suite, Slither/Aderyn on the frozen commit, then (with owner approval)
testnet redeploy and the external audit.
