import { formatTokenAmount, displayAmount, type AmountRow, type TokenAmount } from './amounts'
import type { CapitalFact, Position } from './capital/types'

/** Presentation only; the checker and MCP retain the original raw facts. */
export function displayCapitalFact(fact: CapitalFact, position: Position): string {
  let text = fact.text
  const values = [position.value, ...position.exit.amounts, ...(position.fees.amounts ?? [])]
  for (const value of values) {
    if (!value) continue
    const raw = `${value.amount} base units of ${value.token} (${value.decimals} decimals)`
    text = text.replaceAll(raw, displayAmount(position.chainId, value))
  }
  if (position.value) {
    const amounts = [...Object.values(position.liquidity ?? {}), position.target]
    const value = position.value
    text = text.replace(/(\d+) base units(?! of)/g, (raw, amount: string) =>
      amounts.includes(amount) ? displayAmount(position.chainId, { ...value, amount }) : raw,
    )
  }
  return text
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** Read only explicit token amounts from local journal evidence. Never scale ticks,
 * shares, basis points, timestamps or calldata as though they were token balances.
 */
export function cycleAmounts(input: unknown): AmountRow[] {
  const cycle = object(input)
  const snapshot = object(cycle.snapshot)
  const chainId = Number(snapshot.chainId)
  const rows: AmountRow[] = []
  const add = (label: string, token: unknown, decimals: unknown, amount: unknown) => {
    if (
      typeof token !== 'string' ||
      typeof decimals !== 'number' ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 255 ||
      typeof amount !== 'string' ||
      !/^\d+$/.test(amount)
    )
      return
    rows.push({ label, token, decimals, amount, chainId })
  }
  const balances = Array.isArray(snapshot.balances) ? snapshot.balances.map(object) : []
  balances.forEach((balance, index) => {
    add('Engine cash', balance.token, balance.decimals, balance.engine)
    add('Idle adapter', balance.token, balance.decimals, balance.idle)
    if (Array.isArray(snapshot.fees))
      add('Harvestable fees', balance.token, balance.decimals, snapshot.fees[index])
  })
  if (balances.length === 2 && Array.isArray(cycle.decisions)) {
    for (const raw of cycle.decisions) {
      const decision = object(raw)
      if (!Array.isArray(decision.params)) continue
      const params = decision.params
      if (['allocateIdle', 'recallIdle', 'deployLiquidity'].includes(String(decision.action))) {
        balances.forEach((balance, index) =>
          add(
            `Planned ${String(decision.action)} token ${index}`,
            balance.token,
            balance.decimals,
            params[index],
          ),
        )
      }
      if (decision.action === 'deployLiquidity') {
        const input = balances[params[2] === true ? 0 : 1]
        const output = balances[params[2] === true ? 1 : 0]
        add('Swap input', input.token, input.decimals, params[3])
        add('Minimum swap output', output.token, output.decimals, params[4])
      }
    }
  }
  const quote = balances[Number(snapshot.quoteIndex)]
  if (quote) add('Marked NAV', quote.token, quote.decimals, snapshot.nav)
  // The card skill is explicitly an atomic-USDC lane; its existing capital reader
  // uses the same six decimals. Unknown fixture addresses keep their address label.
  if (typeof snapshot.gateway === 'string' && typeof snapshot.asset === 'string') {
    const fields = {
      balance: 'Card buffer',
      currentTarget: 'Buffer target',
      earnAssets: 'Earn value',
      vaultCash: 'Vault cash',
      adapterLiquid: 'Adapter liquidity',
      userUsed: 'Daily member usage',
      userRemaining: 'Daily member remaining',
      globalUsed: 'Daily program usage',
      globalRemaining: 'Daily program remaining',
    }
    for (const [field, label] of Object.entries(fields))
      add(label, snapshot.asset, 6, snapshot[field])
    if (Array.isArray(cycle.decisions))
      for (const raw of cycle.decisions) {
        const decision = object(raw)
        add(`Planned ${String(decision.action)}`, snapshot.asset, 6, decision.amount)
      }
  }
  const funding = object(cycle.funding)
  if (chainId === 84532) {
    add('Owner funding', '0x036cbd53842c5426634e7929541ec2318f3dcf7e', 6, funding.usdc)
    add('Owner gas', 'native', 18, funding.eth)
  }
  return rows
}

export function amountDetail(value: TokenAmount): string {
  return `Raw: ${value.amount} base units · ${value.decimals} decimals · ${value.token}`
}

export function displayInboxTitle(title: string): string {
  return title.replace(
    /USDC balance (\d+) atomic; ETH (\d+) wei/g,
    (_, usdc: string, eth: string) =>
      `USDC balance ${formatTokenAmount(usdc, 6, 'USDC')}; ETH ${formatTokenAmount(
        eth,
        18,
        'ETH',
      )}`,
  )
}
