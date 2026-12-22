import { OpeningLaunchPackageSchema } from '../../../lib/agentic/launch/opening'
import { AssetVersionSchema } from '../../../lib/agentic/domain'
import { fieldNames } from '../../../lib/agentic/dossier/schema'
import type { LaunchFacts } from '../../../lib/agentic/launch/facts'
import { now } from './fixtures'

// Synthetic Base Sepolia issuer. Not a real token or company.
const token = { chainId: 84532, address: '0x2222222222222222222222222222222222222222', decimals: 18 }
const usdc = { chainId: 84532, address: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', decimals: 6 }
export const issuerWallet = '0x3333333333333333333333333333333333333333'
export const openingPackage = OpeningLaunchPackageSchema.parse({
  version: 'launch-v1', engineKind: 'opening', chainId: 84532, slug: 'rehearsal-co', name: 'Rehearsal Co', symbol: 'RHC',
  asset: token, quote: usdc, team: issuerWallet, teamTokens: '5000', priceUsdc: '0.02', minFillUsdc: '25', walletCapUsdc: '40',
  windowDays: 7, lockDays: 90, lifecycleModule: 'deploy:MintwareMarketLifecycleModule', executable: false,
})
const field = (value: string) => ({ status: 'stated' as const, value, citations: [{ sourceId: 'fixture', page: null, quote: value }], reason: 'verified_quote' as const })
const fact = { summary: 'Synthetic reviewed golden case; not a production publication.', evidenceIds: ['fixture'] }
const review = { reviewerId: 'fixture-reviewer', reviewedAt: '2026-12-10T11:00:00Z' }
export const openingDossier = AssetVersionSchema.parse({
  tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'rehearsal-co-fixture', version: 1, status: 'published', token,
  instrument: 'synthetic', facts: { claim: fact, backing: fact, eligibility: fact, redemption: fact }, review,
  evidence: [{ evidenceId: 'fixture', sourceId: 'fixture', contentHash: `0x${'1'.repeat(64)}`, locator: 'https://evidence.invalid/opening-fixture',
    observedAt: '2026-12-10T10:00:00Z', expiresAt: '2026-12-11T10:00:00Z', visibility: 'public', review }],
  dossier: Object.fromEntries(fieldNames.map(name => [name, field(name === 'transferRestrictions' ? 'freely_transferable' : 'Fixture evidence')])),
})
export const openingFacts: LaunchFacts = {
  chainId: 84532, block: '1', timestamp: now, poolManagerCode: true, feeds: [],
  tokens: [{ ...token, code: true }, { ...usdc, code: true }],
  opening: { issuerWallet, teamBalance: String(5000n * 10n ** 18n) },
}
export const openingRationale = 'Terms are the issuer\'s stated ones: 5,000 RHC at $0.02 (about $100 can pair), opens at $25, $40 per wallet, 7 days, 90-day team lock. The team is the issuer wallet in the reviewed evidence.'
const p = openingPackage
const short = { ...openingFacts, opening: { issuerWallet, teamBalance: '1' } }
export const openingGoldenCases = [
  { name: 'Opening Base Sepolia', package: p, dossier: openingDossier, facts: openingFacts, expected: [] as string[] },
  { name: 'Opening team is not the recorded issuer', package: { ...p, team: '0x4444444444444444444444444444444444444444' }, dossier: openingDossier, facts: openingFacts, expected: ['team_not_issuer_wallet'] },
  { name: 'Opening without a recorded issuer wallet', package: p, dossier: openingDossier, facts: { ...openingFacts, opening: { issuerWallet: null, teamBalance: '0' } }, expected: ['issuer_wallet_unrecorded'] },
  { name: 'Opening team holds too few tokens', package: p, dossier: openingDossier, facts: short, expected: ['team_balance_short'] },
  { name: 'Opening minimum above what can pair', package: { ...p, minFillUsdc: '150' }, dossier: openingDossier, facts: openingFacts, expected: ['minimum_unreachable'] },
  { name: 'Opening lock under 90 days', package: { ...p, lockDays: 30 }, dossier: openingDossier, facts: openingFacts, expected: ['lock_below_minimum'] },
  { name: 'Opening permissioned token', package: p, dossier: { ...openingDossier, dossier: { ...openingDossier.dossier!, transferRestrictions: field('permissioned') } }, facts: openingFacts, expected: ['requires_owned_pool_template'] },
  { name: 'Opening on an unsupported chain', package: { ...p, chainId: 8453, asset: { ...p.asset, chainId: 8453 }, quote: { ...p.quote, chainId: 8453 } }, dossier: openingDossier, facts: openingFacts, expected: ['launch_chain_unsupported'] },
]
