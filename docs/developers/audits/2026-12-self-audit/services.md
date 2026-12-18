# Services self-audit — 2026-12-17

## Scope

Commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`.

Requested area: `services/edge-auth` and `services/relayer`, including authentication, signing, holds, idempotency, errors, panics, and configuration fail-closed behavior.

Read all 15 edge-auth Rust source files (`chain`, `haircut`, `ledger`, `lib`, `main`, `nav`, `portfolio`, `redis_lua`, `redis_store`, `refresher`, `server`, `signer`, `store`, `types`, `webhook`), all seven relayer Rust source files (`batch`, `idem`, `lib`, `main`, `server`, `settle`, `submit`), embedded tests, the three relayer integration tests, and its `dry_run` example. Reviewed both manifests, lockfiles for build resolution, toolchain declarations, Railway manifests, and the Rust CI commands.

### Mandatory retirement boundary

The brief says not to report on retired code unless current code still calls it. This materially changes the finding population for this area:

| Evidence | Scope consequence |
| --- | --- |
| `.claude/STATE.md:63`; `.claude/rules/payments-ypn.md:3` | Spend-in-place YPN and Arc/CCTP settlement are retired. |
| `lib/x402/config.ts:23` | Current x402 constructs only the direct-payment facilitator. Other provider selections return `null`; no legacy Rust transport is selected. |
| `lib/x402/directSettler.ts:66` | Direct settlement submits through the TypeScript writer, not the Rust relayer. |
| `app/api/x402/account/route.ts:5` | The former vault parking account returns HTTP 410. |
| `app/api/orgs/[id]/pay/route.ts:6` | Org payments explicitly removed the former relayer batch wiring and record pending payment plans. |
| `lib/org/bufferRefill.ts:424`, `lib/org/bufferRefill.ts:463` | Current refill uses the oracle/Privy signer and calls `refill` directly through the TypeScript wallet client. |
| `contracts-v4/src/payments/MintwarePaymentGateway.sol:94`; `.claude/rules/payments-ypn.md:20` | Current gateway is refill-only; the old `settleSpend` architecture is not its interface. |
| `services/edge-auth/railway.json:7`; `services/relayer/railway.json:7` | Retained binaries can still be launched. A manifest does not establish that a deployment remains running or has a current caller. |

Searches of current `app`, `lib`, `scripts`, and configuration source found no executable consumer of these Rust HTTP services. Older claims in `.claude/rules/agents.md:85`, `.claude/rules/agents.md:125`, and `docs/developers/pre-audit-findings-ledger.md:78` conflict with the current assembly and higher-priority STATE record. Those claims were not treated as deployment evidence.

Consequently, legacy settlement and hold assumptions were mapped for context but excluded from current-product findings. This is **not** an approval to reactivate either service, nor proof that an independently hosted service has been decommissioned.

## Method

1. Read the brief, STATE status and deployment inventory, `CLAUDE.md`, relevant payments/security/testing/agents rules, and the referenced RTK instructions located at `/Users/nicolasrobinson/.claude/RTK.md`.
2. Applied the audit-context-building skill to map both services. Context records: [edge-auth](services-edge-context.md) and [relayer](services-relayer-context.md). These distinguish enforced checks from caller/contract assumptions; they contain no severity assignments or exploit reproductions.
3. Followed runtime assembly and current payment callers across the Rust/TypeScript/contract boundary before deciding report eligibility. Reviewed auth-before-mutation, signer inputs/domain/expiry, mutex-protected hold transitions, in-memory idempotency lifetime, provider errors, blocking-worker boundaries, startup configuration, and panic sites.
4. Reviewed prior context in the pre-audit findings ledger, August round-3/round-4 assessments, the round-4 audit README, closeout README, September audit references, and archived round-3 records as historical context only. The old off-chain spend-safety item is ledger finding **#6**; it is not reissued as a current-product finding.
5. Ran the four requested Cargo commands. Initial attempts could not unpack packages into the restricted global Cargo cache. Retried using only cached registry archives/index copied into a new audit-local Cargo home. No Cargo credentials or global configuration files were copied. Network access was disabled for Cargo; network-enabling test variables were removed from child environments.
6. Checked `git diff --exit-code -- services/edge-auth services/relayer`: clean. No existing source, tests, configuration, migrations, or lockfiles were changed. No new PoC was added for excluded retired paths. No production request, RPC call, broadcast, or transaction was made.

### Commands and results

Each command ran from its service directory using the declared Rust 1.94 toolchain (`rustc 1.94.1`, Cargo 1.94.1). The successful/retry invocations used this environment, with `<service>` replaced by its directory name:

```sh
env -u EDGE_RPC_URL -u REDIS_URL -u RELAYER_RPC_URL \
  -u RELAYER_SIGNER_KEY -u RELAYER_SUBMIT_KEY \
  CARGO_NET_OFFLINE=true \
  CARGO_HOME="$PWD/../../docs/developers/audits/2026-12-self-audit/services-cargo-home" \
  CARGO_TARGET_DIR="$PWD/../../docs/developers/audits/2026-12-self-audit/services-cargo-target/<service>" \
  cargo test
