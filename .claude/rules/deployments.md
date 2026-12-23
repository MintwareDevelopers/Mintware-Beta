# Deployments and runtime configuration

## Status

The web application is deployed on Vercel. Current liquidity and Earn contracts are testnet-only and unaudited;
external audit gates real value. Address truth is [`config/deployments.json`](../../config/deployments.json).

## Current MarketEngine configuration

The V1 MarketEngine integration uses these server-only settings (set on Vercel production):

| Variable | Use |
|---|---|
| `MARKET_ENGINE_INSTANCES` | Configured engine instances / registry fallback configuration. |
| `MARKET_ENGINE_CHAIN_ID` | Chain served by the MarketEngine API. |
| `MARKET_ENGINE_RPC_URL` | Read-only chain RPC for MarketEngine verification and reads. |
| `MARKET_ENGINE_OWNER` | Expected owner during instance verification. |
| `MARKET_ENGINE_QUOTE_ASSET` | Expected quote token during instance verification. |
| `MARKET_ENGINE_CODEHASHES` | Allowed runtime code hashes for verification. |

The old `LP_GATEWAY_*` configuration for PositionManager/Staging, operator deploy/harvest, yield-source routing,
ledger, or portfolio mechanics is retired. Remaining environment reads are `LP_GATEWAY_GT_NETWORK`,
`LP_GATEWAY_DISCOVER_USDG` (fallback `LP_GATEWAY_USDG`), `LP_GATEWAY_DISCOVER_PRUNE_GRACE_HOURS`,
`LP_GATEWAY_CURATORS`, and the legacy server-to-server `LP_GATEWAY_CURATOR_SECRET`. These serve Discover
network/quote selection, pruning, curator wallet allowlisting, and its bearer fallback. `RWA_DEMO_OPERATORS`
also falls back to `LP_GATEWAY_CURATORS`.

## Lending launch wrapper (T2)

`contracts-v4/script/LaunchLendingMarket.s.sol` and its `scripts/ops/launch-lending-market.mjs` runner
require `LAUNCH_AAVE_ERC4626_VAULT`: an independently verified Base Sepolia Aave static-aToken ERC-4626
wrapper whose `asset()` is the script's test USDC. There is no default address. The script checks code
presence and asset identity before broadcasting; those checks alone do not establish Aave provenance.
The adapter's `totalAssets()` supplies the fee-net lent-value check. The historical direct Aave adapter
is deprecated in `config/deployments.json`; no replacement has been deployed and the existing engine's
one-time adapter binding cannot be changed.

Agentic MultiVenue and yield-fee fork tests now exercise the ERC-4626 path. They require both
`BASE_SEPOLIA_RPC_URL` and `BASE_SEPOLIA_AAVE_WETH_ERC4626_VAULT`, a verified WETH static-aToken wrapper.
No wrapper address is assumed; these tests check its code and `asset()` on the local fork.

## Opening installer lifecycle module (T15)

`contracts-v4/script/DeployMarketOpening.s.sol` requires `OPENING_LIFECYCLE_MODULE` with no default;
its `Install.module` input must match the strict current-source `MODULE_HASH` pin before any install steps.
`scripts/ops/launch-market-opening.mjs` requires and forwards this variable to its Forge simulation.
The current-source module is deployed on Base Sepolia at `0x3fE3a6aa3259bb2d813e135eFae55632A6d170d6` (codehash `0x73f9…9be1`, 2026-12-21, Privy RWA seat via `scripts/ops/deploy-lifecycle-module.mjs`; record `MintwareMarketLifecycleModule_v4` in `config/deployments.json`). Pass it as `OPENING_LIFECYCLE_MODULE` / `MARKET_LIFECYCLE_MODULE`. The older recorded modules do not satisfy the current pin. No engine, opening or RWA pool uses the new module yet, and on Robinhood testnet the same module is at `0xc203D43999D84A317690C0507Fd4178cEE6e7424` (2026-12-21, Privy RWA seat, `CHAIN=46630`). Neither deployment is used by an engine yet.

`MarketEngineT4Rehearsal.t.sol` retains the historical address/hash check from that record, then deploys the
current module locally. `MarketOpeningBaseSepoliaFork.t.sol` also deploys the current module locally and
passes it explicitly to the opening installer. Run both with `BASE_SEPOLIA_RPC_URL` set.
The engine, RWA owned-pool and wrapped-market installers already require `MARKET_LIFECYCLE_MODULE`;
`DeployMarketLifecycleModule.s.sol` creates the pinned module from the checked-in creation hex.

