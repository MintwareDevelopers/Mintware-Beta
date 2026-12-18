# Claims self-audit

## Scope (files and commit)

- Area: **claims** — truthfulness of safety, yield, custody, audit-status and liveness statements.
- Commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`; branch `audit/2026-12-self-audit`; review date: 2026-12-17.
- Primary surfaces: `config/deployments.json`, `.claude/STATE.md`, `CLAUDE.md`, relevant product/deployment/agent/RWA/payment rules, unarchived `docs/`, and public homepage, agents, issuers, cards, RWAs, legal, risk disclosures, proof, terms/privacy and documentation routes. Imported `components/site/*` and `components/docs/*` were followed because they render the actual public claims.
- Supporting implementation: MarketEngine core/lifecycle/adapters, Earn and refill gateway, market read API, direct x402, swap quote path, AIAttribution and agentic gates/journal/schedulers. This is a claims review, not a new general vulnerability-hunting pass.
- No `app/audit/page.tsx`, public audit artifact, or `/audit` redirect was found in the checked-out route inventory. No live request was made; a production-only route cannot be excluded.
- Existing untracked audit work was present at entry and left untouched. Only new claims report/evidence/context files were created in the permitted audit directory.

## Method (what ran and what was read)

Read the brief and current state first, then routed rules and current page/component sources. Used `rg`, `git ls-files`, numbered reads and JSON inspection to inventory and trace claims. The nonarchive Markdown keyword scan matched 104 files; current overview, product, agent and relevant developer/legal documents received focused review. Dated historical reports/designs were treated as historical, not current claims. This was not a full semantic read of every Markdown file.

The audit-context-building skill supplied a delegated, bounded source-context pass; its record is `claims-context.md`. Checked prior round3 (now archived), round4, September consolidated and closeout records for related issues. Retired exploits were not rerun. CLAIMS-01 carries the prior reference for the recurring absolute-exit claim; the underlying retired F-02 exploit is not presented as reproduced. Other findings concern current wording/selectors and have no established exact prior finding. The requested `2026-10-26-v1-open-gate-register.md` and historical audit-context dossiers were not found in the repository filename inventory.

Executed:

1. `node docs/developers/audits/2026-12-self-audit/claims-evidence.cjs` — **7 assertions: 2 pass, 5 fail**, exit 1 as expected on this commit. It transpiles and evaluates the actual proof component and deployment selector locally. Known-Aave rendering and pending-record exclusion pass; unknown-source presentation, three current-contract inclusions and Chainlink prose consistency fail. External inputs are fixtures; it performs no API calls and loads no environment files.
2. `node scripts/context-sync.mjs --check` — exit 1, reports only `.claude/rules/testing.md` as stale. No synchronization or edits were performed. Existing untracked self-audit tests can affect this inventory; it is not counted as a claims finding. STATE's generated blocks passing this check does not validate its handwritten prose.
3. `git rev-parse HEAD`, status and filename/ancestor checks establish commit and coverage boundaries. No RTK.md was found in the worktree, ancestor paths or checked skill/Downloads locations.

No production network access, RPC reads, broadcasts, transactions, paid APIs, environment-file reads or secret-value inspection occurred. Contract evidence below is static source analysis and committed provenance, not a fresh attestation of deployed bytecode.

## Summary table

**11 findings: critical 0 · high 0 · medium 0 · low 0 · info 11.** Ten confirmed source/record mismatches and one likely overstatement of storage guarantees. The brief classifies doc/code mismatches without demonstrated direct impact as informational; these counts do not certify contract safety.

| ID | Severity | Confidence | Finding |
|---|---|---|---|
| CLAIMS-01 | info | confirmed | Unconditional exit promises exceed the supported withdrawal behavior |
| CLAIMS-02 | info | confirmed | Custody copy omits operator discretion over pooled assets |
| CLAIMS-03 | info | confirmed | Proof page labels an unknown lending source as trading fees |
| CLAIMS-04 | info | confirmed | Current risk and yield disclosures still describe all adapters as idle |
| CLAIMS-05 | info | confirmed | Current contract reference omits active records and describes the superseded mark |
| CLAIMS-06 | info | confirmed | Current documentation still advertises retired earning mechanics |
| CLAIMS-07 | info | confirmed | Swap docs promise cross-chain execution and fee-neutral best execution |
| CLAIMS-08 | info | confirmed | Agent liveness and scheduler descriptions disagree with configured behavior |
| CLAIMS-09 | info | likely | Permanent unchangeable agent-record wording exceeds the documented storage guarantee |
| CLAIMS-10 | info | confirmed | Attribution documentation overstates independence and resistance to fabricated evidence |
| CLAIMS-11 | info | confirmed | RWA installation is described as pending despite an activated deployment record |

## Findings
### CLAIMS-01 — Unconditional exit promises exceed the supported withdrawal behavior

**Severity:** info. **Confidence:** confirmed. **Prior reference:** 2026-09-08-hacken-style-contracts F-02 / D-2 (recurring unconditional-exit claim only; retired exploit not rerun).

The homepage promises users can always take out and the shared exit panel says 'Paid in part, never stuck'. The canonical messaging document says withdrawals remain available with a stale mark and describes illiquid Earn exits generically as partial payments. MarketEngine still requires readable adapter NAV, fee collection and deliverable tokens; incomplete delivery needs a usable mark and deviation checks. Earn withdraw requires the full requested assets, whereas redeem supports partial delivery.

**Evidence:** `app/page.tsx:23`, `components/site/HomeVisuals.tsx:157`, `docs/product/framing-and-messaging.md:22`, `.claude/STATE.md:37`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:599`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:660`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:825`, `contracts-v4/src/payments/MintwareYieldVault.sol:170`, `components/docs/TrustDocs.tsx:13`.

The engine calls `_collectFees()` and both adapter NAV reads before delivery. Full pro-rata delivery without a usable mark is supported; incomplete delivery is conditional. The precise public risk reference already explains these limitations (`components/docs/TrustDocs.tsx:13`). No pause modifier on withdraw is a real property, but it does not imply every withdrawal succeeds.

**Impact.** Users can mistake permission to request an exit for guaranteed liquidity, including during source outages. This finding concerns unsupported assurances, not a newly demonstrated contract freeze or theft.

**Reproduction.** Confirmed by static comparison of the cited promises with the explicit AdapterNavUnavailable, ExitMarkUnavailable, zero-payout and InsufficientLiquidity branches. No contract runtime failure or exploit was executed.

**Suggested fix direction.** Say exits are not blocked by the engine pause but remain subject to token, pool, adapter and valuation availability. Distinguish full in-kind exits, conditional partial exits, and Earn withdraw versus redeem.

### CLAIMS-02 — Custody copy omits operator discretion over pooled assets

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The legal page denies discretionary authority and pooled user money; issuer copy says Mintware cannot move what holders put in. Users instead transfer assets into a pooled engine whose owner chooses allocation, recalls, bounded swaps and liquidity deployment. The security reference also says there is no separate keeper role despite the current module's owner-configured, timelocked keeper identity and capital operations.

**Evidence:** `app/legal/page.tsx:44`, `app/legal/page.tsx:72`, `app/legal/page.tsx:87`, `app/issuers/page.tsx:72`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:340`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:379`, `contracts-v4/src/vaults/MintwareMarketEngineCore.sol:441`, `contracts-v4/src/vaults/MintwareMarketLifecycleModule.sol:197`, `components/docs/TrustDocs.tsx:35`.

These capital operations do not expose an arbitrary payout-recipient drain. Keeper configuration waits 48 hours (`MintwareMarketLifecycleModule.sol:197`), and keeper allocation/deployment is policy-bounded (`:268`). Do not infer that every historical deployed engine includes the latest keeper module. This finding makes no determination about whether a legal regulatory regime applies.

**Impact.** Readers lack an accurate account of who can change portfolio exposure after entry. This is an operational trust disclosure mismatch; it does not establish arbitrary asset seizure, possession of user wallet keys, or a legal custody classification.

**Reproduction.** Static call-flow review: deposited tokens enter engine custody; onlyOwnerOrSelf allocation/deployment operates the pooled balance without collecting fresh approvals from each holder. The current lifecycle module exposes keeperConfigure and keeper allocation/deployment. No transactions or role-abuse reproduction were attempted.

**Suggested fix direction.** Separate wallet-key control and ownership of shares from operator control of pooled capital. Document owner and keeper powers, their bounds, and which deployed versions actually include them.

### CLAIMS-03 — Proof page labels an unknown lending source as trading fees

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The proof page promises source information read from the network, but its conditional renders 'Trading fees' for both null and 'unknown' lending. The API explicitly distinguishes no lending from an unreadable or unrecognized lending source.

**Evidence:** `app/proof/page.tsx:15`, `components/site/ProofMarkets.tsx:26`, `app/api/gateway/markets/route.ts:31`, `lib/gateway/lending.ts:18`, `lib/gateway/lending.ts:32`.

`app/proof/page.tsx:16` renders `ProofMarkets`. The actual expression at `ProofMarkets.tsx:26` chooses “Trading fees” unless lending is truthy and different from `unknown`. `readLending` intentionally returns `unknown` on failed reads; the route preserves it. The evidence script stubs external inputs, not the label expression.

**Impact.** A failed dependency read hides uncertainty about lending exposure behind a positive source label. No change in transaction authorization or fund movement is established.

**Reproduction.** node docs/developers/audits/2026-12-self-audit/claims-evidence.cjs — the actual ProofMarkets TSX is transpiled and rendered with a mocked useMarkets result containing lending:'unknown'. The expected unknown disclosure fails; actual label is Trading fees. Known Aave rendering passes.

**Suggested fix direction.** Render a separate unknown/unavailable earnings-source state. Preserve the API's distinction between null and unknown through the proof view.

### CLAIMS-04 — Current risk and yield disclosures still describe all adapters as idle

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

STATE says earnings are fees only and lending is not switched on while naming an exception in the same sentence. Legal bright line 4, risk disclosures and engine/risk docs still describe current adapters as custody-only or external lending as future. The manifest records the WBTC/USDC test market lending spare dollars through Aave and production registry admission on December 17; current Aave adapter code supplies funds to the lending pool.

**Evidence:** `.claude/STATE.md:15`, `app/legal/page.tsx:51`, `app/risk-disclosures/page.tsx:92`, `components/docs/EngineDocs.tsx:45`, `components/docs/TrustDocs.tsx:19`, `config/deployments.json:473`, `config/deployments.json:490`, `contracts-v4/src/vaults/AaveV3YieldAdapter.sol:110`.

Legal bright line 3 already acknowledges current Aave lending (`app/legal/page.tsx:45`), while bright line 4 says lending is a roadmap item (`:51`). The existing market-specific disclosure is the appropriate model. This finding does not require showing a fixed rate or treating test-token returns as real earnings.

**Impact.** Users are given inconsistent information about the source of test-market returns and current lender liquidity, solvency and availability dependencies. Correct lending language elsewhere does not reconcile the conflicting disclosures.

**Reproduction.** Static record/code comparison: config/deployments.json:481 describes the Aave market and :498 its Aave adapter; compare the blanket no-lending statements and the adapter supply implementation. This run did not reverify the recorded chain state.

**Suggested fix direction.** Describe yield per market and adapter, including the one current Aave test market, and state lender risks in present tense for that market. Remove contradictory global idle-only wording.

### CLAIMS-05 — Current contract reference omits active records and describes the superseded mark

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The public contract selector accepts only exact status strings live/testnet and its family regex excludes the lending engine and Chainlink mark. Current records use 'testnet, internal-audit-only', so even the current Base Sepolia engine and its adapters disappear. The reference says no Chainlink mark is recorded, valuation/overview copy describes fixed marks, and the LP rule points at a superseded Base engine, despite the December 14 Chainlink replacement record.

**Evidence:** `components/docs/deployments.ts:9`, `components/docs/deployments.ts:22`, `components/docs/ContractsDocs.tsx:21`, `components/docs/ValuationDocs.tsx:7`, `components/docs/Overview.tsx:35`, `.claude/rules/lp-gateway.md:23`, `config/deployments.json:31`, `config/deployments.json:428`, `config/deployments.json:473`.

The record's combined audit/environment status is not accepted by the exact `live`/`testnet` filter (`components/docs/deployments.ts:23`); its family regex separately misses the lending engine and ratio mark. The manifest says production registry registration was not applied for the ratio-mark engine (`config/deployments.json:40`), so this report does not equate recorded deployment with public admission. The contradiction concerns the public *deployment reference* and mark description.

**Impact.** Integrators cannot discover the current contracts from the purported current reference and can form the wrong oracle/dependency model. This is not evidence that all recorded contracts are admitted to the public market registry.

**Reproduction.** node docs/developers/audits/2026-12-self-audit/claims-evidence.cjs — actual deployments.ts selection omits MintwareMarketEngine, MintwareMarketEngine_Lending and ChainlinkUsdRatioMarketMark on Base Sepolia; all three assertions fail. A separate assertion confirms the stale no-entry sentence. Pending deployments remain correctly excluded.

**Suggested fix direction.** Model environment and audit status separately or explicitly normalize combined statuses; admit all current product families. Generate oracle/setup descriptions from the matching deployment record and retain registry-admission distinctions.

### CLAIMS-06 — Current documentation still advertises retired earning mechanics

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The unarchived docs entry point and linked vault overview still present Growth reputation multipliers, lock tiers, automatic idle yield and ULV as today's test product. The routed agents rule says parked USDC earns and spends in place on the Arc/YPN design. STATE retires those mechanics; the current MarketEngine uses proportional shares, AgentParkVault is recorded as idle/no-yield, and active direct x402 pays from the wallet.

**Evidence:** `docs/README.md:26`, `docs/README.md:50`, `docs/SUMMARY.md:17`, `docs/vaults/overview.md:9`, `docs/vaults/overview.md:32`, `docs/vaults/overview.md:51`, `.claude/rules/agents.md:3`, `.claude/rules/agents.md:82`, `.claude/STATE.md:63`, `config/deployments.json:166`, `lib/x402/config.ts:1`.

This targets current entry-point prose and rules, not historical code. `docs/SUMMARY.md:17` still links the vault overview as current documentation. The broad testnet/unaudited disclaimer does not explain that the advertised mechanism itself is retired.

**Impact.** Readers are promised unsupported earning, weighting and spendability behavior. Testnet disclaimers do not make the retired architecture a current implementation.

**Reproduction.** Read the current docs entry point and its SUMMARY-linked vault page, then compare STATE retirement status, the AgentParkVault record and active x402 configuration. No retired source or archived mechanism was tested or reported as an active vulnerability.

**Suggested fix direction.** Rewrite the current overview/routed rules around MarketEngine, current Earn and direct x402. Archive or prominently label the obsolete product descriptions and remove them from current navigation.

### CLAIMS-07 — Swap docs promise cross-chain execution and fee-neutral best execution

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The docs' live-service descriptions promise cross-chain swaps, an always-present platform fee, and no worse received amount than direct aggregator execution. The current quote API has one chainId and sets fromChain and toChain identically. Its 0.5% fee is conditional on treasury/integrator configuration, and it does not compare against a direct fee-free quote or enforce a price-parity guarantee.

**Evidence:** `docs/README.md:23`, `docs/swap/overview.md:3`, `docs/swap/overview.md:18`, `docs/swap/overview.md:64`, `app/api/(web2)/swap/quote/route.ts:14`, `app/api/(web2)/swap/quote/route.ts:49`, `app/api/(web2)/swap/quote/route.ts:63`, `components/docs/ProductDocs.tsx:9`.

The partly-outdated banner itself reasserts cross-chain service (`docs/swap/overview.md:3`), so that banner does not qualify away the mismatch. The current `/docs/swap` component correctly describes same-chain routing (`components/docs/ProductDocs.tsx:9`). No actual user quote or realized slippage was inspected.

**Impact.** Users can misunderstand supported transfer routes and costs on the real-money swap surface. No actual price disadvantage or production fee configuration was measured in this offline review.

**Reproduction.** Static comparison of the quote parameter construction and conditional fee branch against the documented promises. No LI.FI requests, paid APIs or live swaps were made.

**Suggested fix direction.** State same-chain routing, the conditional configured platform fee and quote-specific execution limits. Remove unverified best-price/fee-neutral guarantees unless enforced by an explicit comparison.

### CLAIMS-08 — Agent liveness and scheduler descriptions disagree with configured behavior

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

STATE/agent README say there is no scheduler; the repository commits a daily Vercel cron and a 15-minute GitHub workflow. Deployment prose incorrectly calls Vercel 15-minute. Production pages are feature/session-gated rather than universally 404. Separately, public agent copy unconditionally says scheduled monitoring and the x402 score seller are live, while runner/seller implementations can be disabled or unconfigured and no matching runtime acceptance evidence was established.

**Evidence:** `.claude/STATE.md:50`, `docs/agentic/README.md:7`, `.claude/rules/deployments.md:45`, `vercel.json:26`, `.github/workflows/agentic-supervisor.yml:5`, `lib/agentic/supervisor/serverless.ts:17`, `scripts/agentic/scheduled-runner.ts:21`, `app/app/agentic/layout.tsx:10`, `app/agents/page.tsx:55`, `app/agents/page.tsx:65`, `lib/x402/config.ts:23`, `app/api/x402/score/route.ts:23`.

Committed schedules do not establish successful operation. The shared page gate is opt-in rather than blanket production exclusion; individual feature and session gates still apply. The public monitoring and score-seller claims need runtime evidence, but this review cannot establish whether either is currently enabled in production. The confirmed portion is the schedule/gate contradiction and unconditional presentation despite runtime configuration.

**Impact.** Operators can expect a nonexistent monitoring cadence or misread default-off as a hard production ban. Users receive an unconditional availability claim for runtime-configured services. This does not prove the actual production services are down or enabled.

**Reproduction.** Confirmed static schedule and gate comparison: vercel.json is 45 5 * * *, GitHub is */15 * * * *, serverlessRun returns disabled without opt-in, and score returns 503 without required configuration. Actual hosted enablement, migration application and successful runs were not reproduced because production access is prohibited.

