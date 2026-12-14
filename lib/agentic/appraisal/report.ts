import { createHash, verify } from 'node:crypto'
import { z } from 'zod'
import { PolicySchema, type Policy } from './policy'
import { Q96, sqrtAtTick } from '../ops/math'
const fields = z
  .object({
    assetId: z.string().min(1),
    valuePerUnit: z.string().regex(/^[1-9][0-9]{0,77}$/),
    currency: z.string().min(1),
    valuationDate: z.number().int().positive().safe(),
    valuer: z.string().min(1),
    method: z.string().min(1),
    documentRef: z.string().min(1),
  })
  .strict()
export const ReportSchema = fields
  .extend({
    sha256: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/)
      .refine((v) => !/^0x0{64}$/.test(v)),
    signature: z.string().regex(/^[0-9a-f]{128}$/),
  })
  .strict()
export type AppraisalReport = Omit<z.infer<typeof ReportSchema>, 'valuePerUnit'> & {
  valuePerUnit: bigint
}
export const reportFields = (r: z.infer<typeof fields>) => JSON.stringify(fields.parse(r))
export const fileHash = (file: Uint8Array) =>
  `0x${createHash('sha256').update(file).digest('hex')}` as const
/** Signature authenticates both structured valuation and the actual document hash. */
export function intake(input: unknown, file: Uint8Array, publicKey: string): AppraisalReport {
  const r = ReportSchema.parse(input)
  const { sha256, signature, ...body } = r
  if (fileHash(file) !== sha256) throw Error('report_file_hash_mismatch')
  if (
    !verify(
      null,
      Buffer.from(`${reportFields(body)}\n${sha256}`),
      publicKey,
      Buffer.from(signature, 'hex'),
    )
  )
    throw Error('report_signature_invalid')
  return { ...r, valuePerUnit: BigInt(r.valuePerUnit) }
}
/** Trust is scoped to the configured RWA. Windows are [validFrom, validTo) at
 * both valuation time and intake time, so expired keys cannot backdate reports. */
export function intakeTrusted(input: unknown, file: Uint8Array, rawPolicy: Policy, now: number): AppraisalReport {
  const policy = PolicySchema.parse(rawPolicy)
  if (!policy.appraisers.length) throw Error('no trusted appraiser configured')
  const r = ReportSchema.parse(input)
  if (r.assetId !== policy.assetId || r.currency !== policy.currency) throw Error('report_scope_mismatch')
  const named = policy.appraisers.filter(a => a.id === r.valuer)
  if (!named.length) throw Error('appraiser_not_trusted')
  const active = named.filter(a => [r.valuationDate, now].every(t =>
    Number.isSafeInteger(t) && t >= a.validFrom && (a.validTo === undefined || t < a.validTo)))
  if (!active.length) throw Error('appraiser_outside_validity_window')
  for (const appraiser of active) {
    try { return intake(r, file, appraiser.publicKey) } catch { /* Try other configured rotation keys. */ }
  }
  throw Error('report_signature_or_hash_invalid')
}
/** Exactly mirrors MWV4PositionMath.quoteValue's two mulDiv floors. */
export function priceWad(
  tick: number,
  assetDecimals: number,
  quoteDecimals: number,
  quoteIsCurrency0: boolean,
) {
  const s = sqrtAtTick(tick)
  const n = quoteIsCurrency0 ? Q96 : s
  const d = quoteIsCurrency0 ? s : Q96
  return (((10n ** BigInt(18 + assetDecimals - quoteDecimals) * n) / d) * n) / d
}
/** Largest tick whose virtual currency1/currency0 price does not exceed the requested ratio. */
export function valueToTick(
  value: bigint,
  assetDecimals: number,
  quoteDecimals: number,
  quoteIsCurrency0: boolean,
) {
  if (
    typeof value !== 'bigint' ||
    value <= 0n ||
    value >= 2n ** 256n ||
    ![assetDecimals, quoteDecimals].every((d) => Number.isInteger(d) && d >= 0 && d <= 18)
  )
    throw Error('invalid_value_or_decimals')
  const target = value * 10n ** BigInt(18 - quoteDecimals)
  let lo = -887271
  let hi = 887271
  const within = (t: number) =>
    quoteIsCurrency0
      ? priceWad(t, assetDecimals, quoteDecimals, true) >= target
      : priceWad(t, assetDecimals, quoteDecimals, false) <= target
  if (!within(lo) || within(hi)) throw Error('price_outside_tick_bounds')
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2)
    if (within(mid)) lo = mid
    else hi = mid - 1
  }
  if (!priceWad(lo, assetDecimals, quoteDecimals, quoteIsCurrency0)) throw Error('zero_mark')
  return lo
}