```

The Clippy invocations used the same environment and `cargo clippy -- -D warnings` in place of `cargo test`.

| Service | Command | Result | Evidence |
| --- | --- | --- | --- |
| edge-auth | `cargo test` | **Blocked, exit 101**: uncached `bstr v1.13.1`; offline Cargo refused the required download. No edge-auth tests executed. | [test log](services-edge-auth-test-retry.txt) |
| edge-auth | `cargo clippy -- -D warnings` | **Passed, exit 0**. | [Clippy log](services-edge-auth-clippy-retry.txt) |
| relayer | `cargo test` | **Passed, exit 0**: 34 unit tests executed; three environment-gated integration functions returned early. | [test log](services-relayer-test-retry.txt) |
| relayer | `cargo clippy -- -D warnings` | **Passed, exit 0**. | [Clippy log](services-relayer-clippy-retry.txt) |

The relayer harness labels the three early-return integration functions `ok`; they are **not three successful live validations**. Their guards are at `services/relayer/tests/live_gateway.rs:22`, `services/relayer/tests/live_server_settle.rs:22`, and `services/relayer/tests/live_settlement.rs:24`. Binary and doc-test targets had zero tests. Initial cache-permission failures are retained in the corresponding `services-*-test.txt` and `services-*-clippy.txt` files. Disposable audit-local Cargo cache/build directories were removed after validation; logs remain.

## Summary table

| Severity | Eligible findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 0 |
| Low | 0 |
| Info | 0 |

## Findings

No current-product finding met the brief's reachability requirement. [services.findings.json](services.findings.json) is therefore an empty array.

The empty result reflects the explicit retirement exclusion and current-caller tracing, not a claim that every retained Rust assumption is safe. No top-three issue ranking is applicable. Re-enabling the legacy binaries would require a separately scoped review against the actual callers, contracts, deployment configuration, and durable state design.

## Checked and found sound

These are narrowly bounded observations; source-only checks are distinguished from executed tests.

| Check | Evidence and result |
| --- | --- |
| Current application does not select the retired transport | `lib/x402/config.ts:24` requires `direct`; `:25` constructs the direct facilitator. The current card refill writer independently calls `refill`. This supports the retirement exclusion. |
| Missing relayer credentials/config fail closed | `services/relayer/src/main.rs:23` rejects empty/whitespace-only environment values. `services/relayer/src/server.rs:66` rejects an absent bearer; both submit handlers gate signer and RPC before submission (`:228`, `:293`). Existing unit tests passed. This does not establish the safety of arbitrary manually constructed `AppCtx` values. |
| Relayer signing uses canonical transaction encoding | `services/relayer/src/submit.rs:113` builds an Alloy EIP-1559 transaction; signing and envelope encoding bind its fields. Existing signer-recovery and encoding tests passed. Semantic authorization and contract acceptance remain separate obligations. |
| One-process reservation transition is atomic | `services/relayer/src/idem.rs:59` checks/inserts under one mutex; `:78` releases only an in-flight record. Existing reservation/duplicate tests passed. This establishes only the local transition, not durable exactly-once settlement or receipt success. |
| Basic relayer input rejection | `services/relayer/src/settle.rs:86` rejects zero amount and requires matching high-value edge fields; `services/relayer/src/batch.rs:118` rejects basic empty/zero/slippage/rail violations. Existing validation tests passed. This is not proof of signature validity or hold ownership. |
| Edge missing-secret branches | `services/edge-auth/src/server.rs:50` rejects `None`; `services/edge-auth/src/webhook.rs:71` disables processing with no webhook secret. Source inspection only; this is not a blanket claim about all malformed/empty configuration. |
| Edge signer domain and expiry construction | `services/edge-auth/src/signer.rs:75` constructs the configured domain; `:108` caps the requested validity window; `:115` includes hold, user, amount, nonce and expiry in the signed typed data. Source inspection only; authorization and replay semantics still depend on callers and the intended contract. |
| Edge high-value preconditions precede reservation | `services/edge-auth/src/server.rs:109` checks signer presence and address syntax before `:118` reserves. The subsequent `expect` calls at `:122` and `:123` have preceding checks. Source inspection only, not a proof that all panic paths are unreachable. |
| Webhook cryptographic comparison | `services/edge-auth/src/webhook.rs:26` uses HMAC-SHA256 over the raw body and `verify_slice`; `:75` checks verification before event deserialization. Source inspection only; provider interoperability and input-decoder robustness were not dynamically validated. |
| Edge store serialization and initial state | `services/edge-auth/src/main.rs:87` creates zero backing and `:95` installs `MemStore`; `services/edge-auth/src/store.rs:156` protects fresh reserve/insert with one mutex. This establishes local serialization, not persistence, replica coordination, or snapshot coherence. |

## Coverage limits

- **Edge-auth tests did not run.** The offline dependency cache lacks `bstr v1.13.1`. Successful default-target Clippy does not compile or execute the full dev-dependency test suite. No dependency version, source, or lockfile was changed to bypass this limit.
- Relayer's three live checks self-skipped. No real Gateway, settlement contract, Redis server, oracle, provider signature format, receipt/finality, or deployed signer role was validated.
- Both Clippy runs used the requested default targets, not CI's broader `--all-targets` option (`.github/workflows/ci.yml:217`, `:223`). Neither linter success nor legacy unit-test success establishes current on-chain compatibility.
- No production network access or secret inspection was performed. Retained deployment manifests cannot prove shutdown. External consumers outside this checkout and any independently running Railway deployment remain unknown; contrary evidence would change the retirement scope decision.
- The brief's exact `docs/developers/audits/2026-10-26-v1-open-gate-register.md` was absent, and no file with that open-gate name was found. Round-3 material was relocated under `docs/archive/retired-mechanics/developers/audits/round3/`; it was consulted only for historical context. No separate service audit-context dossier was present before this run.
- No live dependency-advisory lookup, fuzz campaign, forced-crash/restart experiment, multi-replica exercise, or exploitation test was performed. The audit does not claim coverage for them.
- The brief's file policy was preserved: delivered reports, context, and logs are new files under this audit directory. Existing source/test/configuration files were left intact. Key-shaped test fixtures were encountered during initial source reads; no fixture value is repeated in these artifacts, and subsequent fixture rendering omitted/redacted those literals. No `.env*` file was opened.
