import { health } from '../credit/decide'
import { liquidFeeExplanation } from '../launch/liquid'
import { copyAllowed } from './copy'
import { formatUnits } from 'viem'
import { renderFact } from '../facts/render'
import type { CapitalFact, Snapshot } from './types'

/** Closed rendering from typed fields, like T7: no model-authored financial claims. */
export function capitalFacts(snapshot: Snapshot): CapitalFact[] {
  const facts: CapitalFact[] = [
    {
      id: 'label',
      positionId: null,
      category: 'risk',
      text: 'Testnet only. Experimental software.',
      fields: ['/label'],
    },
  ]
  for (const [i,s] of (snapshot.credit ?? []).entries()) {
    const h = health(s)
    facts.push({id:`credit:${s.watch.market}`,positionId:null,category:'risk',
      text:`Borrowed ${s.debt} loan base units (${s.params.loanToken}) against ${s.collateral} collateral base units (${s.params.collateralToken}). Health ${h.healthWad ?? 'debt-free'} (1e18 scale); LTV ${h.ltvBps ?? 'unbounded'} bps vs LLTV ${BigInt(s.params.lltv)/10n**14n} bps. Liquidation at price ${h.liquidationPrice ?? 'unavailable'} (loan base units per collateral base unit, 1e36 scale; debt held fixed). ${s.errors.length || (s.backingBps !== null && BigInt(s.backingBps)<10000n) ? 'Risk escalation: price or backing is impaired; this is not a reliable exit valuation.' : ''}`,
      fields:[`/credit/${i}`]})
  }
  const units = (a: { token: string; decimals: number; amount: string }) =>
    `${a.amount} base units of ${a.token} (${a.decimals} decimals)`
  for (const [i, p] of snapshot.positions.entries()) {
    const root = `/positions/${i}`
    const add = (
      suffix: string,
      category: CapitalFact['category'],
      text: string,
      fields: string[],
    ) =>
      facts.push({
        id: `${p.id}:${suffix}`,
        positionId: p.id,
        category,
        text,
        fields: fields.map((f) => root + '/' + f),
      })
    add(
      'what',
      'what',
      p.kind === 'wrapper' && p.wrapper
        ? `wX is a wrapped claim on ${p.wrapper.underlying}, 1:1 while fully backed; anyone can redeem if the underlying accepts the receiver.`
        : p.kind === 'rwa'
        ? `Non-transferable RWA owned-engine claim: ${p.shares} shares.`
        : p.kind === 'market'
        ? `Market LP position: ${p.shares} shares.`
        : p.kind === 'earn'
        ? `Earn position: ${p.shares} shares.`
        : p.kind === 'card'
        ? 'Card buffer held on chain.'
        : 'Plain wallet quote-asset balance.',
      ['kind', 'shares', 'transferable', ...(p.wrapper ? ['wrapper/underlying'] : [])],
    )
    add(
      'value',
      'what',
      p.value ? `Current marked value: ${units(p.value)}.` : 'Current marked value unavailable.',
      ['value'],
    )
    const venueSources = (p.venueAdapters ?? []).flatMap(a => a ? a.venues.filter(v => BigInt(v.principal) > 0n).map(v =>
      v.source === 'aave_v3' ? 'Aave v3 (testnet)' : v.source === 'erc4626' ? 'ERC-4626 vault (testnet; rate unverified)' : 'unverified venue (no earnings claimed)') : [])
    const idleSource = venueSources.length ? `Idle capital is allocated to ${venueSources.join(', ')}. Unlent buffer earns zero; no APY projection.` : 'Idle adapters earn zero. No APY projection.'
    const doing = {
      out_of_range:
        `Pool liquidity is outside the active range; no current trading fee accrual. ${idleSource}`,
      trading_disabled:
        'Liquidity held in the RWA pool with trading disabled; no trading earnings are claimed.',
      deployed: `In the pool earning trading fees in range ${p.range?.lower} to ${p.range?.upper}; current tick ${p.range?.tick}.`,
      idle: venueSources.length ? idleSource : 'Held idle, earning nothing.',
      price_stopped:
        `Stopped: price off mark. Existing pool liquidity may remain. ${idleSource}`,
      paused:
        p.kind === 'earn'
          ? 'Earn vault paused; check the exit simulation for current withdrawal availability.'
          : 'Paused. An engine pause alone does not block withdrawals; check the exit simulation.',
      no_source: 'Earn has no verified live yield source.',
      buffer: 'Held in the card buffer, earning nothing.',
      wallet: 'Held in your wallet, earning nothing.',
    }
    add('doing', 'doing', doing[p.activity], ['activity', 'range', 'balances'])
    add(
      'source',
      'earns',
      p.source === 'trading_fees'
        ? `Current source: trading fees from deployed liquidity. ${idleSource}`
        : p.source === 'unverified_adapter'
        ? 'Adapter yield is unverified; no earnings are claimed. No APY projection.'
        : venueSources.length ? idleSource : 'No live earnings source. Idle adapters earn zero. No APY projection.',
      ['source', 'balances', ...(p.venueAdapters ? ['venueAdapters'] : [])],
    )
    if (p.kind === 'market' || p.kind === 'rwa')
      add(
        'fees',
        'earns',
        p.fees.amounts
          ? `Engine-wide ${p.feePolicy?.adapterYieldFee ? "trading fees and adapter yield" : "fees"} harvested${p.fees.netOfProtocolFee ? ", net of protocol fees," : ""} through block ${p.fees.throughBlock}: ${p.fees.amounts
              .map(units)
              .join('; ')}. These are lifetime engine totals, not your personal earnings.`
          : 'Lifetime engine fees harvested are unavailable; no zero total is inferred.',
        ['fees', ...(p.feePolicy?.adapterYieldFee ? ['feePolicy'] : [])],
      )
    if (p.feePolicy)
      add('fee-terms', 'earns', `Mintware takes ${p.feePolicy.effectiveBps / 100}% of trading fees earned. Current marked value excludes claimable protocol fees.`, ['feePolicy', 'value'])
    if (p.feePolicy?.adapterYieldFee)
      add('adapter-fee-terms', 'earns', `Mintware takes ${p.feePolicy.effectiveBps / 100}% of what idle funds earn. Fees apply only above the previous high, excluding principal and loss recovery.`, ['feePolicy'])
    if (p.reserve) {
      const r = p.reserve
      const units = (value: string) => formatUnits(BigInt(value), r.quoteDecimals)
      add('reserve', 'what', `Mintware's own capital in this market: ${units(r.value)} (cap ${units(r.absoluteCap)}) in quote token ${r.quoteAsset}. The reserve is also limited to ${r.ratioBps / 100}% of other holders' shares. Limits apply to new reserve inflows; user exits remain independent.`, ['reserve'])
    } else if (p.reserve === null)
      add('reserve', 'what', "Mintware's own capital in this market is unavailable; no zero balance or cap is inferred.", ['reserve'])
    if (p.liquidity)
      add(
        'liquid',
        'exit',
        `Vault cash available: ${p.liquidity.cash} base units; adapter liquidity: ${p.liquidity.adapterAvailable} base units; your value depending on the adapter: ${p.liquidity.adapterDependent} base units.`,
        ['liquidity'],
      )
    if (p.target !== null)
      add('target', 'doing', `Card target: ${p.target} base units.`, ['target'])
    if (p.appraisal)
      add(
        'appraisal',
        'exit',
        p.appraisal.ready
          ? `RWA exit valuation window open until Unix time ${p.appraisal.exitDeadline}.`
          : 'RWA exit valuation unavailable; contact the issuer for a new signed valuation.',
        ['appraisal'],
      )
    add(
      'exit',
      'exit',
      p.kind === 'wrapper'
        ? 'Redemption goes to the issuer’s eligible holders; anyone can redeem if the underlying accepts the receiver. In a shortfall, burning shares pays floor(backing × shares / supply), pro rata rather than first-come 1:1. Underlying pause/freeze can prevent redemption; secondary trading remains open unless the disclosed wX freeze power is enabled.'
        : p.kind === 'wallet'
        ? 'Already held in your wallet; no pool withdrawal is needed. Token transfer restrictions still apply.'
        : p.kind === 'card'
        ? 'Card-buffer access follows the card program; no direct journey withdrawal is supported.'
        : p.exit.status === 'simulated'
        ? `In-kind, pro-rata exit simulated at block ${p.block}: ${p.exit.amounts
            .map(units)
            .join('; ')}; ${p.exit.burned} shares burned.${
            p.exit.partial ? ' Partial payout: some shares remain.' : ''
          } Re-check in the journey before signing.`
        : p.exit.status === 'empty'
        ? 'No shares to exit.'
        : 'Exit simulation unavailable. Do not assume an exit can settle today.',
      ['exit', 'block'],
    )
    if (p.monitoring === 'unavailable')
      add('monitoring', 'exit', 'Supervisor inbox unavailable; exit blockers may be missing.', [
        'monitoring',
      ])
    p.blockers.forEach((b, j) => {
      const key = b.key
      const description = /grace_expired/.test(key)
        ? 'RWA valuation window closed; request a new signed valuation from the issuer.'
        : /appraisal_stale/.test(key)
        ? 'RWA appraisal is stale; check the exit deadline.'
        : /paus/.test(key)
        ? 'A pause is reported; the exit simulation determines current withdrawal availability.'
        : /partial|liquid/.test(key)
        ? 'Liquidity or partial payout requires review.'
        : /pool_mark|pool_band/.test(key)
        ? 'Price deviation stops deployment; this does not itself prove withdrawals are blocked.'
        : 'An unresolved supervisor condition needs review in the operations inbox.'
      add(
        `blocker-${j}`,
        'exit',
        `Supervisor: ${description} Recorded at Unix time ${Math.floor(
          b.updatedAt / 1000,
        )}; current condition must be rechecked.`,
        [`blockers/${j}`],
      )
    })
    if (p.wrapper) add('wrapper-controls', 'risk', `Backing: ${p.wrapper.backing} base units; supply: ${p.wrapper.supply}. Underlying paused: ${p.wrapper.paused}; custody frozen: ${p.wrapper.underlyingFrozen}. Issuer wX freeze power: ${p.wrapper.freezeEnabled ? 'enabled' : 'disabled'}. Custody allowlisted: ${p.wrapper.underlyingAllowlisted ?? "unknown"}; rebase anomaly: ${p.wrapper.rebaseDetected ?? "unknown"}. The issuer can freeze or delist the wrapper and block all exits; issuer actions can impair backing.`, ['wrapper'])
    if (p.liquidFee) add('liquid-fees', 'earns', liquidFeeExplanation, ['liquidFee'])
    if (p.liquidFee === null) add('liquid-unavailable', 'risk', 'Liquid pool fee state is unavailable.', ['liquidFee'])
    if (p.liquidFee && !p.liquidFee.fresh) add('liquid-stale', 'risk', 'The reference price is unavailable; the pool applies its maximum fee or configured trading block.', ['liquidFee'])
    if (p.earnFee) add('earn-fee', 'earns',
      `${p.earnFee.bps / 100}% of Earn's yield above its previous high. Value includes pending fee-share dilution; ${p.earnFee.mintedShares} fee shares minted, ${p.earnFee.pendingShares} pending.`, ['earnFee', 'value'])
    if (p.earnFee === null) add('earn-fee-unknown', 'risk', 'Earn fee state unavailable; no zero-fee rate is inferred.', ['earnFee'])
    if (p.kind === 'market')
      add('risk', 'risk', 'LP risks: price risk and impermanent loss.', ['kind'])
    if (p.kind === 'rwa')
      add('risk', 'risk', 'RWA risks: issuer controls, stale valuations and illiquidity.', ['kind'])
    p.dossier?.facts.forEach((f, j) =>
      add(
        `dossier-${f.factId}`,
        'what',
        copyAllowed(renderFact(f).text)
          ? renderFact(f).text
          : 'See the published typed dossier fact for the original wording.',
        [`dossier/facts/${j}`],
      ),
    )
  }
  if (!snapshot.positions.length && !snapshot.credit?.length)
    facts.push({
      id: 'empty',
      positionId: null,
      category: 'what',
      text: snapshot.unavailable.length
        ? 'No positions verified; some reads are unavailable.'
        : 'No positions found in the admitted testnet entries.',
      fields: ['/positions', '/unavailable'],
    })
  for (const [i, u] of snapshot.unavailable.entries())
    facts.push({
      id: `unavailable-${i}`,
      positionId: null,
      category: 'risk',
      text: `${u.id}: ${u.reason}.`,
      fields: [`/unavailable/${i}`],
    })
  return facts
}
export function capitalView(snapshot: Snapshot) {
  return { snapshot, facts: capitalFacts(snapshot) }
}
