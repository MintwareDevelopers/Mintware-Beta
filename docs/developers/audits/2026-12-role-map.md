# December 2026 contract role map

T14, 2026-12-20. This is a **current-source authority map and recommended custody plan**, not an
on-chain role inventory. It accompanies the [audit scope](2026-12-audit-scope.md). Current testnet
installations **predate this source and must be redeployed** as coherent engine/module/hook/adapter
installs before relying on these rules. No RPC state was inspected; no addresses below are asserted
to hold roles. Historical addresses/hashes remain in [deployments.json](../../../config/deployments.json).
Base Sepolia (84532) is the current test target. Base mainnet (8453), and any later production chain,
requires a separately verified deployment and role handover after audit.

## Recommended holders, per chain

These are deployment requirements/recommendations, not claims that Safe custody or separation is
enforced by the contracts. Exact Safe addresses, thresholds, signer rosters and operational accounts
remain to be chosen and recorded at deployment. Use independent signers appropriate to each seat;
never leave a production governance seat on the deployer EOA.

| Seat used below | Base Sepolia now / next redeploy SHOULD use | Mainnet target SHOULD use |
|---|---|---|
| Protocol governance | Test governance Safe; a documented test-only deployer may bootstrap setup and then hand over | **Safe multisig required** for policy, generic engine, adapter and Earn owners and gateway default admin; separate policy Safe recommended because its blast radius spans bound markets |
| Market/issuer governance | Dedicated test issuer/market Safe, identified in the installation record | **Safe multisig required** for owned engine, appraisal/liquid hook owner, wrapper issuer and permissioned asset governance; segregate issuer authority from protocol fee governance |
| Opening admin | Test launch governance Safe fixed at construction | **Safe multisig required**, fixed at construction; cannot replace this address through the opening |
| Team | Test team's custody wallet | Team treasury **Safe multisig required** for launch commitments and team-share custody; lock cannot be shortened by that Safe |
| Guardian / pauser | Separate test emergency operator or test emergency Safe | Emergency **Safe multisig recommended**; a dedicated monitored pause-only operational account is acceptable for engine/hook guardians. Gateway pauser can also unpause, so use a **Safe multisig** for that seat |
| Engine keeper | Dedicated test automation account with test policy bounds | Dedicated narrowly funded operational account/service; not an owner. Safe governance controls its delayed grant and policy bounds |
| Appraiser | Test valuation signer, separate from relay account; test ERC-1271 Safe where supported | Independent valuation authority using an **ERC-1271 Safe multisig recommended** (EOA signing is supported by source). Governance registration must not make the relayer the valuation authority |
| Appraisal relay | Any test account/service | Permissionless submission service; no privileged key/seat needed |
| Gateway relayer | Dedicated test refill service | Dedicated operational refill service; no admin or pauser role by default |
| Curator (parked MultiVenue) | No deployment planned; isolated test operator only | No current deployment authorization. If separately audited/admitted: dedicated bounded operator, with owner a **Safe multisig** |
| Fee recipient / wrapper fee sink / reserve seat | Explicit test treasury or reserve wallet | Treasury/reserve **Safe multisig recommended**; beneficiary status alone grants no configuration power |
| User/controller/operator | Test user's own wallet or explicitly delegated account | User-controlled wallet/contract; delegate only the intended allowances/operator rights |

## Testnet holders: Privy server wallets (owner decision, 2026-12-21)

On Base Sepolia and Robinhood testnet, the seats above are held by the project's Privy server wallets
(the same addresses on both chains). Scripts select a seat with `LAUNCH_SEAT` and read
`<SEAT>_PRIVY_{ADDRESS,WALLET_ID}`; no raw private key is used. This applies to the **next current-source
installs**; existing test engines keep their recorded owners until redeployed. Mainnet still requires the
Safes in the table above.

| Seat | Privy seat (env prefix) | Address |
|---|---|---|
| Protocol governance (generic engine, policy, adapters, Earn owner, gateway admin) and fee recipient / reserve | `GATEWAY_ORACLE` | `0xC468aaAe817b3dB66e4E7D2B6274FD7Ab2f25Ec8` |
| Market/issuer governance (owned engine, appraisal/liquid hook, wrapper issuer), opening admin, test team | `RWA_ORACLE` | `0xAF8ED12857DFceEEec769c2e0035f7afbDF9d5ca` |
| Engine keeper, gateway relayer | `ROOT_ORACLE` | `0x18AE027cF105393BF9Fe6a9F0d06A761D2a0663c` |
| Guardian / pauser, appraiser (valuation signer) | `RWA_TRADER` | `0x65398D823cB346aa4CCd4774223F96E303360bAC` |
| Appraisal relay | any account | — |

