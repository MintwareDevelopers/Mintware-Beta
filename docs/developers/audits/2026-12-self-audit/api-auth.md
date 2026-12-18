# Self-audit 2026-12 — area `api-auth`

## Scope

Commit `12ba2bad30876b19eb909fa03cbc3393755c91d0` (branch `audit/2026-12-self-audit`).

- All 91 `app/api/**/route.ts` files. Their auth mode, input validation, rate limits and error output are reviewed below. The 11 `app/api/agentic/**` routes appear in the inventory only, because the agentic auditor covers them.
- `lib/web2/routeHandler.ts`, `lib/auth/**`, `lib/security/**` (CSP builder only, already covered by platform), `proxy.ts`, `lib/web3/signedActionMessages.ts`, plus the helpers the routes call for auth decisions: `lib/gateway/recordAuth.ts`, `lib/gateway/curateAuth.ts`, `lib/org/inviteKey.ts`, `lib/org/requireActiveCaller.ts`, `lib/x402/*`, `lib/cards/bridgeClient.ts#verifyBridgeWebhook`, `lib/web2/farcaster.ts#verifyNeynarSignature`, `lib/deck/gate.ts`, `lib/v2/gate.ts`.
- These are referenced rather than repeated: PLATFORM-01 (`lib/org/signedFetch.ts` signs only `{action, issuedAt}`; members POST/PATCH share one action) and DATABASE-01..04 (Bridge webhook ledger RLS, schema drift, leaderboard view).

## Method

- Read `.claude/STATE.md` (Arc, Lithic, LP Gateway mechanics, campaigns and spend-in-place YPN are retired), `CLAUDE.md`, and the rules files for route-handler, api, security, deployments and agents. Also read the platform, database and claims self-audit outputs from this round.
- Enumerated every route with a script (method exports, `auth:` option, `rateLimit` option), then read each route body and followed each auth decision into its helper.
- Wrote Vitest PoCs that exercise the **real route modules** and the **real** `DirectFacilitator`/`directSettler`. The chain writer is an injected spy, the database is an in-memory fake (`lib/__self_audit_2026_12__/apiAuthFakeDb.ts`), and signing uses freshly generated throwaway keys.
  - `lib/__self_audit_2026_12__/apiAuthX402.test.ts`
  - `lib/__self_audit_2026_12__/apiAuthIntegrity.test.ts`
  - Command: `pnpm exec vitest run lib/__self_audit_2026_12__/apiAuth` → **9 passed in 2 files.** Output: [api-auth.poc-results.txt](api-auth.poc-results.txt).
- No env files were opened, nothing went to the network, nothing was broadcast, and no existing file was modified.

## Summary table

**0 critical · 0 high · 3 medium · 5 low · 2 info**

| ID | Severity | Confidence | Title |
|---|---|---|---|
| API-AUTH-01 | medium | confirmed | Public x402 settle endpoint lets anyone direct the root gas payer at any contract, including on Base mainnet |
| API-AUTH-02 | medium | confirmed | x402 score sellers serve paid data on a signature-only check and burn gas on replays and empty wallets |
| API-AUTH-05 | medium | confirmed | The paid Attribution score is served free and unthrottled at `/api/attribution/score-v2` |
| API-AUTH-03 | low | confirmed | Raw upstream error text, including the RPC URL, is returned to unauthenticated callers |
| API-AUTH-04 | low | confirmed | Unsigned `/api/auth/connect` lets anyone refresh another wallet's last-seen time and activate its referrals |
| API-AUTH-06 | low | confirmed | Any wallet can self-register as an agent, claim any ERC-8004 id and inflate its leaderboard score |
| API-AUTH-07 | low | confirmed | Deck, data-room and V2 password endpoints have no attempt limit |
| API-AUTH-08 | low | likely | Org treasury and membership reads trust an unauthenticated `?address` claim |
| API-AUTH-09 | info | likely | Curator signatures are reusable for 15 minutes and do not cover note, reason or label |
| API-AUTH-10 | info | confirmed | Documented protection layers are not wired where the docs say |

## Findings

### API-AUTH-01 — Public x402 settle endpoint lets anyone direct the root gas payer at any contract, including on Base mainnet

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Same fix as OFFCHAIN-MONEY-03.

**Severity:** medium. **Confidence:** confirmed.

