import { sourceDescribe as describe, sourceIt as it } from '../../tests/agentic/source-cache-support'
import { readSourceFile as readFile } from './source-cache'
import { expect, vi, afterEach } from 'vitest'
import { prepareFactSources } from './facts/chrome'
import { extractSource, fetchSource, sha256 } from './sources'
import { readOnchain } from './onchain'
const mocked = vi.hoisted(() => ({ chain: 8453, readContract: vi.fn(), getStorageAt: vi.fn().mockResolvedValue('0x00') }))
vi.mock('viem', async importOriginal => ({ ...(await importOriginal<typeof import('viem')>()), http: vi.fn(), parseAbi: (x: unknown) => x, createPublicClient: () => ({
  getChainId: async () => mocked.chain, getBlockNumber: async () => 42n, getCode: async () => '0x1234',
  readContract: mocked.readContract, getStorageAt: mocked.getStorageAt,
}) }))
afterEach(() => vi.unstubAllGlobals())
describe('source intake', () => {
  it('hashes original bytes and strips executable HTML without executing it', async () => {
    const bytes = Buffer.from('<p>Public fact</p><script>steal()</script>')
    const s = await extractSource(bytes, { sourceId: 's', url: 'https://example.org/doc', fetchedAt: new Date().toISOString() }, 'html')
    expect(s.contentHash).toBe(sha256(bytes)); expect(s.sections[0].text).toBe('Public fact')
  })
  it('refuses nonallowlisted URLs before network', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    await expect(fetchSource('https://127.0.0.1/secret','s',[])).rejects.toThrow('source_not_allowed')
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([8453,46630])('pins reads to one block and explicit chain %s', async chainId => {
    mocked.chain = chainId
    mocked.readContract.mockImplementation(async ({ functionName }) => {
      if (functionName === 'decimals') return 18
      if (functionName === 'totalSupply') return 100n
      throw new Error('unsupported')
    })
    const result = await readOnchain(chainId, `0x${'a'.repeat(40)}`, { [chainId]: { rpcUrl: 'https://example.org' } })
    expect(result.chainId).toBe(chainId); expect(result.probes.paused).toBeNull()
    expect(result.decimals).toBe(18); expect(result.blockNumber).toBe('42')
    expect(mocked.readContract.mock.calls.every(([args]) => args.blockNumber === 42n)).toBe(true)
  })
  it('rejects the wrong RPC chain', async () => {
    mocked.chain = 1
    await expect(readOnchain(8453, `0x${'a'.repeat(40)}`, { 8453: { rpcUrl: 'https://example.org' } })).rejects.toThrow('rpc_chain_mismatch')
  })
})

it('extracts actual PDF text by page with original-byte hash', async () => {
  const bytes = await readFile('evals/agentic/dossier/sources/xaut-rid.pdf')
  const result = await extractSource(bytes, { sourceId:'pdf',url:'https://gold.tether.to/public.pdf',fetchedAt:new Date().toISOString() }, 'pdf')
  expect(result.sections).toHaveLength(26)
  expect(result.sections[14].page).toBe(15)
  expect(result.sections[14].text).toContain('Redemptions')
  expect(result.contentHash).toBe(sha256(bytes))
})

it('persists content-addressed snapshots and detects tampering', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { storeSource, readStoredSource } = await import('./sources')
  const dir = await mkdtemp(join(tmpdir(),'dossier-source-'))
  try {
    const saved=await storeSource(dir,Buffer.from('<p>Gold</p>'),{sourceId:'s',url:'https://example.org',fetchedAt:new Date().toISOString()},'html')
    expect(await readStoredSource(dir,saved.snapshotId)).toEqual(saved.source)
    await writeFile(join(dir,`${saved.snapshotId}.raw`),'changed')
    await expect(readStoredSource(dir,saved.snapshotId)).rejects.toThrow('source_hash_mismatch')
    await expect(readStoredSource(dir,'../escape')).rejects.toThrow('invalid_snapshot_id')
  } finally { await rm(dir,{recursive:true,force:true}) }
})

it('extracts complete HTML table rows and definition pairs without promoting prose or merged cells', async () => {
  const bytes = Buffer.from(`<table><tr><th>Issuer</th><td>Example Ltd</td></tr>
    <tr><th>Assets</th><td>Gold</td><td>Cash</td></tr>
    <tr><td colspan="2">Ambiguous</td><td>Value</td></tr></table>
    <dl><dt>Domicile</dt><dd>United States</dd><dd>British Virgin Islands</dd><dt>Empty</dt></dl>
    <div><p>Unstructured</p><div>Free text</div></div><script>Hidden</script>`)
  const result = await extractSource(bytes,{sourceId:'html',url:'https://example.org',fetchedAt:new Date().toISOString()},'html')
  expect(result.rows).toEqual([
    {page:1,label:'Issuer',value:'Example Ltd'}, {page:1,label:'Assets',value:'Gold Cash'},
    {page:1,label:'Domicile',value:'United States British Virgin Islands'},
  ])
})
it('reproduces all derived snapshots with unchanged sections and raw hashes offline', async () => {
  const root = 'evals/agentic/dossier/sources/'
  const manifest = JSON.parse(await readFile(root+'manifest.json','utf8'))
  for (const name of Object.keys(manifest.files).filter(name=>/\.(html|pdf)$/.test(name))) {
    const snapshot = JSON.parse(await readFile(root+name.replace(/\.(html|pdf)$/,'.json'),'utf8'))
    const bytes = await readFile(root+name)
    const result = await extractSource(bytes,{sourceId:snapshot.sourceId,url:snapshot.url,fetchedAt:snapshot.fetchedAt},name.endsWith('.pdf')?'pdf':'html')
    expect(snapshot.chrome ? { ...prepareFactSources([result])[0], chrome: prepareFactSources([result])[0].chrome ?? [] } : result).toEqual(snapshot)
    if (name==='usdy.html') expect(result.rows).toContainEqual({page:1,label:'Issuer Domicile',value:'United States'})
    if (name==='xaut-rid.pdf') expect(result.rows).toContainEqual({page:12,label:'Tether Gold',value:'Direct Low High Very High'})
  }
})