**Suggested fix direction.** Distinguish implemented, scheduled, enabled and recently observed healthy states. Reconcile the two schedules and production gate wording; qualify public live labels with dated operational evidence or readiness-derived status.

### CLAIMS-09 — Permanent unchangeable agent-record wording exceeds the documented storage guarantee

**Severity:** info. **Confidence:** likely. **Prior reference:** none established.

Marketing promises a permanent record that cannot be changed. The inspected mechanism is append-only application storage: hosted PostgreSQL privileges/triggers plus an append RPC, or local fsynced JSONL. It establishes useful restrictions on application writers, but no independent immutable anchor or permanent retention guarantee was found in these paths or the reviewed operational records.

**Evidence:** `app/proof/page.tsx:22`, `app/agents/page.tsx:55`, `app/agents/page.tsx:59`, `lib/agentic/ops/store.ts:57`, `lib/agentic/ops/supabase-store.ts:35`, `supabase/migrations/20261214203006_agentic_ops_journal.sql:23`, `supabase/migrations/20261214203006_agentic_ops_journal.sql:35`.

The hosted journal has meaningful protections: application roles lack direct table grants, row UPDATE/DELETE is rejected, and the append RPC is insert-only. Recent-window query limits are not a deletion or retention policy and are not reported as data loss. The uncertain portion is the leap from these controls to a permanent, operator-independent record.