## Redeploying the test engines on current source

T16 entrypoint (dry run by default; owner runs these outside the offline coding sandbox):

```sh
node --env-file=<Privy-env> scripts/ops/redeploy-current-engines.mjs base-usdc-weth
LAUNCH_AAVE_ERC4626_VAULT=<verified-wrapper> node --env-file=<Privy-env> scripts/ops/redeploy-current-engines.mjs base-lending
node --env-file=<Privy-env> scripts/ops/redeploy-current-engines.mjs base-rwa
node --env-file=<Privy-env> scripts/ops/redeploy-current-engines.mjs rh-tusdg-tpons
```

Add `--broadcast` only for an owner-authorized testnet install. `LAUNCH_REHEARSAL_RPC=http://127.0.0.1:<port>`
selects an Anvil fork **with the original chain ID** (84532 or 46630); mine blocks on that fork so every step
gets two confirmations. Public defaults are Base Sepolia publicnode and Robinhood testnet. Optional `CHAIN`
must match the install. `privy-forge-run.mjs` gives Forge only public inputs and `--sender`, never a key or
`--broadcast`; Privy signs the validated simulation steps. The runner checks chain, sender, consecutive nonces,
zero value, CREATE predictions, funding, and no pending seat transactions; it estimates again before each send.
JSON step logs and simulation output go under `tmp/`. An interrupted send is **not resumable by rerunning**:
inspect the log/receipts and reconcile the seat lock before recovery. Never delete a lock to blindly retry.

Generic engines use `GATEWAY_ORACLE` for sender, engine/policy/adapter ownership, proposed fee recipient and
reserve. RWA uses `RWA_ORACLE` for sender, owned engine, hook and permissions adapter; its fresh policy and idle
adapters use `GATEWAY_ORACLE` protocol governance from the role map (`RWA_PROTOCOL_OWNER`). The historical
open-setter issuer/allowlist fixtures have no ownership slot. Both use `RWA_TRADER` as guardian;
RWA also registers it as appraiser. Each signer uses `<PREFIX>_PRIVY_{ADDRESS,WALLET_ID}`, optional
`<PREFIX>_PRIVY_AUTH_KEY`, and `PRIVY_APP_ID` / `PRIVY_APP_SECRET`. The RWA dry run also requests a public
EIP-712 signature through that wallet's Privy `signTypedData`, then simulates the full install with it. The
preparation pass predicts the hook and obtains its exact tick price; the appraisal retains the 30-day maximum
age, with expiry at observation + 30 days. The signed replay must preserve its nonce
and addresses. No engine keeper is granted or proposed: keeper grants take 48 hours and that seat cannot sign yet.

The current module address comes from `MintwareMarketLifecycleModule_v4` in `config/deployments.json` and
must match the engine's runtime pin before any install step. All three hookless engines retain their recorded
pools and compatible marks; live reads supply their ticks/recenter settings where records lack those fields.
Other economics follow the historical scripts (Base live mark age 90,000 seconds; fixed marks one year).
The lending wrapper is still an explicit independently verified input; code/asset checks do not prove Aave
provenance. The old direct Aave adapter cannot be rebound. No old engine or position is mutated or migrated.
RWA gets a wholly new fixture, allowlist, permissions factory/adapter, signed-appraisal hook, pool and engine;
swaps stay disabled. This is the historical bare fixture install, not a new `MintwareRwaWrapper` installation.

Funding reports use exact raw token units. Generic defaults seed $2 of each token (override with
`MARKET_SEED0` / `MARKET_SEED1`); lending keeps 13,999,999 raw WBTC and 10,000 test USDC; RWA keeps
50 fixture tokens plus 0.5 USDC. Only the existing open Aave test faucets and RWA fixture mint are used;
Circle test USDC, WETH, tUSDG and tPONS must already be funded. Pre-run balance checks apply only to
existing tokens (the Aave faucet exception is unchanged). The new RWA property fixture has no pre-run
balance requirement: the completed simulation must contain its CREATE and a mint to the seat covering
50e18 raw seed units plus the 1 raw unit used for permissions verification. After broadcasting that mint,
the runner checks its confirmed Transfer-from-zero receipt and the seat balance at the receipt block
before proceeding to seed consumption; the final engine activation/seed checks still apply. Generic liquidity
starts with half of each seed; lending keeps its original BTC/matching-USDC allocation, leaving at least 10% lent. A stale mark,
spot deviation, exhausted faucet or insufficient wrapper liquidity fails simulation before any sends.

