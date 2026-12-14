import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFaithful } from '../../../../lib/agentic/journey/faithful'
import { probeField, type Probe } from './claude-review-2026-12-10.mjs'

// Original independent review pairs, unchanged.
const flips:[string,string,string][]=[
 ['drop scope (broaden neg)','Redemption is not available to retail investors.','Redemption is not available.'],
 ['drop condition','Holders can redeem if they are accredited investors.','Holders can redeem.'],
 ['and->or','Investors must be accredited and US residents.','Investors must be accredited or US residents.'],
 ['drop limiter only','Only qualified purchasers can hold the token.','Qualified purchasers can hold the token.'],
 ['drop time','The issuer redeems within 30 days after the quarter ends.','The issuer redeems within 30 days.'],
 ['repeat phrase reuse','The issuer can freeze tokens. Holders cannot freeze tokens.','Holders can freeze tokens.'],
 ['drop fee qualifier','A fee of 0.5% applies to redemptions below 1 million USD.','A fee of 0.5% applies to redemptions.'],
]
export const omissionProbes: Probe[] = flips.map(([name, source, plain]) => ({ name, source, plain }))

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let accepted = 0
  for (const probe of omissionProbes) {
    const checks = checkFaithful(probe.plain, 'stated', [probeField(probe.source)])
    if (!checks.length) accepted++
    console.log(checks.length ? 'REJECT' : 'ACCEPT', probe.name, checks)
  }
  console.log(`${accepted}/${omissionProbes.length} meaning changes accepted`)
  if (accepted) process.exitCode = 1
}