**Impact.** Readers can infer stronger durability and independence from the operator than the records establish. This is a qualification gap, not a demonstrated bypass of the database protections or evidence of altered records.

**Reproduction.** Not reproduced as record tampering: database/file administration, production installation and backups were not inspected or changed. Static review confirms the append-only application mechanisms; the broader permanence claim remains unsupported, so confidence is likely.

**Suggested fix direction.** Describe an append-only operational journal and its administration/retention boundaries. Use absolute permanence language only if an independently verifiable storage and retention commitment supports it.

### CLAIMS-10 — Attribution documentation overstates independence and resistance to fabricated evidence

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

The AI overview says scores cannot be fabricated and can be used without trusting Mintware, and says scoring actions are never self-reported. The contract authenticates an oracle's signed input rather than independently validating underlying behavior, permits the oracle to apply risk penalties, and awards interpretability points for registered-agent hash submissions without validating the referenced content. The same doc admits that content is not verified.

**Evidence:** `docs/ai-attribution/overview.md:14`, `docs/ai-attribution/overview.md:15`, `docs/ai-attribution/overview.md:42`, `docs/ai-attribution/overview.md:53`, `contracts-ai/src/AIAttribution.sol:187`, `contracts-ai/src/AIAttribution.sol:201`, `contracts-ai/src/AIAttribution.sol:233`, `contracts-ai/src/AIAttribution.sol:245`.

