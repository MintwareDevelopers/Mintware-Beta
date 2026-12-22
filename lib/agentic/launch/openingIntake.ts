import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { agenticChains } from '../chains'
import { createAssetRepository } from '../assetRepository'
import type { IssuerRecord } from '../issuer/model'
import { openingChecklist, type AssetStatus } from '../issuer/openingChecklist'
import { prepareLaunchTask } from './prepare'

/**
 * Operator path from an approved issuer to an opening launch package. A person enters the issuer's wallet and
 * terms; the token comes from the approved intake and the quote from the chain allowlist, never from the form.
 * The package then goes through the same checks and approval as every launch. Nothing here signs or deploys.
 */
const decimal = z.string().trim().regex(/^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/)
export const OpeningTermsInput = z.object({
  name: z.string().trim().min(1).max(80), symbol: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{2,11}$/)),
  slug: z.string().trim().toLowerCase().pipe(z.string().regex(/^[a-z0-9-]{2,60}$/)),
  teamTokens: decimal, priceUsdc: decimal, minFillUsdc: decimal, walletCapUsdc: decimal,
  windowDays: z.coerce.number().int(), lockDays: z.coerce.number().int(),
}).strict()
export const PrepareBody = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('check'), tenantId: z.string().uuid(), assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }).strict(),
  z.object({ operation: z.literal('prepare'), tenantId: z.string().uuid(), assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    issuerWallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/), terms: OpeningTermsInput, note: z.string().trim().min(1).max(2000) }).strict(),
])
export type PrepareBody = z.infer<typeof PrepareBody>

const OPENING_CHAIN = 84532
const PACKAGE_LIFETIME_MS = 7 * 24 * 3600_000

type Credentials = { accessToken: string; wallet: string }
export type OpeningIntakeDeps = {
  readIssuer: (scope: { tenantId: string; assetId: string }) => Promise<IssuerRecord | null>
  readAssetStatus?: (credentials: Credentials, scope: { tenantId: string; assetId: string; version: number }) => Promise<AssetStatus>
  prepare?: typeof prepareLaunchTask
  now?: () => number
  newId?: () => string
}

const defaultAssetStatus = async (credentials: Credentials, scope: { tenantId: string; assetId: string; version: number }): Promise<AssetStatus> => {
  try { return (await createAssetRepository().read(credentials, scope))?.status ?? null } catch { return null }
}

export async function openingIntake(credentials: Credentials, body: PrepareBody, deps: OpeningIntakeDeps) {
  const record = await deps.readIssuer({ tenantId: body.tenantId, assetId: body.assetId })
  if (!record || record.status !== 'approved' || !record.dossier) return { ok: false as const, error: 'not_approved', checklist: openingChecklist(record, null) }
  const scope = { tenantId: body.tenantId, assetId: body.assetId, version: record.dossier.version }
  const assetStatus = await (deps.readAssetStatus ?? defaultAssetStatus)(credentials, scope)
  if (body.operation === 'check') return { ok: true as const, checklist: openingChecklist(record, assetStatus), assetStatus }

  const cfg = agenticChains[OPENING_CHAIN]?.openingLaunch
  if (!cfg) return { ok: false as const, error: 'launch_chain_unsupported', checklist: openingChecklist(record, assetStatus) }
  const t = body.terms
  const proposal = { rationale: body.note, package: {
    version: 'launch-v1', engineKind: 'opening', chainId: OPENING_CHAIN, slug: t.slug, name: t.name, symbol: t.symbol,
    asset: { chainId: record.token.chainId, address: record.token.address.toLowerCase(), decimals: record.token.decimals },
    quote: { chainId: OPENING_CHAIN, address: cfg.quote.toLowerCase(), decimals: cfg.quoteDecimals },
    team: body.issuerWallet.toLowerCase(), teamTokens: t.teamTokens, priceUsdc: t.priceUsdc, minFillUsdc: t.minFillUsdc, walletCapUsdc: t.walletCapUsdc,
    windowDays: t.windowDays, lockDays: t.lockDays, lifecycleModule: 'deploy:MintwareMarketLifecycleModule', executable: false,
  } }
  const now = (deps.now ?? Date.now)()
  const taskId = (deps.newId ?? randomUUID)()
  let validation: { ok: boolean; reasons?: string[] }, task: unknown
  try {
    ({ validation, task } = await (deps.prepare ?? prepareLaunchTask)({ credentials, tenantId: body.tenantId, taskId, assetId: body.assetId,
      assetVersion: record.dossier.version, expiresAt: new Date(now + PACKAGE_LIFETIME_MS).toISOString(), proposal, issuerWallet: body.issuerWallet.toLowerCase() }))
  } catch (e) {
    // A dossier the operator can't read, or a task the database refused: nothing was created.
    validation = { ok: false, reasons: [e instanceof Error && e.message === 'dossier_unavailable' ? 'dossier_unavailable' : 'package_not_saved'] }; task = null
  }
  const reasons = validation.ok ? [] : validation.reasons ?? ['invalid']
  return { ok: !!task, taskId: task ? taskId : null, reasons, checklist: openingChecklist(record, assetStatus, task ? taskId : null) }
}