**Evidence:**
- `app/api/x402/settle/route.ts:8-17` has `auth: 'none'`, no rate limit, and passes `body.paymentRequirements` and `body.paymentPayload` straight into `facilitator.settle`.
- `lib/x402/directFacilitator.ts:34-36`: `settle()` never checks `supportedNetworks`. Only `verify()` does (`:19`).
- `lib/x402/protocol.ts:98` compares the authorization's `to` with the **caller's** `payTo`.
- `lib/x402/verifyAuthorization.ts:48` builds the EIP-712 domain from the **caller's** `asset`.
- `lib/x402/directSettler.ts:42-45` keeps its own network table, which includes `base` (8453). `:111` uses `reqs.asset` as the call target. `:74-85` sends from `getOracleSigner('root')` with `gas: 150_000n`.

**Impact:** An attacker signs an EIP-3009 authorization with their own key, using their own contract as `asset` and their own address as `payTo`. The server's shared root Privy seat (also used for card/x402/treasury duties per `rules/lp-gateway.md`) then sends a transaction to the attacker contract on Base mainnet, even when the deployment advertises only base-sepolia. It pays up to 150k gas each time, with no limit on how often. That contract runs with `tx.origin` = root seat. The same path lets anyone use Mintware as a free gas relayer for their own USDC transfers, and every call adds an `x402_settle_events` row. Per memory/rules, x402 direct mode is live in production; this report did not verify that.

**Reproduction:** `apiAuthX402.test.ts` › API-AUTH-01. The writer spy receives `chainId: 8453` and the attacker contract as `usdc`.

**Suggested fix direction:** Settle only requirements the server issued: look them up by nonce/resource, and pin `payTo` to `defaultPayTo()` and `asset` to `USDC_BY_NETWORK[network]`. Enforce `supportedNetworks` inside `settle`. Put the public `/settle` route behind auth or remove it.

### API-AUTH-02 — x402 score sellers serve paid data on a signature-only check and burn gas on replays and empty wallets

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Same fix as OFFCHAIN-MONEY-01.

**Severity:** medium. **Confidence:** confirmed.

**Evidence:**
- `lib/x402/directFacilitator.ts:16-32` checks only the payload's structure and signature.
- `lib/x402/require402.ts:86-90` returns `paid: true` as soon as verify passes.
- `app/api/x402/score/route.ts:51-54` (and `scores/route.ts:72-84`) serve the score and then fire `settle` without awaiting it, ignoring failures.
- `lib/x402/directSettler.ts:84` sets a fixed gas limit, so no estimate or simulation runs.

**Impact:** A wallet with zero USDC gets every paid score. One header can be replayed until `validBefore`. Every request also makes the root seat broadcast a transfer that reverts and still costs gas, so the gas burn is controlled by the caller.

**Reproduction:** `apiAuthX402.test.ts` › API-AUTH-02. The same header from an unfunded throwaway key returns `paid: true` twice, with two writer submissions.

**Suggested fix direction:** Before serving, either settle and confirm the receipt, or at minimum check `authorizationState(from, nonce)` and `balanceOf(from)` and simulate. Record consumed nonces durably.

### API-AUTH-05 — The paid Attribution score is served free and unthrottled at `/api/attribution/score-v2`

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** In-memory per-IP and global limits (independent of Upstash), declared distributed limit, 5-min per-address cache.

**Severity:** medium. **Confidence:** confirmed.

**Evidence:** `app/api/(web2)/attribution/score-v2/route.ts:26-45` sets no `auth` and no `rateLimit`, and has no proxy rule. It runs `resolveWalletActivity` with the Chainalysis and Nansen fetchers, which is the same pipeline `getServerLegacyScore` uses for `/api/x402/score` (`lib/attribution/serverScore.ts:11-14` notes the 6-chain × 2 Etherscan fan-out). Nothing is cached.

**Impact:** The x402 product can be bypassed entirely, and scripted calls can exhaust shared provider quotas and credits. That degrades every server-side consumer of the score, including reward weighting.

**Reproduction:** `apiAuthX402.test.ts` › API-AUTH-05. 60 sequential requests all return 200, and the provider layer is called 60 times.

**Suggested fix direction:** Add a fail-closed limit and a per-address TTL cache, or limit the free route to the app session and a cached/lightweight result.

### API-AUTH-03 — Raw upstream error text, including the RPC URL, is returned to unauthenticated callers

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** createHandler returns a generic `INTERNAL_ERROR` and logs the detail; x402 settle returns fixed codes.

**Severity:** low. This becomes medium if any configured RPC URL carries an API key; that was not checked, because `.env*` is off limits. **Confidence:** confirmed for the mechanism.

