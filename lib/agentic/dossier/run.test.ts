import { canonicalJson } from '../canonical'
import { expect, it, vi } from 'vitest'
import { runDossier, dossierInputDigest, type DossierInput } from './run'
import { fixtureProvider, unavailableProvider } from '../modelGateway'
import { fieldNames } from './schema'
import { sha256 } from '../sources'
const observedAt = new Date().toISOString()
const source = { sourceId: 's', url: 'https://example.org', contentHash: `0x${'a'.repeat(64)}`, fetchedAt: observedAt, sections: [{ page: 1, text: 'data' }] }
const input: DossierInput = { sources: [source], instrument: 'allocated_asset', expiresAt: new Date(Date.now()+3600000).toISOString(),
  onchain: { chainId: 46630,address:`0x${'a'.repeat(40)}`,blockNumber:'1',observedAt,name:'Gold',symbol:'G',decimals:6,totalSupply:'1',probes:{},source:{ ...source,sourceId:'chain' } } }
function setup(provider = unavailableProvider) {
  const snapshot = { principal:'owner',state:'ready',plan:{ action:'prepare_issuer_package',assetId:'gold',assetVersion:1,chainId:46630,
    inputDigest:dossierInputDigest(input),templateVersion:'dossier-v1',policyVersion:'preparation-v1',expiresAt:input.expiresAt,executable:false } }
  const worker = { inspect:vi.fn().mockResolvedValue(snapshot),claim:vi.fn().mockResolvedValue({ attempt_id:'attempt',fence:1 }),heartbeat:vi.fn(),fail:vi.fn().mockResolvedValue(null),recordResult:vi.fn() }
  const assets = { read:vi.fn().mockResolvedValue({ token: { address:input.onchain.address } }),createDraft:vi.fn().mockImplementation(async (_c,d) => d),review:vi.fn(),publish:vi.fn() }
  const args = { scope:{ tenantId:'tenant',taskId:'task' },workerId:'worker',credentials:{ accessToken:'test',wallet:'owner' },input,provider }
  return { args,dependencies:{ worker,assets,authenticate:vi.fn().mockResolvedValue('owner') } }
}
it('model removal fails the claimed task and never saves or publishes',async () => {
  const { args,dependencies } = setup()
  await expect(runDossier(args,dependencies)).rejects.toThrow('provider_unavailable')
  expect(dependencies.worker.fail).toHaveBeenCalledOnce()
  expect(dependencies.assets.createDraft).not.toHaveBeenCalled(); expect(dependencies.assets.publish).not.toHaveBeenCalled()
})
it('binds inputs and atomically saves draft with result digest',async () => {
  const output = Object.fromEntries(fieldNames.map(k => [k,{ status:'unknown',value:null,citations:[] }]))
  const { args,dependencies } = setup(fixtureProvider(output))
  const draft = await runDossier(args,dependencies)
  const completion = dependencies.assets.createDraft.mock.calls[0][2]
  expect(completion.result.artifactDigest).toBe(sha256(canonicalJson(draft)).slice(2))
  expect(draft?.token.chainId).toBe(46630); expect(draft?.version).toBe(2)
  expect(dependencies.assets.publish).not.toHaveBeenCalled()
})
it('rejects modified input before provider execution',async () => {
  const { args,dependencies } = setup()
  args.input = { ...input, instrument:'debt_claim' }
  await expect(runDossier(args,dependencies)).rejects.toThrow('dossier_scope_mismatch')
  expect(dependencies.worker.claim).not.toHaveBeenCalled()
})
it('does not save after losing the worker fence',async () => {
  const output = Object.fromEntries(fieldNames.map(k => [k,{ status:'unknown',value:null,citations:[] }]))
  const { args,dependencies } = setup(fixtureProvider(output))
  dependencies.worker.heartbeat.mockRejectedValue(new Error('Stale worker lease'))
  await expect(runDossier(args,dependencies)).rejects.toThrow('Stale worker lease')
  expect(dependencies.assets.createDraft).not.toHaveBeenCalled()
})
it('recovers a completed artifact after subsequent review without repeating model work',async () => {
  const output = Object.fromEntries(fieldNames.map(k => [k,{ status:'unknown',value:null,citations:[] }]))
  const { args,dependencies } = setup(fixtureProvider(output))
  const draft = (await runDossier(args,dependencies))!
  const snapshot = await dependencies.worker.inspect(args.scope,args.workerId)
  const stamp = { reviewerId:'reviewer',reviewedAt:new Date().toISOString() }
  const reviewed = { ...draft,status:'reviewed',review:stamp,evidence:draft.evidence.map(e=>({ ...e,review:stamp })) }
  dependencies.worker.inspect.mockResolvedValue({ ...snapshot,state:'result_ready',result:{ artifactDigest:sha256(canonicalJson(draft)).slice(2) } })
  dependencies.assets.read.mockResolvedValueOnce({ token:{ address:input.onchain.address } }).mockResolvedValueOnce(reviewed)
  dependencies.worker.claim.mockClear();dependencies.assets.createDraft.mockClear()
  const recovered = await runDossier({ ...args,provider:unavailableProvider },dependencies)
  expect(recovered?.status).toBe('reviewed')
  expect(dependencies.worker.claim).not.toHaveBeenCalled();expect(dependencies.assets.createDraft).not.toHaveBeenCalled()
})