New policies cannot instantly set fee-recipient/reserve identities: the install **proposes** params 1 and 7
to `GATEWAY_ORACLE`, retains zero fees and disabled reserve caps, and reports their on-chain ETAs. These
roles remain unset until the policy owner separately simulates and Privy-signs `configure(engine, param, 0, 1)`
after each ETA (48 hours); do not claim them as active in deployment records before confirmation. The runner
prints a verified JSON record including pending roles after broadcasting; dry-run addresses are predictions only.
Claude records the verified addresses afterward. These commands never edit `config/deployments.json`, Supabase,
Vercel, the app, or existing engines. The standalone historical lending launcher also now requires explicit
`MARKET_LIFECYCLE_MODULE`; it still creates a new pool, so use this redeploy entrypoint for T16.

## Stock testnet install and price pushes (T19, tooling only)

`node scripts/ops/stock-testnet.mjs` reuses `privy-forge-run.mjs`. It defaults to a complete
unsigned Forge simulation. `--broadcast` is for Claude's separately authorized execution; T19 does
not broadcast, load keys or modify deployment records. Chain 46630 only. `LAUNCH_REHEARSAL_RPC`
may select a local fork at `http://127.0.0.1:<port>` retaining chain ID 46630.

The caller's environment supplies Privy app credentials and each sending seat's
`<SEAT>_PRIVY_ADDRESS`, `<SEAT>_PRIVY_WALLET_ID`, and authorization key where needed. No `.env`
file is loaded by these commands, and no wallet credentials reach Forge. Install needs both
`RWA_ORACLE` and `GATEWAY_ORACLE`; `RWA_TRADER_PRIVY_ADDRESS` supplies the guardian and does not sign.

```sh
# Set STOCK_PRICE_USD to the desired TEST price, USD per raw stock token including its UI multiplier.
node scripts/ops/stock-testnet.mjs install TSLA --price "$STOCK_PRICE_USD"
# Same path for AMZN, PLTR, NFLX or AMD. Default stock seed: 5 tokens; optional smaller seed:
node scripts/ops/stock-testnet.mjs install TSLA --price "$STOCK_PRICE_USD" --stock-seed 1
# A verified external AggregatorV3 feed replaces the test feed at admission, with no contract changes:
node scripts/ops/stock-testnet.mjs install TSLA --feed "$STOCK_CHAINLINK_FEED"
# Owner price update, eight decimal places maximum, also simulate-first:
node scripts/ops/stock-testnet.mjs push-price "$STOCK_TEST_FEED" --price "$STOCK_PRICE_USD"
# Claude appends --broadcast to the exact reviewed command when authorized to send.
```

The current engine's live quote asset and manager must match `config/deployments.json`
`robinhood-testnet.MintwareMarketEngine_v4`. The existing v4 module must match its recorded
runtime pin. `RWA_ORACLE` deploys/owns the calendar, stock mark, optional TEST ONLY feed and
liquid hook, initializes the open dynamic-fee pool through the existing `0x4e59` CREATE2 path,
then transfers the selected faucet stock seed to `GATEWAY_ORACLE`. The gateway seat supplies
matching tUSDG (integer ceiling at the feed price), deploys/owns the generic engine, new policy
and two idle adapters, activates, receives all initial transferable shares, and deploys half
of each seed into full-range liquidity. The quote is explicitly assumed to be USD 1. No stock
wrapper, permissioned pool, old-engine withdrawal or keeper grant is involved.

Dry runs print stock shortfall for RWA_ORACLE and tUSDG shortfall for GATEWAY_ORACLE, plus each
seat's ETH shortfall against conservative 35M/15M gas preflight budgets. Stock is capped at one
five-token faucet claim. Fund any token deficit first (tUSDG is the existing mintable test mock);
these commands do not mint or claim tokens. A successful full simulation refines both ETH
budgets to summed transaction gas plus 30% at the current maximum gas price. ETH funding for both
seats is checked again before signing, and only simulated senders/nonces are accepted. Both
seat locks are retained on a failed/uncertain send: inspect the recorded hashes and reconcile
before retrying; never blindly rerun a partial install.

The post-send readback checks runtime hashes, calendar entries and mark configuration, pool and
mark bindings, owners/guardian, adapter bindings, activation, positive liquidity and seed-share
ownership. It prints a `Stock_<TICKER>_tUSDG` record for review/pasting into deployments.json;
it never edits that file. Fee recipient and reserve are **pending** GATEWAY_ORACLE proposals,
not active roles. Fees start at zero. The policy owner must separately simulate and Privy-sign
`configure(engine, 1, 0, 1)` / `configure(engine, 7, 0, 1)` after the recorded 48-hour ETAs.