**Evidence:**
- `lib/web2/routeHandler.ts:387-389` returns `err.message` from every non-`quiet` route.
- viem 2.47.4 adds `URL: <url>` to error messages (`node_modules/viem/errors/request.ts:35`), and its `getUrl` does no redaction (`errors/utils.ts`).
- `lib/x402/directSettler.ts:153` returns `transfer_failed:${e.message}` to the public settle caller.
- `app/api/orgs/[id]/treasury/route.ts:105` returns `detail: String(e)` on a public GET that reads `BASE_SEPOLIA_RPC_URL`/`BASE_RPC_URL`.
- `swap/quote/route.ts:78`, `cards/[cardId]/buffer/route.ts:52` and `gateway/curate/route.ts:154` echo upstream or database messages.
- An uncaught `readContract` at `gateway/deposit/route.ts:45` falls through to the factory catch.

**Impact:** An RPC failure, which an attacker can trigger through API-AUTH-01 by choosing a network or asset that fails, reveals the full RPC URL, including any path or query key. Database messages reveal schema details.

**Reproduction:** `apiAuthIntegrity.test.ts` › API-AUTH-03. Both `createHandler` and `directSettler` return the placeholder key embedded in a viem `HttpRequestError`.

**Suggested fix direction:** Return generic errors plus the request id, and log the details server-side.

### API-AUTH-04 — Unsigned `/api/auth/connect` lets anyone refresh another wallet's last-seen time and activate its referrals

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `/api/auth/connect` requires a wallet signature (client signs once per browser).

**Severity:** low. **Confidence:** confirmed.

**Evidence:**
- `app/api/(rewards)/auth/connect/route.ts:64-71` makes the signature optional.
- `:110-123`: the unsigned path still writes `last_seen_at` and flips `referral_records` from `pending` to `active` for the address in the request body.
- `app/api/(rewards)/referral/apply/route.ts:107-113` rejects referrers with `now - last_seen_at < 24h`, treating recency as if it were account age.
- `lib/attribution/providers/referrals.ts:45-51` rewards active plus recently seen referees.

**Impact:** A stranger can (a) permanently stop any referrer from receiving referrals by pinging connect with their address at least once every 24 h, and (b) activate other people's pending referrals and keep them looking retained, which inflates the referrer's Network signal. No auth and no rate limit apply.

**Reproduction:** `apiAuthIntegrity.test.ts` › API-AUTH-04. After one unsigned connect, a correctly signed referral/apply returns `referrer_too_new`. In a separate test, a pending referral becomes `active`.

**Suggested fix direction:** Mutate state only after a verified signature or session, gate referral eligibility on `created_at`, and rate-limit the route.

### API-AUTH-06 — Any wallet can self-register as an agent, claim any ERC-8004 id and inflate its leaderboard score

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Register verifies ERC-8004 `ownerOf` on Base (fails closed); MWP submissions no longer raise the score.

**Severity:** low. **Confidence:** confirmed.

**Evidence:**
- `app/api/(web3)/agents/register/route.ts:76-90` stores the caller-asserted `erc8004_token_id` and name.
- `agents/mwp/route.ts:31-43` adds 50 interpretability per new arbitrary hash, up to 500.
- `total_score` comes from `interpretability` (migration `20260325000001:22`) and is published by the leaderboard and by `erc8004-metadata/route.ts:36`.

**Impact:** Reputation is forgeable. A throwaway wallet can register as "Mintware", claim token #37297 and reach +500 in 10 requests. No money is gated on this score in current code.

**Reproduction:** `apiAuthIntegrity.test.ts` › API-AUTH-06.

**Suggested fix direction:** Verify `ownerOf` on-chain, and derive interpretability from verifiable artifacts with rate limiting and decay.

### API-AUTH-07 — Deck, data-room and V2 password endpoints have no attempt limit

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Unlock routes: per-IP failure limit (10 / 15 min), declared rate limit, constant-time compare.

**Severity:** low. **Confidence:** confirmed.

**Evidence:**
- `app/api/{deck,dataroom,v2}/unlock/route.ts` are not covered by `createHandler`, any `rateLimit` option or a `proxy.ts` `RATE_LIMITS` entry.
- They compare with `!==`.
- The cookie is unsalted `sha256('mw-…:' + password)` (`lib/deck/gate.ts:12,23`, `lib/v2/gate.ts:10`).

**Impact:** The investor deck, data room and V2/Team page gate can be guessed online without throttling. A leaked cookie can be cracked offline. Team data APIs are wallet-signed, so funds are not exposed.

