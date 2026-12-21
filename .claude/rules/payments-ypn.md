# Earn and card refill

> **Status:** testnet-only and unaudited. External audit gates real value. Arc/CCTP, Lithic, and spend-in-place
> settlement are retired and are not current payment mechanics.

## Earn vault

`MintwareYieldVault` (`contracts-v4/src/payments/MintwareYieldVault.sol`) is an ERC-4626 `mwEARN` share vault over
one `IYieldAdapter`. A pause blocks deposits and mints; withdrawals and redemptions remain callable. If the source
is illiquid, redemption pays the obtainable assets and burns only shares attributable to what was received;
unpaid shares remain with the holder. The exiting holder bears the source's exit cost through the vault's
accounting. Do not describe this as guaranteed yield or fixed APY.

With a fee policy bound, zero-supply accrual sets the high-water mark to the current virtual-share price,
including existing cash and adapter assets. The first deposit/mint rebases it to the rounded entry price
before adapter allocation, so neither pre-existing dust nor entry rounding makes principal feeable (T13b).
Source entry losses must recover before fees resume; subsequent yield uses the existing high-water-mark fee.
The regression suite `test/review-t13/YieldVaultEmptyDonationFee.t.sol` covers donations and first-entry fuzzing;
without source costs, deposit rounding loss is at most `ceil((donation + 1) / 1000)` asset base units
(mint rounding loss is at most one), with zero performance-fee shares on principal.

## Refill gateway

`MintwarePaymentGateway` (`contracts-v4/src/payments/MintwarePaymentGateway.sol`) only refills a card buffer. A
relayer calls `refill(refillId, member, shares)` to redeem the member's Earn shares to that member's registered
buffer wallet. The member proposes a destination, waits 48 hours, then accepts; a registered destination can be
revoked at any time. This contract has no `settleSpend`, no spend-from-NAV path, and no merchant-settlement
function.

Refills use per-member and global UTC-day caps in the underlying asset's base units. At construction the gateway
reads `decimals()` from the vault's `asset()` (not from its shares), stores immutable `assetDecimals`, and sets
immutable `DEFAULT_REFILL_CAP = 1_000 × 10^assetDecimals` and `MAX_REFILL_CAP = 1_000_000 × 10^assetDecimals`.
Construction reverts if asset decimals cannot be read/decoded or exceed 36; 0 through 36 are supported. Later
metadata changes cannot change the caps. These are token quantities, not dollar values or price-based limits.
The constructor remains `(vault, admin)` and the existing cap getters retain their names and `uint256` outputs.

Both cap setters reject values above `MAX_REFILL_CAP`; zero restores the default. Any increase in the effective
cap, including zero restoring a higher default, requires proposal and confirmation after 48 hours. Tightening or
an unchanged effective cap applies instantly and cancels a queued change. A single refill clips shares to the
smaller remaining daily allowance using the vault's round-down `convertToShares`; there is no separate per-refill
cap. Ledgers count only delivered assets, including partial illiquid redemptions, and reset by UTC-day bucket.
Tightening below an already-used allowance blocks further refills until the next bucket or a confirmed increase;
it does not rewrite historical deliveries. Gateway pauses and caps do not gate direct vault withdrawals.

The payment gateway risk-parameter and invariant suites run with 6-, 8- and 18-decimal assets, covering both daily
caps, individual refill clipping, timelock/zero-default transitions, destinations and protection of other holders.
Constructor unit/fuzz tests cover the supported decimal range and unreadable or malformed metadata.

Cards use Bridge + Stripe and are pre-enable. They are not a live spend rail. Do not describe purchase settlement
as coming from Earn shares or vault NAV.

## Retired payment designs

Arc/CCTP, Lithic, YPN spend-in-place, campaigns, and Treasury senior/junior issuance are retired or parked. Their
contracts, addresses, tests, and dated reports may remain in the repository as historical records; none describes
the current card-refill path.

## Pointers

- Contract map: [`smart-contracts.md`](smart-contracts.md)
- Environment and cron configuration: [`deployments.md`](deployments.md)
- Current status: [`../STATE.md`](../STATE.md)

## Earn Sepolia deployment verification (T12)

`DeployEarnSepolia` requires the broadcaster to be `EARN_ADMIN` for its configuration calls; it fails
before broadcasting if they differ. Cap environment overrides are asset base units. Defaults scale
from the asset decimals (500 global, 100 member, 10,000 idle deposit units), and immediate cap guards
use the gateway's 1,000-unit default and 1,000,000-unit maximum, for supported decimals 0–36.
New relayer/pauser grants are only proposals. The bootstrap admin already holds both roles.
`VerifyEarnSepolia` defaults to checking inactive roles with nonzero `roleGrantEta` for other seats,
including matured but unapplied proposals. After each ETA, the admin must call
`applyRoleGrant(role, account)` and rerun verification with `EARN_ROLES_APPLIED=true`; this requires
active roles with cleared proposals. No deploy or follow-up transaction was executed for T12.