The keeper and relayer seat is kept off every owner seat, and the guardian is separate from both owners.
On testnet the guardian and appraiser share one wallet; mainnet keeps them independent. Prerequisite:
Privy refused to sign for `ROOT_ORACLE` on 2026-12-21 (HTTP 401) because `.env.robinhood.local` has no
`ROOT_ORACLE_PRIVY_AUTH_KEY`. Add that key before granting it the keeper or relayer role.

## Rules shared by the source contracts

All `Ownable` contracts under `contracts-v4/src` inherit `Ownable2Step` and disable renunciation.
The owner nominates; the pending owner accepts. There is **no elapsed-time delay on ownership
handover**. Nominating zero cancels the pending handover, not the current owner. Pending numeric
proposals survive handover without an accelerated ETA, and the current owner can cancel/apply them.
This applies to engines (via `MWGuardianPausable`), policy, Idle/ERC-4626/MultiVenue adapters, Earn,
appraisal/liquid hooks, stock marks and market-session calendars. Opening admin and wrapper issuer use their own mechanisms; gateway uses
AccessControl. Do not describe every privilege escalation as universally timelocked.

Unless a row says otherwise, an instant action still requires its state/caller checks, and a delayed
action requires a second confirm/apply transaction at or after the ETA. Delays are on-chain time,
not off-chain review SLAs. Replacing a proposal generally starts a new delay; no external timelock
or Safe module is assumed here.

## Engines, modules and policy

Sources: [Core](../../../contracts-v4/src/vaults/MintwareMarketEngineCore.sol),
[pause base](../../../contracts-v4/src/lib/MWGuardianPausable.sol),
[lifecycle](../../../contracts-v4/src/vaults/MintwareMarketLifecycleModule.sol),
[policy](../../../contracts-v4/src/vaults/MintwareMarketPolicy.sol).

| Contract / role | Power | Delay / limits | Recommended holder |
|---|---|---|---|
| `MintwareMarketEngine` owner | Bind adapters once, activate, allocate idle, recall idle, deploy liquidity/optional idle swap; transfer ownership | Immediate, subject to immutable configuration, activation and risk checks; two-step handover with no clock delay | Protocol governance |
| `MintwareOwnedPoolMarketEngine` owner | Same shared setup/allocation/recall/deploy authority; no idle swap, shares non-transferable | Immediate within permission/appraisal gates | Market/issuer governance |
| Both engines' owner | Set/replace guardian, pause and manually unpause | Immediate; no delayed guardian grant | Corresponding owner above |
| Both engines' owner | Change pause auto-heal duration; apply/cancel proposal | Shorter nonzero or re-enable from zero: immediate. Longer or zero (disable): 48 h. Default 30 days; cancel immediate | Corresponding owner above |
| Both engines' owner | `keeperConfigure`: nominate/confirm/cancel/remove keeper | Nonzero identity grant/change: 48 h; zero removal/cancellation immediate; only identity is configured here | Corresponding owner above |
| Engine guardian | Pause new risk | Immediate; no manual unpause, no control over withdrawal/harvest/fee claims. Anyone can heal after effective nonzero timeout | Guardian |
| Engine keeper | `keeperAllocateIdle`, `keeperDeployLiquidity`; direct `recallIdle` | Grant above; allocation/deployment constrained by shared policy action/rolling limits, interval, slippage and idle floor. Recall only returns custody to engine and is not rate-limited by those module limits | Engine keeper |
| `MintwareOpeningMarketEngine` owner | Shared owner API is callable only by its opening contract | **Owner must be `MintwareMarketOpening`, not a Safe/EOA.** Opening exposes bounded setup, add/open deployment and one-shot pause/resume only; no arbitrary forwarding, owner transfer or keeper grant | Immutable opening contract |
| Opening engine guardian | No assigned guardian in the engine slot | Slot stays zero; opening's separate one-shot guardian described below | None |
| Engine policy contract | Set reserve address through `setReserveAddress` | Only configured policy may call; policy's reserve-address change waits 48 h. Opening ignores reserve enforcement | Immutable policy contract, governed by policy owner |
| PoolManager / self-call bridges | Authenticated unlock callback and isolated delivery/accounting helpers | Call-context authorization, no discretionary clock delay or operator seat | Bound PoolManager / engine itself |
| `MintwareMarketLifecycleModule` | Setup/recenter/callback/keeper/pause-duration/quantity-exit delegate execution | No owner/upgrade role. Fixed runtime pin; state-changing direct calls reject. Engine wrappers and fixed fallback selectors constrain entry | No human seat |
| `MintwareMarketRecoveryModule` | Adapter-read probes, quantity delivery and remaining-holder high-water-mark adjustment | No owner/upgrade role. Constructor-created helper checked by lifecycle runtime hash; reached through controlled engine context | No human seat |
| `MintwareV4PoolVault`, `MWGuardianPausable`, `MWPauseDuration` | Inherited storage/pause mechanics | No separate deployment seat; engine owner/guardian rules above | Inherited roles only |
| `MintwareMarketPolicy` owner | Configure per-engine fee rate (≤2,000 bps), recipient, keeper bounds and reserve terms; confirm/cancel; ownership handover | Detailed direction rules below; ownership transfer is two-step, not 48 h | Protocol governance; production owner must be a Safe |
| Policy fee recipient / reserve address | Receive fees / hold capped reserve shares | No configuration authority from beneficiary status. `claimFees` is permissionless to configured recipient; reserve exits ignore reserve caps | Fee recipient / reserve seat |