**Reproduction:** `apiAuthIntegrity.test.ts` › API-AUTH-07. 300 wrong guesses all return 401.

**Suggested fix direction:** Add a per-IP limit, compare in constant time, and use an HMAC cookie keyed by a server secret.

### API-AUTH-08 — Org treasury and membership reads trust an unauthenticated `?address` claim

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `?address` honoured only when a verified Privy session lists that wallet.

**Severity:** low. **Confidence:** likely; this was not run as a PoC.

**Evidence:**
- `app/api/orgs/[id]/treasury/route.ts:37-45`: `privileged` is true when `?address` equals the owner or an active member, with no proof that the caller controls that address.
- `:77-98` then returns the member's supplied balance and EAS uid, NAV, on-chain owner and Safe signers.
- `app/api/orgs/mine/route.ts:11-39` lists any address's orgs and roles.

**Impact:** Privacy and data exposure to anyone who knows a member address. The on-chain owner is readable from the public vault. The code comment acknowledges this as a "known-address gate".

**Suggested fix direction:** Serve the privileged view through a signed POST or a verified Privy session.

### API-AUTH-09 — Curator signatures are reusable for 15 minutes and do not cover note, reason or label

**Severity:** info. **Confidence:** likely.

**Evidence:**
- `lib/gateway/curateAuth.ts:31-47` binds the action, request, pool, chain and engine.
- `app/api/gateway/curate/route.ts:81,105,150` persist `reason`, `curatorNote` and `pairLabel`, none of which are signed.
- The curate route has no single-use claim, unlike `lib/gateway/recordAuth.ts:40-49`.

**Impact:** A leaked signed request can be replayed inside 15 minutes (for example, to re-deactivate a pool) or have its logged text rewritten. Curator authority itself does not grow.

**Suggested fix direction:** Sign those fields too, and consume the message hash once.

### API-AUTH-10 — Documented protection layers are not wired where the docs say

**Severity:** info. **Confidence:** confirmed.

**Evidence:**
- `lib/auth/requireTeam.ts:1-12` says every team data route calls it, but `requireTeamPermission` has no route callers. Org routes rely on wallet signatures; PLATFORM-01 already covers their weak binding.
- `proxy.ts:33-47` rate-limits nine nonexistent paths (campaigns, claim, `agents/campaigns/record`), yet omits the unlock, x402 and score-v2 routes.
- `.claude/rules/route-handler.md` says every route uses `createHandler`, but avatar, the unlock routes, `team/session` and the retired 410 routes do not.
- `createHandler` limits fail open on a Redis error, timeout or missing configuration (`routeHandler.ts:191-202`).

**Impact:** The documented controls overstate the real ones.

**Suggested fix direction:** Reconcile the docs with the code, prune the dead proxy rules, and add rules for the cost-bearing and credential routes.

## Route inventory

Auth key: **SM** = `createHandler` `signed-message` with an `action` bind. **inline-sig** = the route rebuilds the canonical message and compares it strictly. **bearer(X)** = the secret it checks. **RL** = declared `createHandler` limit (fails open without Redis). **bucket** = in-memory per-IP token bucket. **proxy** = edge rule in `proxy.ts`. "410" = retired stub.