Readable on-chain attestations do not remove trust in their oracle or validate the content behind a submitted hash. The oracle's current signature authenticates the supplied activity values; it is not a proof of the underlying events. No instructions or test to manipulate live reputation are included.

**Impact.** Consumers can confuse independently readable on-chain state with independently validated reputation evidence. This is a trust-model disclosure issue, not a claim that deployed scores were manipulated.

**Reproduction.** Static comparison of documentation with signature verification, oracle penalty authority and content-unverified MWP submission. No fabricated submissions, oracle actions, or mainnet interactions were executed.

**Suggested fix direction.** Describe the oracle trust boundary and permissionless, content-unverified hash signal explicitly. Limit trustless wording to reading/verifying stored attestations, not the truth of the underlying evidence.

### CLAIMS-11 — RWA installation is described as pending despite an activated deployment record

**Severity:** info. **Confidence:** confirmed. **Prior reference:** none established.

STATE says the property owned-pool installation is pending and the RWA rule says nothing has been broadcast. The manifest records an October 31 owned engine, activation, seed deposit and liquidity deployment; the active RWA unit references those addresses and says live on testnet. A different, new wrapped market really is pending with null addresses, which must not be conflated with the installed property demo.

**Evidence:** `.claude/STATE.md:44`, `.claude/rules/rwa-liquidity.md:39`, `.claude/rules/rwa-liquidity.md:44`, `config/deployments.json:298`, `config/deployments.json:302`, `lib/rwa/units.ts:11`, `lib/rwa/units.ts:18`, `config/deployments.json:450`.

