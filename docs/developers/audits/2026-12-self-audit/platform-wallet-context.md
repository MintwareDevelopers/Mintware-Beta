# Platform wallet context (context only)

Commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`. Read BRIEF, STATE, CLAUDE, web3/security rules and relevant closeout records. RTK.md was absent at the worktree root. No network, signing, broadcasts, runtime authentication or secret-file reads. This is a map of invariants and open questions, not findings.

## Reachability and trust boundaries

- Public Personal routes include Swap, MarketEngine, Portfolio and RWA screens (STATE.md). Org pages remain reachable behind V2AppGate: `app/app/org/(guarded)/layout.tsx:10`, `app/app/org/[slug]/(guarded)/layout.tsx:9`. Invite acceptance is deliberately outside that gate. V2AppGate renders access UI based on the unlock cookie (`components/web2/V2AppGate.tsx:9`); API authorization must be checked independently.
- Retired LP Gateway mechanics, campaign signing builders and Arc/Lithic are not assumed live. Some names remain in live MarketEngine message builders. Agentic console is default off per STATE, so its prepared-transaction signer is not treated as a live public money path.
- Browser wallet identity, signed API authority, Privy identity and org database membership are separate boundaries. `MwAuthGuard.tsx:21` bypasses UI routing in development; it supplies no server authorization.

## Provider and identity map

- `components/web2/providers.tsx:15`: nonempty public Privy app ID chooses Privy; absent ID gives noop login/auth context with wagmi provider at :183.
- Privy permits wallet/email, Ethereum only; automatic embedded wallet creation disabled (:18-38). Session bridge waits for Privy/wallet readiness + authenticated + zero wallets before `createWallet` (:140-148). A component-lifetime ref allows only one attempt (:139-143). Nothing found resetting it on logout, changed user or error.
- Active wagmi wallet is first Privy embedded wallet, else first external (:204-205). This is the policy establishing default signer preference.
- `lib/web3/wagmi.ts:9` declares Ethereum, Base, Arbitrum, Base Sepolia; public HTTP transports and SSR cookie storage. MarketEngine makes its own dynamic chain/client for additional supported registry chains (`components/earn/useMarket.ts:135-146`).
- `useMintwareIdentity.ts:46-65` uses connected wagmi address first, else embedded-wallet address; canTransact means any address exists. Actual connector/signer readiness remains caller responsibility.
- Role cookie is only a routing hint, as comment states (`providers.tsx:117-128`); role is derived from Privy metadata client-side. Server re-derivation was not traced here.

## Signed API operations

### Shared verifier

`lib/web2/routeHandler.ts:303-365` parses request JSON, checks 15-minute absolute freshness (:318), parses signed JSON, compares signed issuedAt with body (:334), checks declared route action (:338), recovers EIP-191 signer and compares body address (:345-354). No generic payload/path/method/domain or one-time nonce binding exists in this block. Route-specific binding is required for additional intent. Prior closeout explicitly describes this design in `docs/developers/audits/closeout/offchain-pocs-flipped.md:71`.

### Org

All live org pages use `lib/org/signedFetch.ts:14-20`: canonical message is **only action and issuedAt**; payload/address are appended to JSON request. URL and method are supplied separately. Org ID, recipients, amounts, member ID, role, email, treasury address, invite and names are not signed by this helper.

| Caller | Action/consumer | Established checks and assumptions |
|---|---|---|
| roles page :49/:71; control/setup :58 | members POST/PATCH | `app/api/orgs/[id]/members/route.ts:15-18` checks database owner; read and mutation use same action (:37/:56). Mutation reads memberId/role from body (:47-52), scoped to org. Nothing found authenticating these fields or distinguishing read vs write intent. |
| roles page :58 | invite | handler owner check at `invite/route.ts:54-63`; email/role from unsigned body (:46-48), inserts :67. |
| fund page :57 | treasury PATCH | owner check `treasury/route.ts:121-124`; vault/chain from body (:115-119); supported chain + ERC4626 snapshot (:126-131). |
| pay/payroll pages | org pay | `pay/route.ts:31` parses unsigned legs; membership/role :48-61; daily cap :65; NAV :74-77. Records ledger entries only, no on-chain settlement (:95-118). |
| new page :33 | org create | action-only message; name/slug unsigned. |
| accept page :57 | org accept | invite and org unsigned; `accept/route.ts:36-45` checks pending invite; EAS attestation occurs before guarded invited->active database transition (:48-72). |
| activity/cards pages | signed reads | Separate action strings for spend, cards-list and cards-events, but org path remains unsigned. |

Open assumption: signatures prove generic action-class authority for 15 minutes rather than consent to a specific request. Nothing found in these handlers adding body/path/method binding or one-time consumption. Parent should decide security significance and deduplicate any prior finding.

### MarketEngine records

`components/earn/useMarket.ts:169-194` waits for successful transaction receipt before requesting record signature. Message includes action, signer address, tx hash, pool and timestamp (`signedActionMessages.ts:347-382`). Client still reports record failure separately from on-chain completion.

`app/api/gateway/deposit/route.ts:12-14` and withdrawal use bindSignedRecord; `lib/gateway/recordAuth.ts:25-49` compares signed tx/pool then consumes message hash in per-process memory. Server identifies verified registry engine, checks successful receipt and matching depositor event (:22-44), inserts receipt-derived data (:46), treats unique conflict as idempotent. Durable replay anchor is event ledger. Prior O-10/R-6/HO-12 explicitly discussed here; do not report generic factory absence as if this route lacked binding.

### Referral and profile

- GlobalReferralGate mounts useReferral for connected wagmi address (`providers.tsx:78-100`).
- Referral prompt and pending-link auto-flow sign full referred/refCode/issuedAt message (`RefCodePrompt.tsx:58-76`; `useReferral.ts:140-156`). Server rebuilds exact message, freshness-checks and recovers referred wallet (`app/api/(rewards)/referral/apply/route.ts:58-78`). Insert ignores duplicates by referred (:118-125).
- Connect flow deliberately sends only address (`useReferral.ts:108-116`). `auth/connect/route.ts:64-96` makes signature optional; existing profile call updates last_seen and activates pending referrals (:110-122), and handler uses auth:none (:193). Comments rely on Privy login, but no Privy proof is submitted by this caller or validated in this path. Referral eligibility uses last_seen as 24-hour gate (`referral/apply/route.ts:100-112`).
- Live Portfolio mounts ProfileEditPanel (`app/app/(personal)/portfolio/page.tsx:71`). Client sanitizes and signs all editable fields (`ProfileEditPanel.tsx:49-70`); server rebuilds sanitized message and recovers owner (`app/api/(web2)/profile/route.ts:88-110`).

## Transaction-signing flows

- **Swap:** public Swap -> SwapWidget -> useQuote -> server quote proxy -> lifi adapter -> useSwap. `hooks/useSwap.ts:107-137` approves quote-provided target for sell token, exact bounded amounts via approvalAmounts, checking successful approval receipts. Static call precedes send (:143-150), swap success requires receipt success (:154-161). `lib/web2/providers/lifi.ts:134-140` sends quote to/data/value on current walletClient.chain. Assumption: quote remains bound to selected wallet/chain/tokens/amount and trusted provider supplies correct calldata. No final comparison of quote chain ID to current chain found in sender.
- **Quote lifecycle:** `useQuote.ts:79` retains old quote when fetching; :95-103 does not pass abort signal to LI.FI. Results always set state (:132); effect cleanup only clears timer (:153-155). Swap main review button is disabled while isQuoting (`SwapWidget.tsx:215-221`), but confirmation callback checks only presence of quote/tokens (:232-240). Open question: asynchronous stale results or changes while confirmation open; no runtime reproduction attempted.
- **Internal swap:** flag-gated by config; `mwInternal.ts:167-183` approves exact input; :190 gives 20-minute deadline; recipient fixed to active taker (:208), amountOutMinimum present (:207). Actual deployment/config activation not established.
- **MarketEngine:** client uses registry metadata target and connector-backed signer, explicitly switches/adds chain (`useMarket.ts:135-147`). Approval is exact, with receipt check (:209-214). Deposit and withdrawal simulations derive slippage floors (:217-220/:244-247), confirmed operations carry those floors (:230/:257), and receipt checks distinguish revert/late/record failure. Open question: reviewed state is not explicitly account/market-key bound in the Review type (:39-41); effects updating identity/metadata require runtime lifecycle scrutiny.
- **Org funding:** exact USDC approval, deposit/redeem with connected address as receiver. `fund/page.tsx:72-75` and :97-98 immediately display completed success after writeContractAsync returns a transaction hash. Nothing found waiting for receipts in these functions. Parent should verify user-facing failure implications.
- **Org control:** Safe initializer from selected signers/threshold, configured factory; waits receipt and extracts Safe address (`control/setup/page.tsx:73-90`). Ownership transfer waits receipt but does not check status before done (:101-107). Actual MintwareYieldVault inherits one-step Ownable (`contracts-v4/src/payments/MintwareYieldVault.sol:19`), so two-step pending-owner semantics are not a concern for that contract.
- **Card buffer:** holder must match card member; propose/accept/revoke tx includes configured gateway chain. UI accurately says submitted, not mined (`cards/page.tsx:83-95`). Rail is explicitly pre-enable (:106-107).
- **RWA issuer:** `IssuerWrap.tsx:45-82` readiness/auth/chain checks, refreshed asset report, wallet-key fencing, reviewed consent, gas estimate, persisted hash, successful receipt. `lib/agentic/issuer/setup.ts:65-78` binds reviewed admission and issuer to constructor, validates fee sink/notice. These public RWA components live despite library directory name agentic.
- **RWA holder:** `HolderWrap.tsx:30-49` refreshes state, action blocker, same chain, simulation, receipt status. `lib/agentic/holder/transactions.ts:6-13` fixes account/controller/receiver to holder and uses exact allowance.

## Coverage limits

Static context only. No wallet/provider browser session, asynchronous race reproduction, fork/RPC verification, actual dashboard settings, lockfile SDK implementation analysis, or API runtime tests. Parent owns findings, severity, reproduction decisions and wider prior-audit deduplication. Historical signing builders with no live client caller were not promoted to live issues.