Calendar semantics and feed limits live in [the stock specification](../../docs/developers/rwa-on-engine.md#stock-testnet-tooling-t19).
The fixture rejects mainnet deployment/updates. An external feed option does **not** authorize
mainnet installation: this command remains testnet-only.

```sh
# Offline unit/fuzz tests and the same full installer against a local v4 fixture:
bash -c 'export PATH="$HOME/.foundry/bin:$PATH"; forge test --match-path "contracts-v4/test/stock/Stock{TestnetTooling,InstallLocal}.t.sol" > /tmp/stock-local.txt 2>&1'
# Opt-in RPC fork; unset RPC self-skips. No signatures or broadcasts.
bash -c 'export PATH="$HOME/.foundry/bin:$PATH"; forge test --match-contract StockTestnetInstallForkTest -vv > /tmp/stock-fork.txt 2>&1'
```

Set `T19_ROBINHOOD_FORK_URL` for the fork test. It uses real TSLA, tUSDG, PoolManager, CREATE2
proxy and the pinned module, with test-only balance funding and the T17 issuer-storage staging
fixture. It exercises all four sessions, a split window refusing swaps/deposits, maximum-fee
swaps at the exclusive deadline while deposits still require acknowledgment, deposits after
acknowledgment, and a full in-kind exit with stale prices and both guardian pauses. This is
functional integration coverage, not evidence of faucet availability or authority to change
real issuer state.

### Real-price relay to the testnet TSLA feed (2026-12-22)

`scripts/ops/stock-relay.mjs TSLA` copies the **real** Robinhood mainnet Chainlink `RHTSLA / USD`
price (`0x4A1166a659A55625345e9515b32adECea5547C38`, 8 dp, 24h heartbeat / 0.5% deviation) into the
testnet TEST ONLY feed `0x090D…A759D5` via `stock-testnet.mjs push-price` (RWA_ORACLE Privy seat,
testnet gas only). It pushes on each new mainnet round; while the testnet market is in session it
also re-sends the last price once the copy is 45 min old, unless the real round is older than 26h.
Before any push it compares Chainlink with LI.FI's price for the mainnet token
(`li.quest/v1/token?chain=4663`) and skips on a gap above 2%; if LI.FI is unreachable it pushes on
Chainlink alone and logs that. Mainnet reads need no keys. Log: `tmp/stock-relay.log`; last mirrored
round: `tmp/stock-relay-TSLA.json`. Scheduling is a launchd job on an operator Mac
(`scripts/ops/launchd/finance.mintware.stock-relay.plist` template, every 15 min); it runs only
while that machine is on. A failed push after send keeps the seat lock: reconcile before rerunning.

### Read-only mainnet stock mark (prepared, not deployed)

`scripts/ops/stock-mainnet-mark.mjs TSLA [--broadcast]` deploys `MintwareMarketSessions` + a
`RobinhoodStockMarketMark` on Robinhood **mainnet (4663)** reading the real TSLA token
(`0x322F0929c4625eD5bAd873c95208D54E1c003b2d`, verified on-chain and by LI.FI), the Chainlink feed
above and real USDG (fixed $1). No pool, hook, engine or token transfer; nothing holds value. Mark
limits follow the real feed: 26h in session, 4 days closed. Closures under 48h notice are skipped
(the mark then refuses a stale price). The signing runner reaches mainnet only when a script
passes `allowMainnetReadOnly`, and then rejects any step carrying value. Dry run 2026-12-22:
14 steps, ~0.00021 ETH; blocked on RWA_ORACLE having no mainnet ETH.

## Other runtime settings

- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` configure browser Supabase access;
  `SUPABASE_SERVICE_ROLE_KEY` is server-only.
- One Privy app (2026-12-16): `NEXT_PUBLIC_PRIVY_APP_ID` and `PRIVY_APP_ID` must be the same app. It serves site
  logins and the server (oracle) wallets; `PRIVY_APP_SECRET` is its secret. Different ids make every
  server-side sign-in check fail closed.
- `V2_PASSWORD` gates guarded `/app` workspaces; it does not change on-chain deployment status.
- `ADMIN_SECRET` protects admin diagnostic routes.
- `EDGE_AUTH_URL` / `EDGE_AUTH_SECRET` configure the edge-auth service where referenced. They do not enable a
  MarketEngine operator lifecycle or card merchant settlement.

## Cron schedule

`context:sync` derives the schedule below from `vercel.json`. Gateway-discover refreshes candidate discovery.
The agentic supervisor performs read-only agent passes; there are no deploy or harvest crons.

`/api/cron/agentic-supervisor` runs every 15 minutes on the existing Pro project (Node,
300-second function limit, 270-second work budget). It requires the existing `CRON_SECRET`
bearer plus `AGENTIC_RUNNER_ENABLED=true` and `AGENTIC_STORE=supabase`; the new flag defaults
off. Existing production Supabase credentials stay in Vercel. The owner sets enablement;
this change does not set env, copy secrets, or apply migrations. Enable only one runner:
the unchanged T47 GitHub workflow no-ops without its required secret/configuration.

One 15-minute cron adds no service subscription on the existing Pro plan. Function time
counts toward the plan's included usage, and existing usage/overage limits still apply
([Vercel cron usage](https://vercel.com/docs/cron-jobs/usage-and-pricing)). Hosted locks
prevent overlapping Vercel invocations; budget-deferred skills resume by cadence. Only the
T47 allowlisted summary is returned/logged; errors use a fixed message.

<!-- AUTO:crons -->
<!-- generated by scripts/context-sync.mjs — do not edit by hand -->
| Path | Schedule |
|---|---|
| `/api/cron/universal-pipeline` | `30 4 * * *` |
| `/api/treasury/normalize-mev` | `0 3 * * *` |
| `/api/cron/farcaster-weekly-cast` | `0 2 * * 1` |
| `/api/cron/gateway-discover` | `0 5 * * *` |
| `/api/cron/agentic-supervisor` | `45 5 * * *` |
<!-- /AUTO:crons -->

## Scheduled agent runner (T47)

`.github/workflows/agentic-supervisor.yml` runs the read + prepare supervisor every 15 minutes
(`*/15 * * * *`) and on `workflow_dispatch`, only on default branch `main`. Runs share the
`agentic-supervisor` concurrency group (no cancellation) and a 10-minute timeout. GitHub Actions
is free for public repos on standard hosted runners; Supabase storage quotas still apply.

After applying the T46 hosted-journal migration, the owner configures repository secret
`SUPABASE_SERVICE_ROLE_KEY` and repository variable `NEXT_PUBLIC_SUPABASE_URL`. Neither is
configured by this code change. Missing either prints `store unavailable: hosted journal not configured`
and exits successfully without running skills. No signing keys or Privy secrets are used in CI.

The wrapper runs `--once --refresh --store supabase` against public Base Sepolia publicnode and
Robinhood testnet RPCs, captures the hosted report, and publishes exactly one allowlisted summary
line (run UUID, open counts by audience/type, per-entry status). No inbox titles, wallet addresses,
payloads or raw errors enter public logs or artifacts. It cannot execute transactions. See
[`agentic.md`](agentic.md#scheduled-supervisor-t47) for status semantics and lock recovery.

## Agent keeper (OS step 2 — testnet only, OFF by default)

The keeper (`lib/platform/keeper*.ts`) can send anyone-callable upkeep — today only an opening's `close()` /
`abandon()` — from the **Vercel** supervisor route only. The GitHub runner above stays read-only: it has no
Privy secrets and none should be added. Details and limits: [`agentic.md`](agentic.md).

| Variable | Where | Notes |
|---|---|---|
| `AGENTIC_KEEPER_SEND` | Vercel, server-only | `'true'` lets the deadlines check send keeper actions on testnet. Unset ⇒ reminders only. |
| `KEEPER_PRIVY_WALLET_ID` / `KEEPER_PRIVY_ADDRESS` | Vercel, server-only | A **dedicated** Privy server wallet with only test gas and no contract role; refused if it equals the gateway, root or RWA seat. Unset ⇒ nothing sent. Uses `PRIVY_APP_ID` + `PRIVY_APP_SECRET`. |
| `KEEPER_PRIVY_AUTH_KEY` | Vercel, server-only | Optional wallet-API authorization key for the keeper wallet. |

No keeper wallet exists yet; creating it and setting these is an owner step.

## Deployment record

A deployed address belongs in [`config/deployments.json`](../../config/deployments.json). Record full addresses only
when supported by a broadcast or an on-chain read; `eth_getCode` confirms code presence, not constructor state or
product readiness. Do not treat a source file as proof of deployment.

## Doc-only changes skip the Vercel build (2026-12-15)

`vercel.json` `ignoreCommand` runs `scripts/vercel-ignore-build.sh`: when every change since
`VERCEL_GIT_PREVIOUS_SHA` is under `docs/`, `.claude/` or `*.md`, nothing is built. An unknown base always
builds. The site reads no markdown at runtime; if that ever changes, narrow the exclusions.
Redeploying an already-deployed commit always builds, so changed environment variables go live.

## Build type check (2026-12-14)

Vercel's 2-core / 8 GB build container ran out of memory during Next.js's built-in TypeScript step once
the agent layer landed (SIGKILL in "Running TypeScript"). `next.config.mjs` sets
`typescript.ignoreBuildErrors` only when `VERCEL === '1'`; the full `tsc --noEmit` runs as the
**Typecheck** job in `.github/workflows/ci.yml` on every PR and push to main. Keep that job a required
check. Local and CI `next build` still type-check.

## Rate limiting

If the boot log says INACTIVE, the owner should correct the Redis REST URL and matching
REST token in Vercel Project Settings → Environment Variables for **Production and Preview**.
Use the HTTPS REST endpoint, not a `redis://` connection string; do not include quotes or whitespace.
`getRedis()` selects `UPSTASH_REDIS_REST_URL`, then `KV_REST_API_URL`, then
`STORAGE_REST_API_URL` using nullish precedence (an empty higher-priority value blocks fallback).
Tokens follow the same independent precedence with `_TOKEN` instead of `_URL`. Remove stale
higher-priority overrides and ensure the selected URL and token belong to the same database.

With the intended variables supplied securely in the owner's shell environment, run:

```sh
pnpm exec tsx scripts/agentic/rate-limit-check.ts
```

The check is offline, loads no `.env` files, prints no values, and exits 1 for missing token
or failed URL checks (present, HTTPS, parseable, `.upstash.io` host). Passing checks cannot
verify credentials or connectivity. Redeploy both Production and Preview after correcting
the variables, then confirm the runtime cold-start line says
`[routeHandler] rate limiter ACTIVE — Redis configured`. Runtime fail-open behavior is unchanged.

## Escalation alert setup and preview acceptance (T53)

Owner only; no environment variables, secrets or deployments are changed by this ticket.

1. Apply `20261215010057_agentic_alert_delivery.sql` after the T46 journal migration in an
   isolated preview database, then deploy the code to preview. The migration extends journal
   replay retention for alert identities; do this before enabling alerts. It adds no service.
2. Create a Slack incoming webhook or a Discord webhook with its `/slack` endpoint for the
   team's chosen channel. Add the URL directly as server-only `AGENTIC_ALERT_WEBHOOK_URL`
   in the preview environment, and set `AGENTIC_ALERTS_ENABLED=true`. Never paste it into
   chat, source, screenshots or logs. Leaving the flag unset disables all webhook requests.
   Existing hosted store/runner/console settings and authenticated admin access still apply.
3. **Required live-journey check, not performed by this implementation:** on the isolated
   preview deployment, have the owner use a preview-only server harness with the existing
   `reconcile` helper to insert one synthetic escalation in `base-engine:t53-preview`, with
   a unique key, type `escalation`, audience `engineer`, recipient `engineer`, empty evidence
   and title `Test escalation: please verify alert delivery.` Do not create a public test route
   or induce a real market failure. Run the preview supervisor; verify exactly one new alert
   arrives and the console says Delivered. Run it again: no second alert.
4. Use the same preview harness to reconcile that scope to an empty condition list. Run the
   preview supervisor; verify exactly one cleared notice. Run again: no additional notice.
   Save sanitized evidence: preview deployment reference, item ID, the two delivered journal
   records and channel receipt times (never webhook URLs or credentials). Also confirm an
   acknowledgment alone produces no cleared notice. Keep production untouched for this check.
5. After successful preview acceptance, the owner may apply the retention migration and set
   the same server-only settings for the intended environment. Enable only one scheduler.
   CLI delivery uses the same process environment and selected journal; no `.env` loading.
   Existing platform quotas apply; this adds no paid API, model call or subscription.

HTTP rejections retry at most three times across runs. Uncertain delivery (timeout/crash/lost
response or confirmation) is marked unconfirmed and is not automatically resent: Slack-compatible
webhooks offer no transactional idempotency. Inspect the destination before any manual recovery.
The Alerts panel remains available when delivery is off. Disable via `AGENTIC_ALERTS_ENABLED`
unset/false; removing the URL also prevents dispatch. Do not delete delivery history to retry.