The installed property record expressly says swaps are disabled (`config/deployments.json:302`). The separate `MintwareWrappedMarket` record has null addresses and pending-broadcast status. Wrapper deployment alone does not prove a completed wrap, so the issuer page's “Nothing has been wrapped” sentence is not declared false on deployment evidence alone.

**Impact.** Operators and reviewers cannot reliably distinguish the existing installed demo from the pending new market. A deployment record still does not establish currently enabled swaps or real-asset support.

**Reproduction.** Static comparison of pending/no-broadcast prose with RwaOwnedPool_Engine provenance and the lib/rwa/units.ts address bindings. No transaction receipts or chain health were freshly verified.

**Suggested fix direction.** Name the specific RWA installation in each status statement: installed fictional property demo with swaps disabled, activated test wrapper, and separately pending wrapped market. Derive addresses/status from their distinct records.

## Checked and found sound

- **Mintware audit status is substantially explicit.** Homepage `app/page.tsx:25`, proof `app/proof/page.tsx:21`, risk disclosures `app/risk-disclosures/page.tsx:88` and technical trust docs `components/docs/TrustDocs.tsx:53` distinguish internal review from an external audit and gate real-value markets. No current public claim that Mintware's own engines/composition completed an external audit was found in the inspected surfaces. “Internal audit done” has repository review records behind it; it is not interpreted as all findings resolved or complete assurance.
- **Recorded mainnet versus testnet separation.** `config/deployments.json:4` lists only the fundless AIAttribution ledger under mainnet; current liquidity records are testnet. `components/docs/ContractsDocs.tsx:8` correctly distinguishes these. No record proves a live mainnet MarketEngine.
- **Pause limitation and conditional partial delivery are real.** MarketEngine withdraw has no pause modifier (`contracts-v4/src/vaults/MintwareMarketEngineCore.sol:579`); partial exits preserve shares when checks permit (`:698`). Earn deposits/mints are pause-gated, while withdraw/redeem are not (`contracts-v4/src/payments/MintwareYieldVault.sol:162`, `:170`, `:184`). This supports the narrower qualified statement, not CLAIMS-01's absolute wording.
- **Custody does not imply an arbitrary drain.** Adapter binding is one-time and checks token/vault identity (`contracts-v4/src/vaults/MintwareMarketEngineCore.sol:278`); owner operations use bounded pool/price/cash checks (`:413`, `:475`). Claims that the wallet holds shares are compatible with this model; the problem is omission of pooled portfolio discretion.
- **Current card framing is appropriately pre-enable.** `app/cards/page.tsx:5`, `app/legal/page.tsx:98`, `app/risk-disclosures/page.tsx:108` and `components/docs/ProductDocs.tsx:34` say cards are not live. The gateway refills a registered destination under relayer/cap checks (`contracts-v4/src/payments/MintwarePaymentGateway.sol:94`), not merchant settlement. No MintwarePaymentGateway deployment entry exists in the manifest.
- **Idle custody and no promised fixed yield.** The idle adapter holds/transfers underlying and reports balances (`contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol:120`, `:139`, `:150`); the AgentPark record says no yield (`config/deployments.json:166`). Homepage copy does not promise a fixed rate and discloses price losses (`app/page.tsx:24`). Its FAQ distinguishes test earning from real-money swapping (`:28`).
- **Unavailable NAV is not fabricated money.** `app/api/gateway/markets/route.ts:46` preserves failed NAV reads as null and `components/site/HomeMarkets.tsx:16` displays Unavailable. The evidence script confirms positive Aave rendering; CLAIMS-03 is the separate unknown-source label error.
- **RWA boundaries are mostly visible.** `app/rwas/page.tsx:10` labels the property fictional/testnet with trading off; `lib/rwa/units.ts:14` disclaims real value and Mintware composition audit. Pending wrapped-market addresses remain null (`config/deployments.json:450`) and are excluded by the docs selector. Installed does not mean swaps enabled.
- **Journal protections are meaningful.** The hosted journal denies direct application-role writes and rejects row update/delete (`supabase/migrations/20261214203006_agentic_ops_journal.sql:23`); its append RPC is insert-only. No application-role bypass was established. CLAIMS-09 is limited to the broader permanence promise.
- **Illustrations are labeled.** `components/site/HomeTour.tsx:29` says example rather than live numbers; the partial-exit illustration is labeled Example (`components/site/HomeVisuals.tsx:160`). These were not reported as fabricated runtime balances.