| Route | Methods | Auth | Rate limit | Touches / notes |
|---|---|---|---|---|
| (admin)/oracle/rotation | GET | bearer(ADMIN_SECRET) | — | on-chain oracle rotation state |
| (admin)/oracle/signer-check | GET | bearer(ADMIN_SECRET) | — | Privy signer resolution; returns per-role error text |
| (rewards)/auth/connect | POST, GET(405) | none, optional inline-sig | — | wallet_profiles + referral_records writes — **API-AUTH-04** |
| (rewards)/referral | GET, POST(410) | none | — | referral_stats/records read (public by design) |
| (rewards)/referral/apply | POST, GET(405) | inline-sig (referred) | proxy 10/min | referral_records insert; 24 h gate uses last_seen_at — **API-AUTH-04** |
| (rewards)/cron/agentic-supervisor | GET | bearer(CRON_SECRET), quiet | — | agentic (other auditor) |
| (rewards)/cron/card-buffer-refill | POST | bearer(CRON_SECRET) | — | Gateway refill (money); DATABASE-04 |
| (rewards)/cron/expire-proposals | GET | bearer(CRON_SECRET) | — | DB |
| (rewards)/cron/farcaster-weekly-cast | GET | bearer(CRON_SECRET) | — | Neynar post |
| (rewards)/cron/gateway-discover | GET, POST | bearer(CRON_SECRET) | — | GeckoTerminal → gateway_pool_requests |
| (rewards)/cron/treasury/sweep | GET | bearer(CRON_SECRET) | — | treasury sweep; echoes DB error text |
| (rewards)/cron/universal-{distribution-bridge,epoch-close,pipeline,trade-signals} | GET | bearer(CRON_SECRET) | — | rewards pipeline |
| (rewards)/cron/vault-weighted-epoch-close | POST | bearer(CRON_SECRET) | — | signed epoch close |
| (rewards)/treasury/{normalize-mev,sweep} | GET, POST | bearer(CRON_SECRET) | — | treasury ops |
| (rewards)/universal/trade-signal | POST | bearer(TRADE_SIGNAL_INGEST_SECRET) | — | trade_signals ingest |
| (rewards)/vault/attribution-snapshot | GET | bearer(CRON_SECRET) | — | snapshot |
| (rewards)/vault/weighted-claim | GET | none | — | public Merkle proofs (by design) |
| (web2)/attribution/score-v2 | GET | none | **none** | keyed provider fan-out — **API-AUTH-05** |
| (web2)/benchmarks/yields | GET | none | — | DefiLlama, 1 h memo |
| (web2)/farcaster/mention | POST | HMAC (Neynar, timing-safe) | — | reply cast; no replay dedupe (low value) |
| (web2)/profile | GET, POST | none / inline-sig (full payload) | RL 10/min | wallet_profiles |
| (web2)/profile/avatar | POST | inline-sig (sha256+size bound), not createHandler | — | storage upload; 2 MB cap |
| (web2)/swap/best-route | POST | none | RL 30/min | router_pools read + quoter RPC (flag-gated) |
| (web2)/swap/quote | POST | none | RL 20/min + proxy | LI.FI proxy (server-side key, fee); echoes upstream error — API-AUTH-03 |
| (web2)/vault, vaults, vaults/amplify-data | GET | none | — | public reads |
| (web2)/waitlist | POST | none | RL 5/min | waitlist upsert |
| (web3)/agents/[address], /pending, /erc8004-metadata, leaderboard | GET | none | — | public reads; metadata CORS * — API-AUTH-06 |
| (web3)/agents/mwp | POST | inline-sig | proxy 10/min | ai_agent_scores bump — **API-AUTH-06** |
| (web3)/agents/register | POST | inline-sig | proxy 5/min | unverified erc8004 id — **API-AUTH-06** |
| (web3)/wallet-link | POST, GET | inline EVM sig + Ed25519 | proxy 5/min | 410 while Solana is paused |
| agentic/** (11 routes) | POST/GET | custom (bearer access token + origin; 404 unless flags) | — | out of scope (agentic auditor) |
| cards/bridge/webhook | POST | HMAC t.v1 + freshness + event-id dedupe | — | refill/sweep (money, flag-gated); DATABASE-01 |
| dataroom/unlock, deck/unlock, v2/unlock | POST (+DELETE v2) | password | **none** | cookie gates — **API-AUTH-07** |
| gateway/activity, chain-feed, discover, markets, meta, price-history, sparklines | GET | none | bucket + RL | public reads |
| gateway/instances, positions | GET | none | — (positions: bucket) | public registry/position reads |
| gateway/curate | GET / POST | none / SM + allowlist + strict rebuild, or bearer(LP_GATEWAY_CURATOR_SECRET) approve/reject only | RL 30/min | registry writes — API-AUTH-09 |
| gateway/deposit, gateway/withdraw | POST | SM + recordAuth (txHash/pool bound, single-use) | — | receipt-verified market_engine_tx_events |
| gateway/position | GET / POST(410) | none / SM | bucket | public position read |
| orgs | POST | SM | RL 10/min | orgs insert |
| orgs/mine | GET | none | — | org list for any address — API-AUTH-08 |
| orgs/accept | POST | SM + HMAC invite key | RL 10/min | membership + EAS attest |
| orgs/[id]/invite | GET / POST | none (key-gated role peek) / SM owner | RL 30/min (POST) | org_members insert |
| orgs/[id]/members | POST, PATCH | SM owner (shared action) | — | roster / role — PLATFORM-01 |
| orgs/[id]/pay | POST | SM member + role cap | — | records spend plan only |
| orgs/[id]/spend | POST | SM member | — | ledger read |
| orgs/[id]/treasury | GET / PATCH | none (address-claim tiers) / SM owner | — | **API-AUTH-08**; `detail: String(e)` — API-AUTH-03 |
| orgs/[id]/cards/list, events | POST | SM member | — | reads |
| orgs/[id]/cards/[cardId]/buffer | POST | SM member or owner | — | card_spend_buffers config; echoes DB error |
| orgs/[id]/cards/[cardId]/activate | POST | none | — | 410 |
| orgs/[id]/cards/bridge/onboard | POST | bearer(ADMIN_SECRET) | — | Bridge issue/approve/refill (money, flag-gated) |
| pools | GET, OPTIONS | none | — | manifest, CORS * |
| rwa/live-trade | POST | none | — | 410 |
| rwa/unit | GET | none | RL 60/min + 10 s cache | Base Sepolia read |
| team/session | GET | Privy token (server verify) | — | role echo only |
| x402/account, x402/permit | GET / POST | none | — | 410 |
| x402/score | GET | x402 payment | — | **API-AUTH-02** |
| x402/scores | POST | x402 payment | — | **API-AUTH-02** |
| x402/settle | POST | none | **none** | root signer tx — **API-AUTH-01** |
| x402/supported | GET | none | — | discovery |
| x402/verify | POST | none | — | signature check only |

## Checked and found sound

- **createHandler signed-message core** (`routeHandler.ts:303-366`): the signed `issuedAt` must equal the body's fresh `issuedAt`, `action` is bound whenever the route declares one, and the recovered signer must equal `address`. Every generic signed-message route declares an `action` (checked all 15 uses). Cross-route replay of a generic signature is therefore blocked. Intra-route replay and missing payload binding are PLATFORM-01.
- **Bearer auth**: constant-time compare, read from env at request time, fails closed when the secret is unset (the dev bypass needs both `NODE_ENV=development` and an explicit flag). Admin-class routes use `ADMIN_SECRET`, separate from `CRON_SECRET`.
- **Inline-sig routes** (profile, avatar, referral/apply, agents/register, agents/mwp, wallet-link, auth/connect signed path) rebuild the full canonical message from sanitized inputs and compare it strictly. Avatar binds the sha256 and size of the uploaded bytes and sniffs magic bytes.
- **Gateway deposit/withdraw**: the signed `txHash`/`pool` must equal the body, the message hash is claimed once per process, the receipt must show success, the event must come from a *verified registered* engine for that pool, and `account` (and `recipient` on withdraw) must equal the signer. The `tx_hash` primary key is the durable backstop.
- **Curator writes**: wallet allowlist plus a strict message rebuild. The bearer path cannot register or deactivate. Registration re-verifies codehash and owner on-chain and never overwrites a different active engine.
- **Org invites**: HMAC-keyed invite id (`inviteKey.ts`, timing-safe). Accept is conditional on `status='invited'`, so a second claim cannot replace a member.
- **Org role gates**: owner-only invite, members, treasury PATCH. Pay/spend use `requireActiveCaller` with role policies (the pay route only records plans, and settlement is not implemented).
- **Webhooks**: Bridge HMAC with a freshness window checked after the MAC, plus event-id dedupe (table RLS is DATABASE-01). Neynar HMAC-SHA512 is timing-safe.
- **x402 verify cryptography**: EIP-712 domain/types match USDC, and malformed signatures and nonces are rejected. The defects in API-AUTH-01/02 are about *whose* requirements are trusted and *when* settlement happens, not the signature math.
- **Request-size guard** (256 KB on content-length) and BigInt-safe JSON. Rate-limit keys use the first `x-forwarded-for` hop, which Vercel overwrites with the client IP.
- **Privy session** (`lib/auth/session.ts`): fails closed when unconfigured, on app-id mismatch, or on a bad token. Role is re-derived from server-side metadata.

## Coverage limits

- Deployed env values were not inspected, by rule. So the following are inferred from repo memory and docs: whether `X402_SETTLE_PROVIDER=direct` is live, whether RPC URLs carry keys, and whether Upstash is configured (which decides whether `RL` limits are active).
- No deployed-site or network testing. All PoCs use spies and an in-memory DB, and verify route and library logic only.
- `app/api/agentic/**` was not reviewed (agentic auditor). Cron route bodies were checked for auth mode only. Their money logic belongs to the offchain-money and rewards areas.
- The CSP/proxy page path is covered by PLATFORM (its tests pass). The DB-side RLS/grants behind these routes are covered by DATABASE.
- `getOracleSigner` internals (Privy seat auth keys) were not re-audited; API-AUTH-01 relies only on the root seat being the gas payer.
