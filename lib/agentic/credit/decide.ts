import { z } from 'zod'
import { encodeFunctionData, erc20Abi } from 'viem'
import { SnapshotSchema, type Snapshot } from './state'
import { WAD, SCALE, ceil, abi, MORPHO } from './protocol'
export const PolicySchema = z.object({version:z.literal('credit-v1'),warnBps:z.number().int().min(1).max(9999),targetBps:z.number().int().min(1).max(9999)}).strict().refine(p => p.targetBps < p.warnBps)
export const policy = {version:'credit-v1',warnBps:6000,targetBps:5000} as const
export function health(s:Snapshot) {
  const collateral = BigInt(s.collateral), debt = BigInt(s.debt), price = BigInt(s.price), lltv = BigInt(s.params.lltv)
  const value = collateral * price / SCALE, limit = value * lltv / WAD
  return {value:String(value), ltvBps:debt === 0n ? '0' : value ? String(ceil(debt*10000n,value)) : null,
    healthWad:debt ? String(limit*WAD/debt) : null,
    liquidationPrice:debt && collateral && lltv ? String(ceil(ceil(debt*WAD,lltv)*SCALE,collateral)) : null,
    liquidatable:debt > limit}
}
export function decide(input:unknown, config:unknown=policy) {
  const parsed = SnapshotSchema.safeParse(input), p = PolicySchema.safeParse(config)
  if (!parsed.success || !p.success) return {routing:'escalate' as const, reasons:['invalid_snapshot_or_policy']}
  const s = parsed.data, h = health(s), reasons = [...s.errors]
  if (BigInt(s.params.lltv) <= BigInt(p.data.warnBps)*10n**14n || BigInt(s.params.lltv) >= WAD) reasons.push('invalid_lltv_policy')
  if (!BigInt(s.price)) reasons.push('invalid_oracle')
  if (s.backingBps !== null && BigInt(s.backingBps) < 10000n) reasons.push('backing_shortfall')
  if (reasons.length) return {routing:'escalate' as const,reasons}
  if (h.liquidatable) return {routing:'warn' as const,reasons:['liquidatable']}
  if (BigInt(s.debt)*10000n >= BigInt(h.value)*BigInt(p.data.warnBps) && BigInt(s.debt)>0n) return {routing:'warn' as const,reasons:['ltv_warning']}
  return {routing:'auto' as const,reasons:['healthy']}
}
/** Unsigned alternatives, never both automatically executed. Re-read and simulate at signing time. */
export function prepare(s:Snapshot, kind:'repay'|'add_collateral', now=Date.now(), config:unknown=policy) {
  s = SnapshotSchema.parse(s)
  const p = PolicySchema.parse(config), d = decide(s,p)
  if (d.routing !== 'warn') throw Error('recovery_not_authorized')
  if (now < s.observedAtMs || now-s.observedAtMs > 60000) throw Error('snapshot_expired')
  const params = {...s.params,lltv:BigInt(s.params.lltv)}
  const value = BigInt(health(s).value), debt = BigInt(s.debt)
  const amount = kind === 'repay' ? debt - value*BigInt(p.targetBps)/10000n
    : ceil(ceil(debt*10000n,BigInt(p.targetBps))*SCALE,BigInt(s.price))-BigInt(s.collateral)
  if (amount <= 0n) throw Error('no_recovery_needed')
  const token = kind === 'repay' ? params.loanToken : params.collateralToken
  const data = kind === 'repay'
    ? encodeFunctionData({abi,functionName:'repay',args:[params,amount,0n,s.watch.wallet,'0x']})
    : encodeFunctionData({abi,functionName:'supplyCollateral',args:[params,amount,s.watch.wallet,'0x']})
  return {kind,chainId:s.local?31337:s.watch.chainId,from:s.watch.wallet,to:MORPHO,value:'0',data,amount:String(amount),
    block:s.block,market:s.watch.market,expiresAt:new Date(now+300000).toISOString(),
    approval:{to:token,value:'0',data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[MORPHO,amount]})},
    reason:'User signs an exact token approval if needed, then re-simulates the recovery transaction. No automatic sends.'}
}