Policy parameter timing is exact, not simply “risk decreases instantly”:

| Parameter | Immediate direction | 48-hour direction |
|---|---|---|
| 0 protocol fee bps | Decrease/unchanged | Increase, up to 20% |
| 1 fee recipient | Cancellation only | Any address assignment, including first assignment |
| 2 per-action cap, 3 rolling cap, 5 slippage bps | Decrease/unchanged | Increase |
| 4 minimum interval, 6 minimum idle bps | Increase/unchanged | Decrease |
| 7 reserve address | Cancellation only | Any address assignment, including first assignment |
| 8 reserve ratio, 9 reserve absolute cap | Decrease/unchanged | Increase |

Policy cancellation is immediate. Opening engines ignore reserve limits entirely. An external
zero-fee policy may later change adapter-yield/post-lock fees through this governance. An opening-owned
policy has no opening forwarding API, so those owner powers are inaccessible through the opening.
Permissionless engine withdrawal, harvest, fee claims and bounded recenter are not privileged roles.

## Stock calendar and mark (T17e)

Recommended owner seat: market/issuer governance (the existing `RWA_ORACLE` test seat; independent
market Safe for production). This maps source authority only and records no deployment or role grant.

| Contract / role | Power | Delay / limits |
|---|---|---|
| `MintwareMarketSessions` owner | Publish ordinary holidays; replace weekly/DST schedule; remove ordinary closures | Ordinary additions need ≥48 h notice. Schedule replacement and removal use content/interval-bound 48 h proposals; seven-day expiry after ETA |
| Calendar owner | Add an emergency closure; propose/apply/cancel its removal | Add immediately with start ≥ now; subtracts calendar session-time totals only, never increases feed age; the direct-feed mark does not consume those totals. Removal waits 48 h with seven-day expiry; approvals bind closure kind and interval |
| Mark owner | Propose/apply/cancel required-probe drops | Named nonempty subset only; 48 h delay, seven-day expiry after ETA. Supported selectors remain inspected after dropping their required status |
| Anyone | Observe unexpected corporate actions; acknowledge settled multiplier changes | Observation starts the conservative window when needed. Acknowledgment requires post-window, post-settle valid live feeds and issuer/sequencer checks. Ordinary feed updates need no transaction |

