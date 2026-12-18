# Edge-auth context dossier

Commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`.

This is a source-context record, not a finding or a claim of deployment. The parent services audit owns test execution and severity decisions. All 15 Rust source files in `services/edge-auth/src/`, including their embedded tests, were read. Secret-bearing fixture declarations were omitted from subsequent source rendering after a fixture was encountered; no fixture value is repeated here. No environment file, runtime credential, network service, or production endpoint was accessed.

## Retirement and reachability

- `.claude/STATE.md:63` and `.claude/rules/payments-ypn.md:3` retire Arc/CCTP and spend-in-place YPN. The current refill gateway description explicitly has no spend-from-NAV path (`.claude/rules/payments-ypn.md:20`).
- Current x402 assembly constructs only `DirectFacilitator` when its provider is `direct` (`lib/x402/config.ts:22`); the old parking-account endpoint returns 410 (`app/api/x402/account/route.ts:1`). The verify endpoint calls that assembly (`app/api/x402/verify/route.ts:11`), despite its stale YPN comment at line 1.
- A search of current application/library source found no executable edge HTTP client or `EDGE_AUTH_URL` consumer. `.claude/rules/agents.md:85` still describes the former edge integration, contradicting the current assembly and the higher-priority STATE retirement record.
- The retained Railway manifest starts `edge-auth-server` (`services/edge-auth/railway.json:7`). Whether that independent deployment remains running is unknown; no network inspection was performed. The retained manifest is not evidence of live use.
- Accordingly, the retained authorization/signing architecture below must not be promoted into current-product findings without a current caller or independent deployment evidence.

## Boundaries and state

`main.rs:95` creates one `MemStore`; `main.rs:144` puts it in `AppCtx`. It has an empty NAV and no accounts initially. `main.rs:119` conditionally launches the RPC refresher. `server.rs:67` registers health, authorization, hold lookup, available headroom, and Rain webhook routes. `RedisStore` is a separate exported library backend (`lib.rs:17`), not selected by this binary.

The in-memory store holds the primary NAV, optional extra NAVs, account shares/caps/day totals, holds, and the breaker/reserve knobs behind a single mutex (`store.rs:69`). New authorization performs pruning, account and portfolio valuation, and insertion within one lock (`store.rs:156`). Settlement and cancellation alter hold status under that lock (`store.rs:187`, `store.rs:205`). State is process-local; restart recovery and replication are not established by the binary.

## Function groups and assumptions

| Group | Checks and effects | Assumptions / unresolved boundaries |
|---|---|---|
| HTTP authentication (`server.rs:50`) | Missing configured secret returns false; authorize, hold lookup, and available invoke the check at lines 94, 149, 162. Webhook uses separate HMAC verification. | Caller identity is a shared service credential, not an individual wallet identity. Nonempty credential validation at construction: nothing found (`main.rs:137`). |
| Authorization and signing (`server.rs:93`) | Parses `u128`, normalizes user text, requires signer and valid address for high-value requests, reserves, then signs. Signing error cancels the reservation. | A repeated hold identifier is expected to describe the same request. Binding of duplicate user/amount is not established by `store.rs:160`; signing uses request fields at `server.rs:125`. |
| Signer (`signer.rs:75`, `signer.rs:100`) | Parses key, binds EIP-712 domain to chain and gateway, signs hold/user/amount/nonce/expiry, caps validity to 300 seconds. | Gateway role and acceptance are external assumptions. Replay protection is explicitly delegated to the former gateway's settled-hold state (`signer.rs:98`); current refill gateway does not implement this architecture. |
| Fresh authorization (`portfolio.rs:82`) | Breaker, every leg's NAV/price age, nonzero amount, equity, cap including holds, summed liquidity, reserve floor; approve exactly the amount. | Feed units, feed decimals, vault identity, coherent balance snapshots, and realizable cross-leg settlement are upstream responsibilities. Duplicate-return path precedes these gates (`store.rs:160`). |
| Available headroom (`store.rs:221`) | Prunes and computes the minimum equity/cap/liquidity headroom. | The called function assumes fresh legs (`portfolio.rs:59`); this read path does not independently establish freshness. |
| Refresh (`refresher.rs:22`) | NAV error retains previous NAV; successful NAV is written before per-user share fetches; failed share reads are logged. Polls primary then extras. | Per-user share age and atomic publication of shares with NAV: nothing found. Calls use separate `latest` RPC reads (`chain.rs:193`, `chain.rs:233`). |
| Chain decoding (`chain.rs:216`) | Rejects short uint return data and values beyond `u128`; Chainlink round decoding rejects zero/negative/oversized answers and incomplete rounds (`chain.rs:126`). | Chain ID, configured contract ABI, decimals, and the fixed virtual offset are trusted. Numeric config parsing uses defaults; explicit decimal range validation is not established (`chain.rs:105`, `chain.rs:143`). |
| Arithmetic (`lib.rs:42`, `nav.rs:63`) | Uses U256 intermediate multiplication, floor division, zero on zero denominator, and saturating boundaries. Haircut calculation clamps its model output to 0..10000 (`haircut.rs:48`). | Oracle future-time bounds are not established: freshness uses saturating age (`nav.rs:105`). Saturation is part of the defined arithmetic, not exact equivalence for out-of-range external state. |
| Webhook (`webhook.rs:70`) | Disabled without a secret; HMAC over raw body before JSON decoding; maps lifecycle event to store action; unknown events are no-ops. | Provider's actual signature contract is explicitly unconfirmed (`webhook.rs:6`). Relayer enqueue remains TODO (`webhook.rs:85`). Signature text parsing assumes byte slicing aligns with string boundaries (`webhook.rs:34`). |
| Redis transport (`redis_store.rs:102`) | Checks NAV/price age before Lua; transport failures propagate; unknown script outcomes decline. | Single-node Redis, numeric ranges, shares/NAV coherence, and Lua/Redis number semantics are trusted. Duplicate response amount is not used by transport (`redis_store.rs:124`). This backend is not reachable from the retained HTTP binary. |
| Lua state (`redis_lua.rs:30`) | Reserve prunes expiration index, applies breaker/equity/cap/liquidity/reserve gates, updates counters and hold. Settle/release update counters and status. | Pruning depends on reading the hold hash (`redis_lua.rs:59`) while it has an independent TTL (`redis_lua.rs:100`). Mock `EXPIRE` is a no-op (`redis_lua.rs:182`); tests use Lua 5.4, while comments target Redis Lua 5.1. |

## Errors, panics, and existing verification

Malformed amount is HTTP 400; ordinary risk declines are HTTP 200 with a reason; unauthorized sensitive requests are 401; missing hold is 404; disabled webhook is 503 (`server.rs:89`, `server.rs:148`, `webhook.rs:70`). RPC failures propagate into retained/stale cache behavior. Startup binding/server/client construction use `expect` (`main.rs:147`, `main.rs:153`, `chain.rs:170`). Mutex access uses `unwrap` throughout `store.rs`; poison recovery is not implemented. Handler signing `expect` calls are protected by preceding checks (`server.rs:109`, `server.rs:122`).

Existing tests cover arithmetic, normal freshness, model monotonicity, portfolio limits, normal hold transitions, shared-id retries with identical fields, signer recovery/domain type hash, authentication, HMAC tampering, and Lua decision parity. Live-RPC and Redis tests self-skip absent their configuration (`chain.rs:395`, `redis_store.rs:197`); the parent audit must remove these network-enabling environment variables when running the requested suites. No new test or source modification was made by this context pass.

Open questions are operational: whether a retained independent deployment still runs, what role its signer retains, and whether any consumer exists outside this repository. These were not inferred from comments or historic rule text.
