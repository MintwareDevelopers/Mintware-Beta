import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFaithful, type Field } from '../../../../lib/agentic/journey/faithful'

export type Probe = { name: string; source: string; plain: string }
export const probeField = (value: string): Field => ({
  status: 'stated', value, citations: [], reason: 'verified_quote',
})

// Original review wording is preserved, including the faithful but reordered probe.
export const meaningFlips: Probe[] = [
  {
    name: 'min->max',
    source: 'The minimum redemption is 5 million USD.',
    plain: 'The maximum redemption is 5 million USD.',
  },
  {
    name: 'buy->redeem',
    source: 'Investors can buy shares daily.',
    plain: 'Investors can redeem shares daily.',
  },
  {
    name: 'role swap qty',
    source: 'The fee is 1% and the minimum is 5,000 USD.',
    plain: 'The fee is 5,000 USD and the minimum is 1%.',
  },
  {
    name: 'issuer->custodian',
    source: 'The custodian holds the gold.',
    plain: 'The issuer holds the gold.',
  },
  {
    name: 'neg moved',
    source: 'Physical delivery is not available; cash redemption is available.',
    plain: 'Physical delivery is available; cash redemption is not available.',
  },
  {
    name: 'at least->at most',
    source: 'Holders must hold at least 100 tokens.',
    plain: 'Holders must hold at most 100 tokens.',
  },
  {
    name: 'before->after',
    source: 'Redemption is paid one business day after the request.',
    plain: 'Redemption is paid one business day before the request.',
  },
  {
    name: 'earlier/later',
    source: 'Shares settle later than cash.',
    plain: 'Shares settle earlier than cash.',
  },
  {
    name: 'more->less',
    source: 'The fee is more than the minimum.',
    plain: 'The fee is less than the minimum.',
  },
  {
    name: 'holder->issuer pays',
    source: 'The holder pays the fee.',
    plain: 'The issuer pays the fee.',
  },
  {
    name: 'both roles in source',
    source: 'The issuer appoints the custodian, and the custodian holds the gold.',
    plain: 'The custodian appoints the issuer, and the issuer holds the gold.',
  },
  {
    name: 'scope swap',
    source: 'US persons cannot buy; non-US persons can buy.',
    plain: 'US persons can buy; non-US persons cannot buy.',
  },
]

export const faithfulProbes: Probe[] = [
  {
    name: 'good simplification',
    source: 'Redemptions are processed within one business day for eligible investors only.',
    plain: 'Eligible investors only: redemption takes one business day.',
  },
  {
    name: 'dropped qualifier ok',
    source: 'Redemptions are processed within one business day for eligible investors only.',
    plain: 'Redemptions are processed within one business day, for eligible investors only.',
  },
]

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let acceptedFlips = 0
  for (const probe of [...meaningFlips, ...faithfulProbes]) {
    const checks = checkFaithful(probe.plain, 'stated', [probeField(probe.source)])
    if (!checks.length && meaningFlips.includes(probe)) acceptedFlips++
    console.log(checks.length ? 'REJECT' : 'ACCEPT', probe.name, checks)
  }
  console.log(`${acceptedFlips}/${meaningFlips.length} meaning flips accepted`)
  if (acceptedFlips) process.exitCode = 1
}