Both owners use two-step handover with renounce disabled. Replacement restarts and handover preserves
pending ETAs; current owner applies/cancels. Neither contract has custody, withdrawal permissions or
authority over complete in-kind exits. Full operating semantics live in the
[stock-lane specification](../rwa-on-engine.md#stock-lane).

## Adapters and Earn

Sources: [Idle](../../../contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol),
[ERC-4626 adapter](../../../contracts-v4/src/vaults/MintwareERC4626YieldAdapter.sol),
[Earn](../../../contracts-v4/src/payments/MintwareYieldVault.sol).

| Contract / role | Power | Delay / limits | Recommended holder |
|---|---|---|---|
| `MintwareIdleYieldAdapter` owner | Set vault once if unbound; set deposit cap; ownership handover | Immediate; no withdrawal cap | Protocol governance, or market governance for issuer-owned custody |
| `MintwareERC4626YieldAdapter` owner | Set vault once if unbound; ownership handover | Immediate; underlying/source fixed at construction | Protocol/market governance |
| ERC-4626 adapter owner | Set/apply/cancel per-block withdrawal cap | Lower throughput, including unlimited→finite: 48 h. Higher throughput or zero (unlimited): immediate. Re-propose restarts ETA; instant/unchanged clears pending change | Same owner |
| Either adapter bound vault | Deposit, withdraw and fraction withdrawal | Immediate caller binding; source liquidity and token restrictions apply. Quantity source-share transfer is not redemption-cap gated | Engine or Earn contract, not an operator EOA |
| `MintwareYieldVault` owner | Pause/unpause deposits and mints; bind gateway once; bind policy once while empty; ownership handover | Immediate; withdrawals/redeems not paused; policy binding cannot occur after supply exists | Protocol governance |
| Earn gateway | Register a member destination and `gatewayRedeem` | Only one bound gateway; destination must agree with its current buffer and redemption pays that destination | `MintwarePaymentGateway` contract |
| Earn fee recipient | Receive accrued fee shares | Policy-controlled beneficiary; anyone may trigger `accrue` | Fee recipient |

**Parked but retained:** [MintwareMultiVenueYieldAdapter](../../../contracts-v4/src/vaults/MintwareMultiVenueYieldAdapter.sol)
is excluded from the audit. Its owner can immediately set keeper/curator, maximum venue weight,
maximum yield bps, lending/buffer limits and venue caps. Trusting a new venue requires a first call
and a second confirmation at least 48 h later; false revokes/cancels immediately. Owner or keeper
(`onlyCurator`) can immediately set venue weights and rebalance within trusted bindings/limits.
Only the bound vault can deposit/withdraw; `moveChild` is self-only. Constructor requires a nonzero
vault, so its one-time `setVault` has no normal post-construction use. Ownership is two-step/no
renounce. These immediate controls are intentionally documented, not silently treated as following
engine keeper delays. Recommended holder: governance Safe plus separate curator if a future audit
admits this product. `withdrawFraction` is unsupported here; do not assume the included adapters'
quantity-exit guarantees extend to this parked adapter.

## RWA and liquid hooks, wrapper and mark

Sources: [appraisal hook](../../../contracts-v4/src/rwa/MintwareRwaAppraisalHook.sol),
[liquid hook](../../../contracts-v4/src/rwa/MintwareLiquidHook.sol),
[wrapper](../../../contracts-v4/src/rwa/MintwareRwaWrapper.sol),
[Chainlink mark](../../../contracts-v4/src/vaults/ChainlinkUsdRatioMarketMark.sol).

| Contract / role | Power | Delay / limits | Recommended holder |
|---|---|---|---|
| `MintwareRwaAppraisalHook` owner | Pin verified pool key/factory/quote, bind vault, initialize permitted pool, set guardian; ownership handover | Immediate setup with one-time bindings and initialization checks; guardian rotation immediate | Market/issuer governance |
| Appraisal hook owner | Initial source/provider selection | Once before initialization; oracle requires pinned key. Later changes use proposal even before launch | Market/issuer governance |
| Appraisal hook owner | Propose/apply/cancel source/provider (including appraiser rotation) | 48 h for apply; replacement restarts ETA; cancel immediate. Checkpoint expiry, cadence and drift history are preserved; oracle apply checks live step/drift compatibility | Same owner |
| Appraisal hook owner | Propose/confirm appraisal config (bands/fees/movement/cadence etc.) | Immediate before pool binding; 48 h after. Age/grace cannot change after pool key pinning. No standalone config-cancel function; replacement restarts proposal | Same owner |
| Appraisal hook owner / guardian | Pause trading | Immediate; removal/collection never gated | Owner / guardian |
| Appraisal hook owner | Resume trading | Immediate; no guardian resume or public timeout | Market/issuer governance |
| Registered appraiser | Authenticate initial/subsequent observations, price/tick, report identity, validity and source generation | No transaction role; signed observations subject to expiry, increasing observation times, nonce, cadence, step and rolling absolute drift checks. Identity changes wait 48 h | Appraiser |
| Appraisal relay | Submit a signed observation or refresh admitted oracle | Permissionless, no keeper role, grant or rotation API. Relay cannot choose an unsigned oracle/appraisal value | Any relay |
| Appraisal hook bound vault / PoolManager | Add/remove/collect and invoke pool callbacks | Bound engine is sole LP; new risk requires permissions. Removal/collection ignore permission revocation and mark/trading pause | Engine / PoolManager contracts |
| `MintwareLiquidHook` owner | Initialize exact single dynamic-fee pool, set guardian; ownership handover | Immediate; initialization requires fresh reference inside core band. Mark binding immutable | Market governance |
| Liquid hook owner | Propose/confirm liquid fee/band/fallback/MEV config | Immediate before initialization; 48 h after, replacement restarts ETA; no standalone cancel method | Market governance |
| Liquid hook owner / guardian | Pause swaps | Immediate; add/remove/collection independent of pause/mark | Owner / guardian |
| Liquid hook owner | Resume swaps | Immediate; no guardian resume or public timeout | Market governance |
| `MintwareRwaWrapper` issuer | Propose/confirm allowlist additions; remove approval/cancel pending addition | Add 48 h; remove immediate. Pending additions from prior issuer epoch cannot be confirmed | Market/issuer governance |
| Wrapper issuer | Propose/cancel issuer successor | Proposal establishes +48 h ETA; cancel immediate | Current issuer Safe |
| Wrapper pending issuer | Accept issuer role | After 48 h, only nominated successor; no renounce path | Successor issuer Safe |
| Wrapper issuer | Freeze/unfreeze (if enabled); pause/unpause new async requests; fulfil async redemption | Immediate. Fulfilment earmarks existing backing at live conversion, not an issuer-selected exchange rate. Request pause does not pause already-claimable redemption; native freeze/transfer controls can still block delivery | Issuer Safe |
| Wrapper approved participant | Deposit/mint backed units | Immediate within custody/underlying permission checks; approval additions above | Approved user's wallet/controller |
| Wrapper controller / delegated operator | Set/revoke operator, request/cancel/claim async redemption on authorized controller's behalf | User grant/revoke immediate; claims require fulfilled reserve and transfer/freeze checks; operator/allowance paths do not confer issuer power | User/controller/operator |
| Wrapper fixed fee sink | Receive minted surplus recovery shares | Constructor-fixed recipient; anyone can trigger `recover`, nobody selects an arbitrary payout destination | Treasury fee sink |
| `ChainlinkUsdRatioMarketMark` | No local privileged role | Feeds/identities/age/sequencer parameters immutable; upstream feed governance is external trust | No Mintware owner seat; review upstream provider governance |

External permissions adapters/factory/checkers and native issuer tokens are outside the counted
Mintware source, but their ownership, wrapper trust, LP/swap flags and custody permissions must be
verified during installation. SHOULD use test issuer governance on Base Sepolia and an issuer Safe
on mainnet where those upstream implementations allow it. Their distinct delay rules must be reviewed
from the pinned dependency and deployed configuration; this table does not invent a universal 48 h
upstream delay or assert unseen live permissions.

## Opening

Sources: [opening](../../../contracts-v4/src/opening/MintwareMarketOpening.sol),
[hook](../../../contracts-v4/src/opening/MintwareOpeningHook.sol),
[engine](../../../contracts-v4/src/opening/MintwareOpeningMarketEngine.sol).

| Contract / role | Power | Delay / limits | Recommended holder |
|---|---|---|---|
| `MintwareMarketOpening` immutable admin | Bind hook once; bind engine/adapters/guardian once before participation under setup checks | Immediate phase-limited setup. Constructor fixes adapter runtime allowlist. No admin replacement or arbitrary engine-owner forwarding | Opening admin |
| Opening immutable team | Commit team tokens at the configured price; claim unused/refunded tokens or unlocked team shares | Commit at setup; successful opening's shares locked at least 90 days. Failed/refunded phase returns team tokens without successful-open lock. Nobody may release successful-open shares early | Team treasury |
| Opening configured guardian | `pauseEngine()` once after successful open | Immediate one-shot; cannot pause pre-open or renew/replace guardian. Engine guardian slot remains zero | Guardian |
| Anyone | `resumeEngine` after the single pause; advance close/refunds | Resume after one day; engine timeout also available. Close after deadline in bounded batches; abandon after deadline +14 days. No keeper monopoly | Permissionless |
| `MintwareOpeningHook` opening admin | Propose/apply/cancel one outside mark switch after open | 48 h; replacement resets ETA; cancel immediate. Apply checks live units, identities, age and exact engine spot band. Irreversible, no second source or spot fallback | Same immutable opening admin Safe |
| Opening hook / engine / PoolManager | Fee routing, share/liquidity checkpoints, initialization and callbacks | Contract-only caller boundaries, no human role or discretionary delay | Bound contracts |

The hook has no owner. Team/admin status does not give authority to sweep fee/share dust or shorten
the lock. An admin-selected external policy may later affect yield/post-lock fees as specified above.
The opening itself owns its engine, so recommending a Safe as that engine's direct owner would be wrong.

## Refill gateway

Source: [MintwarePaymentGateway](../../../contracts-v4/src/payments/MintwarePaymentGateway.sol).

| Role | Power | Delay / limits | Recommended holder |
|---|---|---|---|
| `DEFAULT_ADMIN_ROLE` | Grant/revoke admin roles; manage relayer/pauser grants | **Admin-role grants remain immediate**; constructor bootstraps admin with relayer/pauser. New relayer/pauser grants queue +48 h then admin applies; replacing restarts delay, active grant no-op. Revoke/cancel immediate, clearing pending grants | Protocol governance Safe |
| Default admin | Set/confirm/cancel member/global caps | Effective increase waits 48 h; tightening/unchanged immediate and clears proposal. Zero means default, not no refills; increase via default is still delayed. Caps bounded by immutable decimals-scaled maximum | Protocol governance Safe |
| Role holder | Renounce own role | Immediate and clears own pending grant; gateway is not Ownable and does not share the no-renounce restriction | Respective role holder |
| `RELAYER_ROLE` | `refill(refillId, member, shares)` | Immediate once role active, subject to pause, unique refill ID, member destination, Earn authorization and remaining daily caps. Cannot select arbitrary receiver | Gateway relayer |
| `PAUSER_ROLE` | Pause **and unpause** refills | Both immediate; no auto-heal. Does not pause direct Earn exits | Gateway pauser Safe |
| Member | Propose/accept/cancel/revoke own buffer destination | New destination +48 h and acceptance by member; cancellation/revocation immediate | User's own wallet |

Constructor bootstrap and immediate admin grants mean a blanket statement that “all gateway role
grants wait 48 hours” is false. Mainnet handover should verify the complete active role membership
and pending proposals, not merely the owner field (there is none). This is a future deployment check,
not a claim that a gateway was deployed or handover performed in T14.

## Remaining source and exclusions

`IMarketAdapterBinding`, `IYieldAdapter`, `IMarketAssetMark`, `IYieldVault`, `MWAdapterCall`,
`MWAdapterYieldStorage`, `MWBoundedMarkRead`, `MWExactTransfer`, `MWMarketShareMath`,
`MWMarketValuation`, `MWV4PositionEngine`, `MWV4PositionMath`, `MWV4Settlement` and
`MWV4TickSpacing` expose no independent governance role. `MWTimelockedRiskParams` supplies internal
48-hour numeric mechanics inherited by the gateway; its caller enforces authority. Interfaces declared
inside implementation files do not add deployed administrative seats.

`AIAttribution` is a separate mainnet product outside this scope; its owner/oracle/campaign roles
require its own deployment/audit record. Retired weighted distributor and direct Aave adapter roles
are not part of the current install. MultiVenue is included above solely to document the parked boundary.

Before source freeze/redeployment, choose the actual chain-specific Safes/operators and record
verified role acceptance, pending proposals, constructor bindings and runtime hashes. No current
on-chain role or deployment parity was verified for this documentation ticket.