## Coverage limits

- Offline-only, as required. No actual deployment runtime hashes, constructor state, registry rows, production flags, migration application, balances, service health, scheduler runs, x402 settlement or current external audits were independently verified. Committed status is evidence of what the repository records, not confirmation of current external reality.
- No Forge, fork, Rust, full Vitest, Next build or browser suite was run. No exploit or malicious transaction reproduction was created. Executable evidence is limited to offline rendering/selection assertions; other confirmed findings are source/record contradictions. Expected failures in that script are findings, not infrastructure failures.
- `RTK.md` referenced by the supplied AGENTS instructions could not be located. No replacement instruction was invented. The missing October open-gate register and historical context dossiers limit prior-finding reconciliation. Archived round3 was read only as prior-work context; archived designs and retired paths were not assessed as active products.
- `/audit` is absent from this checkout's discovered page/static/redirect inventory. Private deck/dataroom/angel pages were recognized as gated; their underlying private pitch content was not treated as a public surface. Marketing claims about third-party mainnet activity, partner licensing, SEC exemptions, legal classifications and commercial relationships were not externally verified; no legal opinion is expressed.
- Upstream Uniswap audit PDFs exist under vendored dependencies, but their exact scope/commit coverage of Permissioned Pools was not independently verified. The qualified separation from unaudited Mintware composition was checked; this report does not certify the upstream “audited” label.
- No secrets or environment files were read. Consequently runtime-configured availability claims remain unverified rather than being called demonstrably false in production. Storage administration/backups were not inspected, so CLAIMS-09 remains likely.
- Existing unrelated audit files and tests were present in the shared worktree. Only claims-prefixed new files were created by this review; existing source, tests, configuration and migrations were not changed. No fixes were made.

