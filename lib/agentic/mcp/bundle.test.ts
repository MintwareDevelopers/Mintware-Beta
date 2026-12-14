import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { afterAll, beforeAll, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildBundle } from './build'
import { loadBundle, type Bundle } from './bundle'
import { createAgenticServer, factsView, fixtureComposer } from './server'
import { explain } from '../journey/explain'
let dir: string, bundle: Bundle
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 't11-bundle-')); bundle = await buildBundle(dir) }, 60000)
afterAll(async () => { await rm(dir, { recursive: true, force: true }) })
it('replays all recorded document sets without fabricating publication or identity', async () => {
  expect(await loadBundle(dir)).toEqual(bundle)
  expect(bundle.recordedDocuments).toHaveLength(11)
  expect(bundle.assets[0].asset.status).toBe('published')
  expect(bundle.label).toContain('test data')
  const server = createAgenticServer(bundle)
  const client = new Client({ name: 'recorded-facts', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(a); await client.connect(b)
    const output = (await client.callTool({ name: 'get_asset_facts', arguments: { assetId: 'paxg' } })).structuredContent
    const direct = factsView(await explain(bundle.assets[0].asset, false, fixtureComposer, 'understand', async () => []))
    direct.monitoringNotices.push('Monitoring unavailable — re-check before signing any further transaction')
    expect(output).toEqual(direct)
    expect(direct.coverage).toMatchObject({ total: 7, shown: 6, confirmedAbsent: 1 })
    expect(direct.statements).toHaveLength(8)
    expect(JSON.stringify(output)).not.toContain('"quote":')
    expect(JSON.stringify(output)).not.toContain('"runA":')
    expect(direct.statements.every(s => s.sources.every(c => typeof c.sourceQuote === 'string'))).toBe(true)
  } finally { await client.close(); await server.close() }
}, 30000)
it('starts the actual stdio entry and returns JSON without stdout contamination', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'scripts/agentic-mcp.ts', '--data', dir], stderr: 'pipe' })
  let stderr = ''
  transport.stderr?.on('data', chunk => { stderr += String(chunk) })
  const client = new Client({ name: 'stdio-smoke', version: '1' })
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools).toHaveLength(10)
    expect((await client.callTool({ name: 'list_assets', arguments: {} })).structuredContent).toMatchObject({ assets: [{ symbol: 'PAXG', monitoring: 'monitoring unavailable' }] })
    expect((await client.callTool({ name: 'get_asset_facts', arguments: { assetId: 'paxg' } })).structuredContent).toHaveProperty('statements')
    expect(stderr).toBe('')
  } finally { await client.close(); await transport.close() }
}, 30000)
